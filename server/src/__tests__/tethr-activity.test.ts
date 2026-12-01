import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AdapterExecutionContext, AdapterExecutionResult } from "@paperclipai/adapter-utils";
import { createDb, tethrMembers, tethrRouteRuns, type TethrRouteHop } from "@paperclipai/db";
import { ACTIVITY_LABEL_MAX, ACTIVITY_STATIONS, classifyStep, cleanLabel, fileLabel, hostLabel, plainToolName, stationNodeId, type ActivityEvent, type TeamActivity } from "@paperclipai/shared/tethr-activity";
import { classifyHop } from "../tethr/activity/classify.ts";
import { readOpening } from "../tethr/activity/events.ts";
import { ACTIVITY_LIMITS, teamActivity } from "../tethr/activity/feed.ts";
import { initialsOf } from "../tethr/activity/nodes.ts";
import { createChecklist, parseChecklist } from "../tethr/assistant/checklists.ts";
import { askQuestion, parseAsk } from "../tethr/assistant/questions.ts";
import { assistantRunner, resetAssistantRunnerForTests, ROTATE_CONTEXT_TOKENS, setAssistantRunnerForTests } from "../tethr/assistant/runner.ts";
import { TETHR_TOOL_DEFS } from "../tethr/assistant/tethr-tools.ts";
import * as chats from "../tethr/chats.ts";
import { recordChange } from "../tethr/facts/changes.ts";
import { clearLiveCache } from "../tethr/facts/live.ts";
import { gatingService } from "../tethr/gating.ts";
import { updateIntegrations } from "../tethr/integrations.ts";
import { enableLearner } from "../tethr/learn/learner.ts";
import { saveStudy, type Study } from "../tethr/learn/studies.ts";
import { GOOGLE_ADS_WRITE_TOOLS } from "../tethr/native-connectors.ts";
import { seedTethrCore } from "../tethr/seed/tethr-core.ts";
import { AGENT_REPORT_SOURCE, readReportHeadline, reportHeadline } from "../tethr/team-report.ts";
import { validateTeamSpec } from "../tethr/team-spec.ts";
import { teamConnectorLabels, teamService, type TeamAgent } from "../tethr/team.ts";
import { tethrRoutes } from "../routes/tethr.ts";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { settleBackgroundRuns } from "./helpers/settle-background.js";

// Phase 30b, the live team map: the classifier that sorts a tool step into a
// station (names only), and the activity feed the map draws (one event per
// real thing, plain sentences, nothing a turn said or a tool was given).

const hop = (tool: string, over: Partial<TethrRouteHop> = {}): TethrRouteHop => ({ layer: "tool", actorTag: "tethr", decision: "", reason: "", at: "2026-11-12T09:00:00.000Z", tool, status: "ok", ...over });

describe("live map: sorting a step into a station", () => {
  it("sorts the chat's built-in tools", () => {
    expect(classifyHop(hop("Read", { decision: "Reading notes.md" }))).toEqual({ station: "files", label: "notes.md", phrase: "read notes.md" });
    expect(classifyHop(hop("Read", { decision: "Reading a file" }))).toEqual({ station: "files", label: "Read", phrase: "read a file" });
    expect(classifyHop(hop("Write", { file: "tethr/files/plans/q4.md" }))).toEqual({ station: "files", label: "plans/q4.md", phrase: "wrote plans/q4.md" });
    expect(classifyHop(hop("Edit", { file: "tethr/files/plans/q4.md" })).phrase).toBe("edited plans/q4.md");
    expect(classifyHop(hop("Grep", { decision: "Searching files" }))).toEqual({ station: "files", label: "Grep", phrase: "searched its files" });
    expect(classifyHop(hop("Glob")).station).toBe("files");
    expect(classifyHop(hop("WebSearch", { decision: "Searching the web for “malaria pills price”" }))).toEqual({ station: "web", label: "WebSearch", phrase: "searched the web" });
    expect(classifyHop(hop("WebFetch", { decision: "Opening www.example.com/pricing/plans" }))).toEqual({ station: "web", label: "example.com", phrase: "opened example.com" });
    expect(classifyHop(hop("WebFetch", { decision: "Opening a web page" }))).toEqual({ station: "web", label: "WebFetch", phrase: "opened a web page" });
    expect(classifyHop(hop("Skill"))).toEqual({ station: "skills", label: "Skill", phrase: "loaded a playbook" });
    expect(classifyHop(hop("ToolSearch"))).toEqual({ station: "tools", label: "ToolSearch", phrase: "looked up tools" });
    expect(classifyHop(hop("TodoWrite")).phrase).toBe("updated its plan");
    expect(classifyHop(hop("Bash", { decision: "Run: curl https://internal/secret" }))).toEqual({ station: "tools", label: "Bash", phrase: "ran a shell command" });
    expect(classifyHop(hop("SomethingNew"))).toEqual({ station: "tools", label: "SomethingNew", phrase: "used SomethingNew" });
  });

  it("puts Memory.md and the memory tools on the memory station", () => {
    expect(classifyHop(hop("Edit", { file: "tethr/Memory.md" }))).toEqual({ station: "memory", label: "tethr/Memory.md", phrase: "edited tethr/Memory.md" });
    expect(classifyHop(hop("Read", { decision: "Reading Memory.md" })).station).toBe("memory");
    for (const tool of ["memory", "recall", "skill_save", "tidy_note", "record_decision"]) expect(classifyHop(hop(`mcp__tethr__${tool}`)).station).toBe("memory");
    expect(classifyHop(hop("mcp__tethr__recall", { decision: "Searching past chats for “Jane's refund”" }))).toEqual({ station: "memory", label: "recall", phrase: "searched past chats" });
  });

  it("sorts tethr's own tools: you, the team, skills, goals, files", () => {
    const stationOf = (tool: string) => classifyHop(hop(`mcp__tethr__${tool}`)).station;
    expect(["ask", "checklist", "need_connection"].map(stationOf)).toEqual(["you", "you", "you"]);
    expect(["team_list", "create_agent", "assign_task", "update_agent", "set_budget"].map(stationOf)).toEqual(["team", "team", "team", "team", "team"]);
    expect(["skill_view", "growth_map", "map_area", "propose_lesson", "study", "plan_study", "submit_findings", "finish_study"].map(stationOf).every((s) => s === "skills")).toBe(true);
    expect(["goals_list", "save_goal", "save_metric", "record_metric"].map(stationOf)).toEqual(["goals", "goals", "goals", "goals"]);
    expect(classifyHop(hop("mcp__tethr__make_document", { file: "tethr/files/reports/november.pdf" }))).toEqual({ station: "files", label: "reports/november.pdf", phrase: "made a document: reports/november.pdf" });
    expect(classifyHop(hop("mcp__tethr__score_list"))).toEqual({ station: "tools", label: "score list", phrase: "used score list" });
    expect(classifyHop(hop("mcp__tethr__ask")).phrase).toBe("asked a question");
  });

  it("knows every tool tethr has, so a new one can't land on the wrong station unnoticed", () => {
    const fallback = TETHR_TOOL_DEFS.map((d) => d.name).filter((name) => classifyHop(hop(`mcp__tethr__${name}`)).station === "tools");
    // Scoring a list and keyword ideas are plain tools; everything else has a station of its own.
    expect(fallback.sort()).toEqual(["keyword_ideas", "score_list"]);
  });

  it("sorts a connector's tools by the connector, using the gate's own label", () => {
    expect(classifyHop(hop("mcp__claude_ai_Gmail__search_threads", { decision: "Gmail: search threads" }))).toEqual({ station: "connection:Gmail", label: "search threads", phrase: "used Gmail: search threads" });
    expect(classifyHop(hop("mcp__claude_ai_Google_Calendar__create_event", { decision: "Calendar: create event — “Dinner with Jane”" }))).toEqual({
      station: "connection:Google Calendar",
      label: "create event",
      phrase: "used Google Calendar: create event",
    });
    // Phase 36: the Claude Code `posthog` server is the PostHog connection; another server stays by its own name.
    expect(classifyHop(hop("mcp__posthog__exec")).station).toBe("connection:PostHog");
    expect(classifyStep({ tool: "mcp__posthog__exec" }).station).toBe("connection:PostHog");
    expect(classifyStep({ tool: "mcp__github__list_issues" }).station).toBe("connection:github");
    // Google Ads' tools run on tethr's own server and still count as Google Ads.
    for (const tool of GOOGLE_ADS_WRITE_TOOLS) expect(classifyHop(hop(`mcp__tethr__${tool}`)).station).toBe("connection:Google Ads");
    expect(classifyHop(hop("mcp__tethr__google_ads_report"))).toEqual({ station: "connection:Google Ads", label: "google ads report", phrase: "read the Google Ads account" });
    // The UI passes the hop's own connector label; the result is the same.
    expect(classifyStep({ tool: "mcp__claude_ai_Gmail__search_threads", connector: "Gmail" }).station).toBe("connection:Gmail");
    expect(classifyStep({ tool: "mcp__tethr__ads_change", connector: "Google Ads" }).station).toBe("connection:Google Ads");
  });

  it("sends a refusal or a card to the approvals station, named by where it was headed", () => {
    expect(classifyHop(hop("mcp__claude_ai_Gmail__send_message", { status: "blocked", reason: "waiting for approval in tethr — Email to jane@partner.com" }))).toEqual({
      station: "approvals",
      label: "Gmail",
      phrase: "was stopped at the approval gate: Gmail",
    });
    expect(classifyHop(hop("WebFetch", { status: "blocked", decision: "Opening 127.0.0.1/api" }))).toEqual({ station: "approvals", label: "WebFetch", phrase: "was stopped at the approval gate: WebFetch" });
    expect(classifyHop(hop("mcp__tethr__delete_files", { status: "blocked" })).label).toBe("delete files");
  });

  it("has a station for every case, and node ids for each", () => {
    expect(ACTIVITY_STATIONS).toEqual(["you", "memory", "files", "web", "team", "skills", "approvals", "goals", "tools"]);
    expect(classifyStep({}).station).toBe("tools");
    expect(stationNodeId("files")).toBe("station:files");
    expect(stationNodeId("connection:Gmail")).toBe("connection:Gmail");
  });
});

describe("live map: labels are names only", () => {
  it("keeps a file's last two parts and a host without its path, port or query", () => {
    expect(fileLabel("/Users/sam/Drive/00 Tethr/tethr/files/clients/acme/plan.md")).toBe("acme/plan.md");
    expect(fileLabel("plan.md")).toBe("plan.md");
    expect(fileLabel("C:\\work\\files\\plan.md")).toBe("files/plan.md");
    expect(hostLabel("WWW.Example.com:8443")).toBe("example.com");
    expect(hostLabel("a.b.c.docs.example.co.uk")).toBe("example.co.uk");
    expect(hostLabel("localhost")).toBe("");
    expect(hostLabel("exa mple.com/x")).toBe("");
    expect(plainToolName("mcp__claude_ai_Gmail__search_threads")).toBe("search threads");
    expect(plainToolName("Read")).toBe("Read");
  });

  it("never carries a step's words: no query, address, message or input", () => {
    const leaky: TethrRouteHop[] = [
      hop("WebFetch", { decision: "Opening shop.example.com/orders/8841?email=jane@x.com&token=abc123" }),
      hop("WebSearch", { decision: "Searching the web for “jane doe malaria refund”" }),
      hop("mcp__claude_ai_Gmail__send_message", { decision: "Email to jane@partner.com — “Your refund of $240”", reason: "Subject: refund" }),
      hop("mcp__claude_ai_Stripe__create_refund", { status: "blocked", decision: "Stripe: create refund", reason: "waiting for approval in tethr — refund ch_3Nabc of $240 to jane@x.com" }),
      hop("mcp__tethr__memory", { decision: "Saving to memory", reason: "Jane prefers email" }),
      hop("mcp__tethr__recall", { decision: "Searching past chats for “jane's card 4111”" }),
      hop("Bash", { decision: "Run: cat ~/.ssh/id_rsa" }),
      hop("mcp__tethr__save_metric", { decision: "Saving metric “Jane's orders”" }),
    ];
    const out = JSON.stringify(leaky.map(classifyHop));
    for (const secret of ["jane", "Jane", "8841", "token", "abc123", "refund of", "$240", "ch_3N", "4111", "id_rsa", "orders", "malaria", "Subject"]) expect(out).not.toContain(secret);
    expect(classifyHop(leaky[0]!)).toEqual({ station: "web", label: "shop.example.com", phrase: "opened shop.example.com" });
  });

  it("strips control and direction characters and caps a label at 80 characters", () => {
    expect(cleanLabel("plan\u202Egnp.exe\u0000\u200B.md")).toBe("plan gnp.exe .md");
    expect(cleanLabel("two\nlines\tand  spaces")).toBe("two lines and spaces");
    const long = fileLabel(`files/${"x".repeat(200)}.md`);
    expect(long.length).toBe(ACTIVITY_LABEL_MAX);
    expect(long.endsWith("…")).toBe(true);
    const sorted = classifyHop(hop("Write", { file: `files/\u202Eevil\u2066name${"y".repeat(120)}.md` }));
    expect(sorted.label).not.toMatch(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/);
    expect(sorted.label.length).toBeLessThanOrEqual(ACTIVITY_LABEL_MAX);
    expect(sorted.phrase.length).toBeLessThanOrEqual(ACTIVITY_LABEL_MAX);
  });
});

describe("live map: reading what tethr wrote itself", () => {
  it("tells a task from a roll-up, a check-in and a review by a turn's opening line", () => {
    expect(readOpening("Task WD-12: Check competitor prices\n\nYou are @scout")).toEqual({ kind: "task", identifier: "WD-12" });
    expect(readOpening("Task: Check competitor prices")).toEqual({ kind: "task", identifier: null });
    expect(readOpening("Roll-up WD-3: Paid search test")).toEqual({ kind: "rollup", identifier: "WD-3" });
    expect(readOpening("Report from @keyword-scout: WD-9 Keywords")).toEqual({ kind: "nudge", identifier: null });
    expect(readOpening("Check-in: 2 reports from @scout, @mailer")).toEqual({ kind: "checkin", identifier: null });
    expect(readOpening("Daily review")).toEqual({ kind: "review", identifier: null });
    expect(readOpening("Sam approved: send the email")).toEqual({ kind: "other", identifier: null });
  });

  it("reads a report card's outcome back from its headline", () => {
    const agent = { tag: "@scout" } as TeamAgent;
    for (const outcome of ["done", "update", "waiting", "capped", "skipped", "failed"] as const) {
      expect(readReportHeadline(reportHeadline({ agent, title: "Check prices", identifier: "WD-12", outcome }))).toEqual({ outcome, identifier: "WD-12" });
    }
    expect(readReportHeadline(reportHeadline({ agent, title: "Google Ads", outcome: "held" }))).toEqual({ outcome: "held", identifier: null });
    expect(readReportHeadline(reportHeadline({ agent, title: "No id here", outcome: "done" }))).toEqual({ outcome: "done", identifier: null });
    expect(readReportHeadline("something else entirely")).toEqual({ outcome: "failed", identifier: null });
  });

  it("makes initials", () => {
    expect(initialsOf("Sam Rivera")).toBe("SR");
    expect(initialsOf("Dana van der Lee")).toBe("DL");
    expect(initialsOf("cher")).toBe("CH");
    expect(initialsOf("  ")).toBe("?");
  });
});

const support = await getEmbeddedPostgresTestSupport();
const describePg = support.supported ? describe : describe.skip;

describePg("live map: the team's activity", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let companyId!: string;
  let dir!: string;
  let app!: express.Express;
  let sam!: typeof tethrMembers.$inferSelect;
  let dana!: typeof tethrMembers.$inferSelect;
  let lead!: TeamAgent;
  let sub!: TeamAgent;
  let mailer!: TeamAgent;
  const PERSON = { type: "board", source: "local_implicit", userId: "local-board", isInstanceAdmin: true };
  /** Ten minutes ago: the scenario's rows are dated from here, a few seconds apart. */
  const T0 = Date.now() - 10 * 60_000;
  const at = (seconds: number) => new Date(T0 + seconds * 1000);

  const fakeClaude = async (ctx: AdapterExecutionContext): Promise<AdapterExecutionResult> => {
    await ctx.onLog("stdout", JSON.stringify({ type: "result", result: "Done.", is_error: false }) + "\n");
    return { exitCode: 0, signal: null, timedOut: false, summary: "ok" };
  };
  const appFor = (actor: Record<string, unknown>) => {
    const a = express();
    a.use(express.json());
    a.use((req, _res, next) => {
      (req as unknown as { actor: unknown }).actor = actor;
      next();
    });
    a.use("/api", tethrRoutes(db));
    return a;
  };
  const makeAgent = async (spec: Record<string, unknown>, leadOf?: TeamAgent) => {
    const team = teamService(db);
    return team.create(
      companyId,
      validateTeamSpec(
        { title: "Paid search", mission: "Runs paid search.", instructions: "Plan and run paid search campaigns well.", ...spec },
        { takenTags: await team.takenTags(companyId), connectors: teamConnectorLabels(companyId), ...(leadOf ? { lead: { tag: leadOf.tag, connectors: leadOf.connectors } } : {}) },
      ),
      { userId: "local-board", via: "approval" },
      leadOf ? { lead: leadOf } : {},
    );
  };
  type RunInput = Partial<typeof tethrRouteRuns.$inferInsert> & { threadId: string; createdAt: Date };
  async function run(input: RunInput) {
    const [row] = await db
      .insert(tethrRouteRuns)
      .values({ companyId, requestText: "x", invocationSource: "chat", status: "done", hops: [], updatedAt: input.createdAt, ...input })
      .returning();
    return row!;
  }
  const step = (tool: string, seconds: number, over: Partial<TethrRouteHop> = {}) => hop(tool, { at: at(seconds).toISOString(), toolUseId: `tu_${seconds}`, ...over });
  const activity = () => teamActivity(db, companyId);
  const texts = (events: ActivityEvent[]) => events.map((e) => e.text);
  const find = (a: TeamActivity, id: string) => a.events.find((e) => e.id === id);

  let mainTurn!: Awaited<ReturnType<typeof run>>;
  let taskTurn!: Awaited<ReturnType<typeof run>>;
  let cardId!: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tethr-activity-"));
    for (const [key, name] of [
      ["TETHR_CHATS_FILE", "chats.json"],
      ["TETHR_INTEGRATIONS_FILE", "integrations.json"],
      ["TETHR_PAUSED_FILE", "paused.json"],
      ["TETHR_CONNECTOR_CHANGES_FILE", "changes.json"],
      ["TETHR_QUESTIONS_FILE", "questions.json"],
      ["TETHR_CHECKLISTS_FILE", "checklists.json"],
      ["TETHR_STUDIES_FILE", "studies.json"],
      ["TETHR_LEARNING_FILE", "learning.json"],
      ["TETHR_SETUP_FILE", "setup.json"],
      ["TETHR_BRAIN_FILE", "brain.json"],
      ["TETHR_OVERSEERS_FILE", "overseers.json"],
      ["TETHR_MEMORY_FILE", "memory.json"],
    ]) {
      process.env[key!] = path.join(dir, name!);
    }
    process.env.TETHR_ASSISTANT_HOME = path.join(dir, "home");
    process.env.TETHR_WORKSPACE_DIR = path.join(dir, "workspace");
    process.env.TETHR_MEMORY_DIR = path.join(dir, "memory");
    delete process.env.SLACK_BOT_TOKEN;
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-tethr-activity-");
    db = createDb(tempDb.connectionString);
    companyId = (await seedTethrCore(db)).companyId;
    [sam] = await db.insert(tethrMembers).values({ companyId, name: "Sam Rivera", position: "founder", title: "Founder", role: "admin", status: "active" }).returning();
    [dana] = await db.insert(tethrMembers).values({ companyId, name: "Dana Lee", position: "growth", title: "Head of growth", role: "member", status: "active" }).returning();
    app = appFor(PERSON);
    resetAssistantRunnerForTests();
    setAssistantRunnerForTests(assistantRunner(db, { execute: fakeClaude }));
    await updateIntegrations(companyId, { connectors: { "Google Ads": { mode: "ask" }, Gmail: { mode: "ask" } } });
    lead = await makeAgent({ name: "Paid Ads", connectors: ["Google Ads"], lead: true, schedule: { cron: "0 9 * * 1", brief: "Review the account." } });
    sub = await makeAgent({ name: "Keyword Scout", title: "Keyword research", connectors: [] }, lead);
    mailer = await makeAgent({ name: "Mailer", title: "Partner outreach", mission: "Writes partner outreach.", connectors: ["Gmail"] });
    // @mailer answers to Dana, so approving it lent nothing of Sam's (security re-review R3): Sam lends it his Gmail on Integrations.
    await request(app).put(`/api/tethr/${companyId}/connections/Gmail/loans`).send({ agentTag: mailer.tag, lent: true }).expect(200);

    // A person's message in the main chat. Everything it said and was given is marked SECRET.
    mainTurn = await run({
      threadId: chats.mainThreadId(companyId),
      requestText: "SECRET-REQUEST refund Jane Doe, card 4111 1111 1111 1111",
      resultText: "SECRET-ANSWER Jane's refund is on its way",
      requestedByUserId: "local-board",
      createdAt: at(0),
      updatedAt: at(70),
      hops: [
        step("WebFetch", 10, { decision: "Opening www.example.com/private/path?q=SECRET-QUERY" }),
        step("Read", 20, { decision: "Reading notes.md" }),
        step("mcp__claude_ai_Gmail__search_threads", 30, { actorTag: "Gmail", decision: "Gmail: search threads SECRET-SEARCH" }),
        step("mcp__tethr__memory", 40, { actorTag: "Tethr tools", decision: "Saving to memory", reason: "SECRET-NOTE" }),
        step("Write", 50, { file: "tethr/files/plans/q4.md", decision: "Writing q4.md" }),
        step("mcp__claude_ai_Gmail__send_message", 60, { actorTag: "Gmail", status: "blocked", decision: "Email to jane@partner.com", reason: "waiting for approval in tethr SECRET-EMAIL-BODY" }),
        step("mcp__claude_ai_Stripe__create_refund", 65, { actorTag: "Stripe", status: "blocked", decision: "Stripe: create refund", reason: "Stripe is read-only in Tethr SECRET-REFUND" }),
      ],
    });
    // A task tethr handed the lead: still running. Its budget change is in the change feed.
    taskTurn = await run({
      threadId: lead.threadId,
      agentId: lead.agentId,
      sourceKey: "chat-system",
      status: "running",
      requestText: "Task WD-7: SECRET-TASK-TITLE\n\nSECRET-TASK-BRIEF",
      createdAt: at(120),
      updatedAt: at(150),
      hops: [step("mcp__tethr__google_ads_report", 130, { actorTag: "Tethr tools" }), step("mcp__tethr__ads_set_budget", 150, { actorTag: "Google Ads", decision: "Set SECRET-CAMPAIGN budget" })],
    });
    await recordChange(db, companyId, {
      by: { kind: "agent", name: lead.tag },
      kind: "spend",
      summary: `set "Brand"'s daily budget from $30 to $25 in Google Ads`,
      how: "auto",
      connector: "Google Ads",
      runId: taskTurn.id,
      threadId: lead.threadId,
      meta: { tool: "ads_set_budget", cls: "money" },
      at: at(151),
    });
    // The sub-agent's last turn failed, then it reported that to its lead.
    await run({ threadId: sub.threadId, agentId: sub.agentId, sourceKey: "chat-system", status: "failed", error: "SECRET-ERROR", requestText: "Task WD-8: SECRET-SUBTASK", createdAt: at(160), updatedAt: at(175) });
    await run({
      threadId: lead.threadId,
      agentId: sub.agentId,
      sourceKey: AGENT_REPORT_SOURCE,
      requestText: reportHeadline({ agent: sub, title: "SECRET-SUBTASK", identifier: "WD-8", outcome: "failed" }),
      resultText: "SECRET-REPORT",
      createdAt: at(176),
    });
    // The mailer asks its person a question; tethr hands the admin a checklist.
    await askQuestion(companyId, { ...parseAsk({ question: "SECRET-QUESTION about Jane?" }), threadId: mailer.threadId, runId: null, agentTag: mailer.tag }, at(180));
    await createChecklist(
      companyId,
      { ...parseChecklist({ title: "SECRET-CHECKLIST", steps: [{ do: "SECRET-STEP one" }, { do: "SECRET-STEP two" }] }), threadId: chats.mainThreadId(companyId), runId: null, agentTag: null },
      at(190),
    );
    // The email the gate held becomes a card for the admin.
    const router = await db.query.agents.findFirst({ where: (a, { and: all, eq: is }) => all(is(a.companyId, companyId), is(a.name, "Tethr")) });
    const card = await gatingService(db).createOutput({
      companyId,
      agentId: router!.id,
      agentTag: "@tethr",
      routeRunId: mainTurn.id,
      kind: "external_action",
      title: "Email to jane@partner.com SECRET-CARD-TITLE",
      body: "SECRET-CARD-BODY",
      sensitivity: "public",
      meta: { threadId: chats.mainThreadId(companyId), connector: "Gmail", toolName: "mcp__claude_ai_Gmail__send_message", toolInput: { to: "jane@partner.com", body: "SECRET-TOOL-INPUT" } },
    });
    cardId = card.id;
  }, 90_000);

  afterAll(async () => {
    await settleBackgroundRuns(db);
    setAssistantRunnerForTests(null);
    clearLiveCache();
    await tempDb?.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("tells each thing once, newest first, in plain sentences", async () => {
    const a = await activity();
    const times = a.events.map((e) => Date.parse(e.at));
    expect(times).toEqual([...times].sort((x, y) => y - x));
    expect(new Set(a.events.map((e) => e.id)).size).toBe(a.events.length);
    expect(texts(a.events)).toEqual([
      "tethr asked Sam Rivera to approve a message to someone outside in Gmail",
      // Phase 33: the person who approved @mailer lent it their own Gmail, which is news on a team of more than one.
      "Sam Rivera lent Gmail (from This computer's login) to @mailer",
      "tethr gave Sam Rivera a checklist",
      "@mailer asked Dana Lee a question",
      "@keyword-scout told @paid-ads it couldn't finish WD-8",
      "@keyword-scout started WD-8",
      `@paid-ads set "Brand"'s daily budget from $30 to $25 in Google Ads`,
      "@paid-ads read the Google Ads account",
      "@paid-ads started WD-7",
      "tethr answered Sam Rivera",
      "tethr was stopped at the approval gate: Stripe",
      "tethr wrote plans/q4.md",
      "tethr saved a note to memory",
      "tethr used Gmail: search threads",
      "tethr read notes.md",
      "tethr opened example.com",
      "tethr started on a message from Sam Rivera",
    ]);
  });

  it("doesn't tell a tool call twice: the change, the card and the report stand for their steps", async () => {
    const a = await activity();
    const steps = a.events.filter((e) => e.kind === "step");
    // The budget tool call is the change; the held email is the card; the refusal is its own step.
    expect(steps.some((e) => e.id === `step:${taskTurn.id}:tu_150`)).toBe(false);
    // (Besides the loan of Gmail to @mailer, which is a change of its own.)
    expect(a.events.filter((e) => e.kind === "change" && !e.text.includes(" lent "))).toHaveLength(1);
    expect(steps.some((e) => e.id === `step:${mainTurn.id}:tu_60`)).toBe(false);
    expect(find(a, `card.made:${cardId}`)).toMatchObject({ kind: "card.made", tone: "waiting", from: "tethr", to: `person:${sam.id}`, cardId, runId: mainTurn.id });
    expect(find(a, `step:${mainTurn.id}:tu_65`)).toMatchObject({ tone: "bad", to: "station:approvals" });
    // A failed task's report says how it ended; there is no separate "turn failed".
    expect(a.events.filter((e) => e.kind === "turn.ended").map((e) => e.text)).toEqual(["tethr answered Sam Rivera"]);
  });

  it("points each event from who did it to what it touched, with its tone", async () => {
    const a = await activity();
    expect(find(a, `turn.started:${mainTurn.id}`)).toMatchObject({ from: `person:${sam.id}`, to: "tethr", tone: "working", threadId: chats.mainThreadId(companyId) });
    expect(find(a, `turn.ended:${mainTurn.id}`)).toMatchObject({ from: "tethr", to: `person:${sam.id}`, tone: "ok" });
    expect(find(a, `turn.started:${taskTurn.id}`)).toMatchObject({ from: "tethr", to: "agent:@paid-ads", tone: "working", threadId: lead.threadId });
    expect(find(a, `step:${mainTurn.id}:tu_10`)).toMatchObject({ from: "tethr", to: "station:web", tone: "neutral" });
    expect(find(a, `step:${mainTurn.id}:tu_30`)).toMatchObject({ to: "connection:Gmail" });
    expect(find(a, `step:${taskTurn.id}:tu_130`)).toMatchObject({ from: "agent:@paid-ads", to: "connection:Google Ads" });
    const change = a.events.find((e) => e.kind === "change" && !e.text.includes(" lent "))!;
    expect(change).toMatchObject({ from: "agent:@paid-ads", to: "connection:Google Ads", tone: "ok", runId: taskTurn.id });
    const report = a.events.find((e) => e.kind === "report")!;
    // A sub-agent reports to its lead, and its task turn was started by the lead's side of the map.
    expect(report).toMatchObject({ from: "agent:@keyword-scout", to: "agent:@paid-ads", tone: "bad" });
    expect(a.events.find((e) => e.text === "@keyword-scout started WD-8")).toMatchObject({ from: "agent:@paid-ads", to: "agent:@keyword-scout" });
    expect(a.events.find((e) => e.kind === "question.asked")).toMatchObject({ from: "agent:@mailer", to: `person:${dana.id}`, tone: "waiting", threadId: mailer.threadId });
    expect(a.events.find((e) => e.kind === "checklist.made")).toMatchObject({ from: "tethr", to: `person:${sam.id}`, tone: "waiting" });
  });

  it("carries names only: nothing a turn said, a tool was given, or a card shows", async () => {
    const body = JSON.stringify(await activity());
    expect(body).not.toContain("SECRET");
    for (const leak of ["Jane", "jane@", "4111", "private/path", "q=", "refund is on its way", "read-only in Tethr", "waiting for approval"]) expect(body).not.toContain(leak);
    // The same through the route.
    const res = await request(app).get(`/api/tethr/${companyId}/activity`).expect(200);
    expect(JSON.stringify(res.body)).not.toContain("SECRET");
    expect(res.body.events.length).toBeGreaterThan(10);
  });

  it("shows who is on the map and what each is doing now", async () => {
    const { nodes } = await activity();
    expect(nodes.people).toEqual([
      { id: sam.id, name: "Sam Rivera", initials: "SR", title: "Founder", waiting: 2 },
      { id: dana.id, name: "Dana Lee", initials: "DL", title: "Head of growth", waiting: 1 },
    ]);
    expect(nodes.tethr).toEqual({ running: false, since: null, context: null, runsOn: null });
    const byTag = Object.fromEntries(nodes.agents.map((n) => [n.tag, n]));
    expect(byTag["@paid-ads"]).toMatchObject({ name: "Paid Ads", leadTag: null, paused: false, learner: false, state: "working", since: at(120).toISOString(), waitsOn: null, schedule: "Mondays 9:00 am", ownerId: dana.id, threadId: lead.threadId });
    expect(typeof byTag["@paid-ads"]!.nextRunAt).toBe("string");
    expect(byTag["@keyword-scout"]).toMatchObject({ leadTag: "@paid-ads", state: "held", why: "Its last turn failed", since: at(175).toISOString(), schedule: null, lastReportAt: at(176).toISOString() });
    expect(byTag["@mailer"]).toMatchObject({ state: "waiting", waitsOn: { kind: "person", id: dana.id }, since: at(180).toISOString(), why: null });
    expect(nodes.connections).toEqual([
      { label: "Google Ads", owner: "@paid-ads", approvedMonthly: null, planned: null, spent: null, currency: "USD" },
      { label: "Gmail", owner: "@mailer", approvedMonthly: null, planned: null, spent: null, currency: "USD" },
    ]);
  });

  it("shows how full the main chat is, and one chat's own figures when asked", async () => {
    await chats.setSession(companyId, chats.mainThreadId(companyId), { sessionId: "s1", sessionParams: null, lastTurnAt: new Date().toISOString(), contextTokens: 60_000 });
    await chats.setSession(companyId, lead.threadId, { sessionId: "s2", sessionParams: null, lastTurnAt: new Date().toISOString(), contextTokens: 400_000 });
    const a = await teamActivity(db, companyId, { thread: lead.threadId });
    expect(a.nodes.tethr.context).toEqual({ tokens: 60_000, limit: ROTATE_CONTEXT_TOKENS, fill: 0.4 });
    expect(a.thread).toEqual({ id: lead.threadId, context: { tokens: 400_000, limit: ROTATE_CONTEXT_TOKENS, fill: 1 }, runsOn: null });
    expect((await activity()).thread).toBeUndefined();
  });

  it("tells a decision once, and a person's own change to an agent", async () => {
    await gatingService(db).decide({ companyId, outputId: cardId, decision: "reject", reviewer: "local-board" });
    await teamService(db).setPaused(companyId, mailer.tag, true, { userId: "local-board" });
    const a = await activity();
    const decided = a.events.filter((e) => e.text.includes("turned down"));
    expect(decided).toHaveLength(1);
    expect(decided[0]).toMatchObject({ kind: "card.decided", from: `person:${sam.id}`, to: "tethr", tone: "neutral", text: "Sam Rivera turned down tethr's request for a message to someone outside in Gmail", cardId });
    expect(a.events[0]).toMatchObject({ kind: "change", from: `person:${sam.id}`, to: "agent:@mailer", text: "Sam Rivera paused @mailer: no scheduled or assigned runs until it's resumed" });
    expect(a.nodes.agents.find((n) => n.tag === "@mailer")).toMatchObject({ paused: true });
    expect(a.nodes.people.find((p) => p.id === sam.id)!.waiting).toBe(1);
  });

  it("tells a hold as a hold: a missing connection, a daily limit, a budget", async () => {
    await run({ threadId: chats.mainThreadId(companyId), agentId: mailer.agentId, sourceKey: AGENT_REPORT_SOURCE, requestText: reportHeadline({ agent: mailer, title: "Stripe", outcome: "held" }), createdAt: at(200) });
    await run({ threadId: chats.mainThreadId(companyId), agentId: lead.agentId, sourceKey: AGENT_REPORT_SOURCE, requestText: reportHeadline({ agent: lead, title: "SECRET-CAPPED", identifier: "WD-9", outcome: "capped" }), createdAt: at(205) });
    await run({ threadId: mailer.threadId, agentId: mailer.agentId, sourceKey: "chat-system", status: "failed", error: "Budget: SECRET-BUDGET-REASON", requestText: "Task WD-10: SECRET", createdAt: at(210), updatedAt: at(211) });
    await askQuestion(companyId, { ...parseAsk({ question: "SECRET-CONNECTION-QUESTION" }), threadId: mailer.threadId, runId: null, agentTag: mailer.tag, connection: { key: "Stripe" } }, at(215));
    const a = await activity();
    const holds = a.events.filter((e) => e.kind === "hold");
    expect(holds.map((e) => [e.text, e.tone, e.from, e.to])).toEqual([
      ["@paid-ads reached its daily limit", "bad", "agent:@paid-ads", "agent:@paid-ads"],
      ["@mailer is waiting on a connection", "bad", "agent:@mailer", "agent:@mailer"],
    ]);
    expect(a.events.find((e) => e.text === "@mailer was stopped by its budget")).toMatchObject({ kind: "turn.ended", tone: "bad" });
    expect(a.events.find((e) => e.text === "@mailer can't run until Stripe is connected")).toMatchObject({ kind: "question.asked", tone: "bad", from: "agent:@mailer" });
    expect(JSON.stringify(a)).not.toContain("SECRET");
  });

  it("tells the learner's studies, and what it saved goes back to tethr", async () => {
    const sage = await enableLearner(db, companyId, { userId: "local-board" });
    const study: Study = {
      id: "study-1",
      kind: "learn",
      trigger: "asked",
      by: "Sam Rivera",
      asked: "SECRET-TOPIC",
      status: "done",
      depth: "quick",
      topic: "SECRET-TOPIC",
      why: "SECRET-WHY",
      area: "paid",
      questions: ["SECRET-Q"],
      baseline: null,
      findings: [],
      researchSummary: null,
      verdicts: [],
      summary: "SECRET-SUMMARY",
      skills: [{ name: "secret-skill-name", description: "d", area: "paid", change: "new", whatChanged: "w", body: "b", before: null, status: "applied", at: at(400).toISOString() }],
      reason: null,
      runs: {},
      cardRunId: null,
      mainCardRunId: null,
      startedAt: at(300).toISOString(),
      finishedAt: at(400).toISOString(),
    };
    await saveStudy(companyId, study);
    const a = await activity();
    expect(a.events.find((e) => e.id === "study.started:study-1")).toMatchObject({ from: `person:${sam.id}`, to: "agent:@sage", tone: "working", text: "@sage started a study", threadId: sage.threadId });
    expect(a.events.find((e) => e.id === "study.ended:study-1")).toMatchObject({ from: "agent:@sage", to: "tethr", tone: "ok", text: "@sage finished a study and saved a skill" });
    expect(a.nodes.agents.find((n) => n.tag === "@sage")).toMatchObject({ learner: true, state: "idle" });
    expect(JSON.stringify(a)).not.toMatch(/SECRET|secret-skill-name/);
  });

  it("keeps to the newest events asked for, and to what happened since", async () => {
    const two = await teamActivity(db, companyId, { limit: 2 });
    expect(two.events).toHaveLength(2);
    expect((await teamActivity(db, companyId, { since: new Date(Date.now() + 60_000) })).events).toEqual([]);
    const sinceTask = await teamActivity(db, companyId, { since: at(100) });
    expect(sinceTask.events.some((e) => e.id === `turn.started:${mainTurn.id}`)).toBe(false);
    expect(sinceTask.events.some((e) => e.id === `turn.started:${taskTurn.id}`)).toBe(true);
    expect((await teamActivity(db, companyId, { limit: 10_000 })).events.length).toBeLessThanOrEqual(ACTIVITY_LIMITS.maxEvents);
    // Phase 33: an admin sees the whole team; anyone else the agents and chats they may open.
    const whole = (await activity()).events.length;
    expect((await teamActivity(db, companyId, { viewer: { role: "admin", memberId: sam.id } })).events.length).toBe(whole);
    expect((await teamActivity(db, companyId, { viewer: { role: "member", memberId: dana.id } })).events.length).toBeLessThan(whole);
  });

  it("is for people only, and checks what it's asked", async () => {
    const res = await request(app).get(`/api/tethr/${companyId}/activity?limit=3`).expect(200);
    expect(res.body.events).toHaveLength(3);
    expect(Object.keys(res.body).sort()).toEqual(["events", "nodes", "now"]);
    expect((await request(app).get(`/api/tethr/${companyId}/activity?thread=${lead.threadId}`).expect(200)).body.thread.id).toBe(lead.threadId);
    await request(app).get(`/api/tethr/${companyId}/activity?since=yesterday-ish`).expect(400);
    await request(app).get(`/api/tethr/${companyId}/activity?thread=../../etc`).expect(400);
    const asAgent = appFor({ type: "agent", agentId: lead.agentId, companyId });
    expect((await request(asAgent).get(`/api/tethr/${companyId}/activity`).expect(403)).body.error).toBe("Only a person can read the team's activity.");
  });
});
