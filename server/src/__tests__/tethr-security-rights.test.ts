import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import type { AdapterExecutionContext, AdapterExecutionResult } from "@paperclipai/adapter-utils";
import { approvals, createDb, tethrAgentProfiles, tethrMembers, tethrOutputs, tethrRouteRuns } from "@paperclipai/db";
import { assistantRunner, resetAssistantRunnerForTests, setAssistantRunnerForTests } from "../tethr/assistant/runner.ts";
import { issueHookToken } from "../tethr/assistant/gate.ts";
import { handlePreToolUse } from "../tethr/assistant/hook-handler.ts";
import { runTethrTool } from "../tethr/assistant/tethr-tools.ts";
import { healInboxApprovedOutputs } from "../tethr/boot.ts";
import { gatingService } from "../tethr/gating.ts";
import { getIntegrations, updateIntegrations } from "../tethr/integrations.ts";
import { ownChatsService } from "../tethr/own-chats.ts";
import { updateSetup } from "../tethr/setup.ts";
import { setSlackChatPosterForTests, setSlackEmailLookupForTests } from "../tethr/slack-chat.ts";
import { fullMemberEmail, routeInboundKickoff } from "../tethr/slack.ts";
import { slackCardCode } from "../tethr/slack-codes.ts";
import { personName, UNNAMED_PERSON } from "../tethr/facts/who.ts";
import { setRoster } from "../tethr/overseers.ts";
import { teamConnectorLabels, teamService } from "../tethr/team.ts";
import { effectiveSettings } from "../tethr/agent-settings.ts";
import { validateTeamSpec } from "../tethr/team-spec.ts";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { settleBackgroundRuns } from "./helpers/settle-background.js";

// Security audit, 2026-11-13 (review A, and C6): what a person may do holds on
// every path, not only on the route a person would normally use. A boot repair,
// a tool tethr runs for whoever is speaking, an agent's settings sheet, a money
// card, a word in Slack and an email nobody checked each used to be a way round.

const support = await getEmbeddedPostgresTestSupport();
const describePg = support.supported ? describe : describe.skip;

describePg("rights hold on every path", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let dir!: string;
  let companyId!: string;
  let tethrAgentId!: string;
  let mark!: typeof tethrMembers.$inferSelect;
  let alec!: typeof tethrMembers.$inferSelect;
  let bea!: typeof tethrMembers.$inferSelect;
  let adsTag!: string;
  let adsAgentId!: string;
  let booksAgentId!: string;
  const posts: Array<{ channel?: string; threadTs?: string; text: string }> = [];

  const execute = async (ctx: AdapterExecutionContext): Promise<AdapterExecutionResult> => {
    await ctx.onLog("stdout", JSON.stringify({ type: "result", result: "Done.", is_error: false, session_id: "s1" }) + "\n");
    return { exitCode: 0, signal: null, timedOut: false, sessionId: "s1", summary: "Done." };
  };

  const session = (userId: string, role: string, extra: Record<string, unknown> = {}) => ({
    type: "board",
    source: "session",
    userId,
    userName: `sign-in ${userId}`,
    userEmail: null,
    companyIds: [companyId],
    memberships: [{ companyId, membershipRole: role, status: "active" }],
    isInstanceAdmin: false,
    ...extra,
  });
  let apps!: Record<"local" | "admin" | "alec" | "bea" | "viewer" | "stranger" | "agent", express.Express>;
  const appFor = async (actor: Record<string, unknown>) => {
    const { tethrRoutes } = await import("../routes/tethr.ts");
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as unknown as { actor: unknown }).actor = actor;
      next();
    });
    app.use("/api", tethrRoutes(db));
    return app;
  };
  const api = (who: keyof typeof apps) => request(apps[who]);
  const url = (p: string) => `/api/tethr/${companyId}${p}`;

  const outputOf = async (id: string) => (await db.select().from(tethrOutputs).where(eq(tethrOutputs.id, id)))[0]!;
  const approvalOf = async (outputId: string) => (await db.select().from(approvals).where(eq(approvals.id, (await outputOf(outputId)).approvalId!)))[0]!;
  const pendingCards = (kind: string) => db.select().from(tethrOutputs).where(and(eq(tethrOutputs.companyId, companyId), eq(tethrOutputs.kind, kind), eq(tethrOutputs.status, "gated")));
  const clearCards = () => db.update(tethrOutputs).set({ status: "rejected" }).where(and(eq(tethrOutputs.companyId, companyId), eq(tethrOutputs.status, "gated")));

  /** A turn in a chat: a person's own message (from a member), or one tethr started. */
  const turnIn = async (threadId: string, from: { member?: typeof tethrMembers.$inferSelect; userId?: string; system?: boolean } = {}) => {
    const [run] = await db
      .insert(tethrRouteRuns)
      .values({
        companyId,
        requestText: "x",
        invocationSource: "chat",
        threadId,
        status: "running",
        hops: [],
        sourceKey: from.system ? "chat-system" : null,
        requestedByUserId: from.userId ?? from.member?.userId ?? null,
        requestedByMemberId: from.system ? null : (from.member?.id ?? null),
      })
      .returning();
    openTurns.add(run!.id);
    return run!;
  };
  /** A tool tethr runs in a turn, through the tools endpoint, as the chat's Claude session calls it. */
  const callTool = async (threadId: string, runId: string, name: string, args: Record<string, unknown>) => {
    const bearer = issueHookToken({ companyId, threadId, runId });
    return (await request(apps.local).post("/api/tethr/assistant/tools/call").set("authorization", `Bearer ${bearer}`).send({ name, arguments: args }).expect(200)).body as {
      isError: boolean;
      content: Array<{ text: string }>;
    };
  };

  const makeCard = (agentId: string, agentTag: string, over: { sensitivity?: "external" | "spend" | "pr"; meta?: Record<string, unknown>; kind?: "external_action" | "team_agent" | "blog_draft" } = {}) =>
    gatingService(db).createOutput({
      companyId,
      agentId,
      agentTag,
      kind: over.kind ?? "external_action",
      title: `Change a setting for ${agentTag}`,
      body: "What it would do.",
      sensitivity: over.sensitivity ?? "external",
      meta: { threadId: companyId, toolName: "mcp__claude_ai_Gmail__create_draft", toolInput: {}, ...over.meta },
    });

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tethr-security-rights-"));
    for (const [env, name] of [
      ["TETHR_CHATS_FILE", "chats.json"],
      ["TETHR_INTEGRATIONS_FILE", "integrations.json"],
      ["TETHR_SETUP_FILE", "setup.json"],
      ["TETHR_PAUSED_FILE", "paused.json"],
      ["TETHR_OVERSEERS_FILE", "overseers.json"],
      ["TETHR_MOUNTS_FILE", "mounts.json"],
      ["TETHR_MEMORY_FILE", "memory.json"],
      ["TETHR_QUESTIONS_FILE", "questions.json"],
      ["TETHR_CHECKLISTS_FILE", "checklists.json"],
      ["TETHR_CONNECTOR_CHANGES_FILE", "changes.json"],
      ["TETHR_LEARNING_FILE", "learning.json"],
    ] as const) {
      process.env[env] = path.join(dir, name);
    }
    process.env.TETHR_ASSISTANT_HOME = path.join(dir, "home");
    process.env.TETHR_WORKSPACE_DIR = path.join(dir, "workspace");
    delete process.env.SLACK_BOT_TOKEN;
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-tethr-security-rights-");
    db = createDb(tempDb.connectionString);
    const { seedTethrCore } = await import("../tethr/seed/tethr-core.ts");
    companyId = (await seedTethrCore(db)).companyId;
    const [profile] = await db.select().from(tethrAgentProfiles).where(eq(tethrAgentProfiles.companyId, companyId));
    tethrAgentId = profile!.agentId;

    [mark] = await db.insert(tethrMembers).values({ companyId, name: "Mark Karam", email: "mark@example.test", position: "founder", title: "Founder / CEO", role: "admin", userId: "u-mark", slackUserId: "UMARK0001" }).returning();
    [alec] = await db.insert(tethrMembers).values({ companyId, name: "Alec Rivera", email: "alec@example.test", position: "coo", title: "COO / Operations", role: "member", userId: "u-alec", slackUserId: "UALEC0001" }).returning();
    [bea] = await db.insert(tethrMembers).values({ companyId, name: "Bea Lind", email: "bea@example.test", position: "growth", title: "Growth / Marketing", role: "member", userId: "u-bea", slackUserId: "UBEA00001" }).returning();

    // Two agents: @ads answers to Alec, @books to Mark.
    resetAssistantRunnerForTests();
    setAssistantRunnerForTests(assistantRunner(db, { execute }));
    const team = teamService(db);
    const make = async (name: string, ownerMemberId: string) => {
      const spec = validateTeamSpec(
        { name, title: `${name} lead`, mission: `Looks after ${name}.`, instructions: `Do the ${name} work carefully and report.`, connectors: ["Gmail"] },
        { takenTags: await team.takenTags(companyId), connectors: teamConnectorLabels(companyId) },
      );
      const agent = await team.create(companyId, spec, { userId: "u-mark", via: "approval" });
      return team.update(companyId, agent.tag, { ownerMemberId }, { userId: "u-mark" });
    };
    const ads = await make("Ads", alec.id);
    adsTag = ads.tag;
    adsAgentId = ads.agentId;
    booksAgentId = (await make("Books", mark.id)).agentId;

    apps = {
      local: await appFor({ type: "board", source: "local_implicit", userId: "local-board", isInstanceAdmin: true }),
      admin: await appFor(session("u-mark", "owner")),
      alec: await appFor(session("u-alec", "operator")),
      bea: await appFor(session("u-bea", "operator")),
      viewer: await appFor(session("u-alec", "viewer")),
      stranger: await appFor(session("u-nobody", "operator")),
      agent: await appFor({ type: "agent", agentId: tethrAgentId, companyId }),
    };
    setSlackChatPosterForTests(async (p) => {
      posts.push(p);
      return { ok: true };
    });
  }, 120_000);

  /** Turns tethr started (an approval wakes the chat) finish before the database stops. */
  const settleTurns = async () => {
    for (let i = 0; i < 100; i++) {
      const busy = await db.select({ id: tethrRouteRuns.id }).from(tethrRouteRuns).where(and(eq(tethrRouteRuns.companyId, companyId), eq(tethrRouteRuns.status, "running")));
      if (busy.every((r) => openTurns.has(r.id))) return;
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  /** The turns a test opened by hand (they stay "running"; nothing will finish them). */
  const openTurns = new Set<string>();

  afterAll(async () => {
    await settleBackgroundRuns(db);
    await settleTurns();
    setSlackChatPosterForTests(null);
    setSlackEmailLookupForTests(null);
    resetAssistantRunnerForTests();
    await tempDb?.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
    for (const k of ["TETHR_PAUSED_FILE", "TETHR_OVERSEERS_FILE", "TETHR_MOUNTS_FILE", "TETHR_QUESTIONS_FILE", "TETHR_CHECKLISTS_FILE", "TETHR_CONNECTOR_CHANGES_FILE", "TETHR_LEARNING_FILE"]) delete process.env[k];
  });

  beforeEach(() => {
    resetAssistantRunnerForTests();
    setAssistantRunnerForTests(assistantRunner(db, { execute }));
    posts.length = 0;
  });

  // ---- A1: the boot repair --------------------------------------------------------

  /** What core's own approve route does to an approval row (it asks only for company access). */
  const approveCoreRow = async (outputId: string, userId: string) => {
    const approval = await approvalOf(outputId);
    await db.update(approvals).set({ status: "approved", decidedByUserId: userId, decidedAt: new Date() }).where(eq(approvals.id, approval.id));
  };

  it("A1: the boot repair applies a card approved through core only when that person may decide it", async () => {
    const tethrs = await makeCard(tethrAgentId, "@tethr");
    const newAgent = await makeCard(tethrAgentId, "@tethr", { kind: "team_agent", sensitivity: "external" });
    const marks = await makeCard(booksAgentId, "@books");
    // A member, a sign-in that isn't on the team, and core's nameless "board" flip rows they may not decide.
    await approveCoreRow(tethrs.id, "u-alec");
    await approveCoreRow(newAgent.id, "u-nobody");
    await approveCoreRow(marks.id, "board");
    await healInboxApprovedOutputs(db);
    for (const card of [tethrs, newAgent, marks]) {
      expect((await outputOf(card.id)).status, card.title).toBe("gated");
      // The core row waits again, so it can't be read as a decision later.
      expect(await approvalOf(card.id)).toMatchObject({ status: "pending", decidedByUserId: null, decidedAt: null });
    }

    // The agent's own person, and an admin, are applied as their decision would be, in their name.
    const mine = await makeCard(adsAgentId, adsTag);
    await approveCoreRow(mine.id, "u-alec");
    await approveCoreRow(tethrs.id, "u-mark");
    // The single user of a local install is the admin, as before.
    await approveCoreRow(marks.id, "local-board");
    await healInboxApprovedOutputs(db);
    expect(await outputOf(mine.id)).toMatchObject({ status: "approved", meta: { decidedBy: { memberId: alec.id, name: "Alec Rivera" } } });
    expect(await outputOf(tethrs.id)).toMatchObject({ status: "approved", meta: { decidedBy: { memberId: mark.id, name: "Mark Karam" } } });
    expect((await outputOf(marks.id)).status).toBe("approved");
    expect((await outputOf(newAgent.id)).status).toBe("gated");
    await clearCards();
  });

  // ---- A4: money approved past the budget ---------------------------------------------

  /** One tool call through the PreToolUse gate, in a turn tethr started in that chat. */
  const gate = async (threadId: string, tool: string, input: Record<string, unknown>) => {
    const run = await turnIn(threadId, { system: true });
    const reply = await handlePreToolUse(db, { companyId, threadId, runId: run.id }, { tool_name: tool, tool_input: input });
    return (JSON.parse(reply.stdout ?? "{}") as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }).hookSpecificOutput;
  };
  const META_BUDGET = "mcp__claude_ai_Meta_Ads__update_budget";
  const setMetaBudget = (monthlyCapUsd: number) =>
    updateIntegrations(companyId, { connectors: { "Meta Ads": { mode: "ask", autonomy: { spend: { mode: "ask", monthlyCapUsd }, outside: "ask", deletes: "ask" } } } });

  it("A4: money its agent's person approved counts against the budget until it runs, checked again when approved and when used", async () => {
    const team = teamService(db);
    // Mark gives @ads Meta Ads, lends it his own on Integrations (@ads answers to Alec, so giving the tool lends
    // nothing of Mark's: security re-review R3), and gives the connection a $1,000 approved budget.
    await team.update(companyId, adsTag, { connectors: ["Gmail", "Meta Ads"] }, { userId: "u-mark" });
    await api("admin").put(url("/connections/Meta%20Ads/loans")).send({ agentTag: adsTag, lent: true }).expect(200);
    await setMetaBudget(1000);
    const ads = (await team.get(companyId, adsTag))!;
    // $20 a day is $608 a month: each fits $1,000 alone, two don't.
    const budget = (n: number) => ({ campaign_id: `c${n}`, daily_budget: 20 });
    for (const n of [1, 2]) expect((await gate(ads.threadId, META_BUDGET, budget(n))).permissionDecision).toBe("deny");
    const [first, second] = (await pendingCards("external_action")).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    for (const card of [first!, second!]) expect(card).toMatchObject({ sensitivity: "spend", meta: { spend: { withinBudget: true } } });

    // Alec, @ads's person, approves the first. The second no longer fits beside it: an admin's now.
    await api("alec").post(url(`/outputs/${first!.id}/decide`)).send({ decision: "approve" }).expect(200);
    const refused = await api("alec").post(url(`/outputs/${second!.id}/decide`)).send({ decision: "approve" });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe("This one waits on Mark Karam: only they or an admin can decide it.");
    expect((await outputOf(second!.id)).status).toBe("gated");
    // A card made now counts the approved one from the start.
    expect((await gate(ads.threadId, META_BUDGET, budget(3))).permissionDecision).toBe("deny");
    const third = (await pendingCards("external_action")).find((c) => (c.meta as { toolInput?: { campaign_id?: string } }).toolInput?.campaign_id === "c3")!;
    expect(third.meta).toMatchObject({ spend: { withinBudget: false } });

    // An admin cuts the budget before the approved one runs: using that approval now sends it back to an admin.
    await setMetaBudget(500);
    const used = await gate(ads.threadId, META_BUDGET, budget(1));
    expect(used.permissionDecision).toBe("deny");
    expect(used.permissionDecisionReason).toMatch(/waits for an admin now/);
    expect(await outputOf(first!.id)).toMatchObject({ status: "gated", meta: { grant: { status: "pending" }, spend: { withinBudget: false } } });
    expect((await approvalOf(first!.id)).status).toBe("pending");
    expect((await api("alec").post(url(`/outputs/${first!.id}/decide`)).send({ decision: "approve" })).status).toBe(403);

    // An admin's yes runs whatever the budget says.
    await api("admin").post(url(`/outputs/${first!.id}/decide`)).send({ decision: "approve" }).expect(200);
    expect((await gate(ads.threadId, META_BUDGET, budget(1))).permissionDecision).toBe("allow");
    await clearCards();
  });

  // ---- A2 and C6: tools act for whoever is speaking ---------------------------------------

  /** A tool call in a person's own main chat, in a turn their message started (or one tethr started there). */
  const toolAs = async (person: typeof tethrMembers.$inferSelect | null, name: string, args: Record<string, unknown>) => {
    const threadId = await ownChatsService(db).mainThreadOfMember(companyId, (person ?? mark).id);
    const run = await turnIn(threadId, person ? { member: person } : { system: true });
    return callTool(threadId, run.id, name, args);
  };
  const ownerOf = async (tag: string) => (await teamService(db).get(companyId, tag))!.owner?.memberId ?? null;

  it("A2: who an agent answers to changes at once only when an admin asks; anyone else's ask is an admin's card", async () => {
    // Bea, a member, asks tethr to make @ads answer to her. It used to change at once.
    const asked = await toolAs(bea, "update_agent", { agent: adsTag, owner: "Bea Lind" });
    expect(asked.isError).toBe(false);
    expect(await ownerOf(adsTag)).toBe(alec.id);
    const [card] = await pendingCards("team_change");
    expect(card).toMatchObject({ meta: { tag: adsTag, patch: { ownerMemberId: bea.id } } });
    expect(card!.body).toContain("Answers to: Bea Lind (Growth / Marketing) (was Alec Rivera (COO / Operations))");
    // Bea can't approve it; an admin can, and then it applies.
    expect((await api("bea").post(url(`/outputs/${card!.id}/decide`)).send({ decision: "approve" })).status).toBe(403);
    await api("admin").post(url(`/outputs/${card!.id}/decide`)).send({ decision: "approve" }).expect(200);
    expect(await ownerOf(adsTag)).toBe(bea.id);

    // A turn tethr started on its own in a team of several: nobody is speaking, so it's a card too.
    await toolAs(null, "update_agent", { agent: adsTag, owner: "Alec Rivera" });
    expect(await ownerOf(adsTag)).toBe(bea.id);
    expect(await pendingCards("team_change")).toHaveLength(1);
    await clearCards();
    // An admin asking changes it at once, as before.
    await toolAs(mark, "update_agent", { agent: adsTag, owner: "Alec Rivera" });
    expect(await ownerOf(adsTag)).toBe(alec.id);
    expect(await pendingCards("team_change")).toHaveLength(0);

    // Someone who may not change @ads gets nothing done at once for them (pausing it, say).
    const paused = await toolAs(bea, "update_agent", { agent: adsTag, pause: true });
    expect(paused.isError).toBe(true);
    expect(paused.content[0]!.text).toContain("only Alec Rivera or an admin can pause, resume or change");
    expect((await teamService(db).get(companyId, adsTag))!.paused).toBe(false);

    // Under Automatic, a new agent that names its person is an admin's card unless an admin asked.
    await updateIntegrations(companyId, { team: { ...getIntegrations(companyId).team, newAgents: "auto" } });
    const spec = { name: "Partners", title: "Partner outreach", mission: "Finds partners.", instructions: "Look for partners and report weekly.", connectors: ["Gmail"], owner: "Bea Lind" };
    await toolAs(bea, "create_agent", spec);
    expect(await teamService(db).get(companyId, "@partners")).toBeNull();
    expect(await pendingCards("team_agent")).toHaveLength(1);
    await clearCards();
    await toolAs(mark, "create_agent", spec);
    expect((await teamService(db).get(companyId, "@partners"))!.owner?.memberId).toBe(bea.id);
    await updateIntegrations(companyId, { team: { ...getIntegrations(companyId).team, newAgents: "ask" } });
    await clearCards();
  });

  it("C6: a named owner of a connection is cleared or moved at once only when an admin asks", async () => {
    const team = teamService(db);
    await team.update(companyId, adsTag, { connectors: ["Gmail", "Meta Ads"] }, { userId: "u-mark" });
    await setMetaBudget(1000);
    await toolAs(mark, "update_agent", { agent: adsTag, owns: ["Meta Ads"] });
    expect(getIntegrations(companyId).connectors["Meta Ads"]?.owner).toBe(adsTag);
    // Bea asks tethr to clear it: the hold it gives stays until an admin approves.
    await toolAs(bea, "update_agent", { agent: adsTag, owns: [] });
    expect(getIntegrations(companyId).connectors["Meta Ads"]?.owner).toBe(adsTag);
    const [card] = await pendingCards("team_change");
    expect(card).toMatchObject({ meta: { tag: adsTag, owns: [] } });
    await api("admin").post(url(`/outputs/${card!.id}/decide`)).send({ decision: "approve" }).expect(200);
    expect(getIntegrations(companyId).connectors["Meta Ads"]?.owner ?? null).toBeNull();
    await clearCards();
  });

  // ---- A3: an agent's person works inside what an admin set ---------------------------------

  it("A3: an agent's person can narrow its settings but not widen them; only an admin lets it do more", async () => {
    const team = teamService(db);
    await team.update(companyId, adsTag, { connectors: ["Gmail"], settings: { Gmail: { mode: "ask", autonomy: { spend: { mode: "ask", monthlyCapUsd: null }, outside: "ask", deletes: "ask" } } } }, { userId: "u-mark" });
    const before = (await team.get(companyId, adsTag))!;
    const put = (body: Record<string, unknown>) => api("alec").put(url(`/team/${adsTag}/settings`)).send(body);
    for (const body of [
      { connectors: ["Gmail", "Meta Ads"] },
      { tools: { Gmail: "auto" } },
      { tools: { Gmail: { mode: "ask", autonomy: { outside: "auto" } } } },
      { budgetMonthlyUsd: before.budgetMonthlyCents / 100 + 10 },
      { maxRunsPerDay: before.maxRunsPerDay + 1 },
    ]) {
      const refused = await put(body);
      expect(refused.status, JSON.stringify(body)).toBe(403);
      expect(refused.body.error).toMatch(/^Only an admin can let @ads do more than an admin set/);
    }
    const after = (await team.get(companyId, adsTag))!;
    expect({ connectors: after.connectors, settings: after.settings, budget: after.budgetMonthlyCents, runs: after.maxRunsPerDay }).toEqual({
      connectors: before.connectors,
      settings: before.settings,
      budget: before.budgetMonthlyCents,
      runs: before.maxRunsPerDay,
    });
    // Narrowing is theirs: read only, a smaller budget.
    await put({ tools: { Gmail: "read" }, budgetMonthlyUsd: 5 }).expect(200);
    expect((await team.get(companyId, adsTag))!.settings.Gmail?.mode).toBe("read");
    // An admin may widen it (an agent's own mode may go past tethr's own, decision 69: that is an admin's choice).
    await api("admin").put(url(`/team/${adsTag}/settings`)).send({ tools: { Gmail: "auto" } }).expect(200);
    await updateIntegrations(companyId, { connectors: { Gmail: { mode: "ask" } } });
    expect(effectiveSettings(getIntegrations(companyId), (await team.get(companyId, adsTag))!, "Gmail").mode).toBe("auto");
  });

  // ---- A5 and the Slack spots of A8 ------------------------------------------------------

  /** A card made in a given turn (so Slack finds it in that turn's chat or thread). */
  const cardInTurn = (runId: string, threadId: string | null, over: { kind?: string; sensitivity?: "external" | "spend" | "org" | "pr" } = {}) =>
    gatingService(db).createOutput({
      companyId,
      agentId: tethrAgentId,
      agentTag: "@tethr",
      routeRunId: runId,
      kind: (over.kind ?? "external_action") as "external_action",
      title: `A ${over.kind ?? "external_action"} card`,
      body: "What it would do.",
      sensitivity: over.sensitivity ?? "external",
      meta: { threadId, toolName: "mcp__claude_ai_Gmail__create_draft", toolInput: {} },
    });
  const statusOf = async (id: string) => (await outputOf(id)).status;

  it("A5: a word in Slack decides only the card it names by its code, and a bare word never a team or money card", async () => {
    // Mark's DM is his own chat. Two cards wait there: a new agent, and an email. "approve" decides neither.
    const turn = await turnIn(companyId, { member: mark });
    const newAgent = await cardInTurn(turn.id, companyId, { kind: "team_agent", sensitivity: "org" });
    const email = await cardInTurn(turn.id, companyId);
    const dm = (text: string, ts: string) => routeInboundKickoff(db, { requestText: text, channel: "D1", threadTs: ts, isDM: true, userId: "UMARK0001" });
    expect(await dm("approve", "5.1")).toBeNull();
    expect([await statusOf(newAgent.id), await statusOf(email.id)]).toEqual(["gated", "gated"]);
    expect(posts.at(-1)!.text).toContain(`approve ${slackCardCode(email.id)}`);
    expect(posts.at(-1)!.text).toContain(`approve ${slackCardCode(newAgent.id)}`);
    // Naming the email's code decides the email, and only it.
    expect(await dm(`approve ${slackCardCode(email.id)}`, "5.2")).toBeNull();
    expect([await statusOf(newAgent.id), await statusOf(email.id)]).toEqual(["gated", "approved"]);
    await clearCards();

    // A classic engine thread, decided by an approver an admin listed: a bare word decides an ordinary
    // card made there, never one that spends; that one needs its code.
    await setRoster(companyId, { growth: { name: "Sam", slackId: "USAM00001" } });
    const [classic] = await db.insert(tethrRouteRuns).values({ companyId, requestText: "x", invocationSource: "slack", status: "done", hops: [], sourceKey: "slack:im:DSAM" }).returning();
    const money = await cardInTurn(classic!.id, null, { sensitivity: "spend" });
    const sam = (text: string) => routeInboundKickoff(db, { requestText: text, channel: "DSAM", isDM: true, userId: "USAM00001" });
    await sam("approve");
    expect(await statusOf(money.id)).toBe("gated");
    await sam(`reject ${slackCardCode(money.id)}`);
    expect(await statusOf(money.id)).toBe("rejected");
    const draft = await cardInTurn(classic!.id, null, { kind: "blog_draft", sensitivity: "pr" });
    await sam("reject");
    expect(await statusOf(draft.id)).toBe("rejected");
    await setRoster(companyId, { growth: { name: "", slackId: "" } });
    await clearCards();
  });

  it("A8 (Slack): a read-only sign-in can't act from Slack, and only a full member's email links an account", async () => {
    // Core gives Alec's sign-in read-only access: from Slack he reads, as in the app.
    const { companyMemberships } = await import("@paperclipai/db");
    await db.insert(companyMemberships).values({ companyId, principalType: "user", principalId: "u-alec", membershipRole: "viewer", status: "active" });
    const turn = await turnIn(await ownChatsService(db).mainThreadOfMember(companyId, alec.id), { member: alec });
    const card = await cardInTurn(turn.id, null);
    await db.update(tethrOutputs).set({ meta: { ...((await outputOf(card.id)).meta as object), connectionOwnerMemberId: alec.id } }).where(eq(tethrOutputs.id, card.id));
    const runsBefore = (await db.select({ id: tethrRouteRuns.id }).from(tethrRouteRuns)).length;
    expect(await routeInboundKickoff(db, { requestText: `approve ${slackCardCode(card.id)}`, channel: "D7", threadTs: "8.1", isDM: true, userId: "UALEC0001" })).toBeNull();
    expect(await routeInboundKickoff(db, { requestText: "What changed?", channel: "D7", threadTs: "8.2", isDM: true, userId: "UALEC0001" })).toBeNull();
    expect(await statusOf(card.id)).toBe("gated");
    expect((await db.select({ id: tethrRouteRuns.id }).from(tethrRouteRuns)).length).toBe(runsBefore);
    expect(posts.at(-1)!.text).toMatch(/^You can read tethr, but not use it/);
    await db.delete(companyMemberships).where(eq(companyMemberships.principalId, "u-alec"));
    await clearCards();

    // Slack's email counts only for a full member of tethr's own workspace.
    const home = { teamId: "T1" };
    const user = { id: "U9", team_id: "T1", profile: { email: "bea@example.test" } };
    expect(fullMemberEmail(user, home)).toBe("bea@example.test");
    for (const other of [{ is_restricted: true }, { is_ultra_restricted: true }, { is_bot: true }, { deleted: true }, { is_stranger: true }, { team_id: "T-OTHER" }]) {
      expect(fullMemberEmail({ ...user, ...other }, home), JSON.stringify(other)).toBeNull();
    }
    expect(fullMemberEmail(user, null)).toBeNull();
    expect(fullMemberEmail({ ...user, team_id: "T2", enterprise_user: { enterprise_id: "E1" } }, { teamId: "T1", enterpriseId: "E1" })).toBe("bea@example.test");
  });

  // ---- A6: an email nobody verified claims no seat ------------------------------------------

  it("A6: a sign-in links to a person by email only once core has verified that email", async () => {
    const { authUsers, companyMemberships } = await import("@paperclipai/db");
    const [cam] = await db.insert(tethrMembers).values({ companyId, name: "Cam Ortiz", email: "cam@example.test", position: "growth", title: "Growth", role: "member", status: "invited" }).returning();
    const now = new Date();
    await db.insert(authUsers).values({ id: "u-cam", name: "Cam", email: "cam@example.test", emailVerified: false, createdAt: now, updatedAt: now });
    await db.insert(companyMemberships).values({ companyId, principalType: "user", principalId: "u-cam", status: "active", membershipRole: "operator" });
    const camApp = await appFor(session("u-cam", "operator"));
    // Anyone can sign up with a teammate's address: until it's verified it claims nothing.
    expect((await request(camApp).get(url("/me")).expect(200)).body).toMatchObject({ onTeam: false, member: null, role: "viewer" });
    expect((await db.select().from(tethrMembers).where(eq(tethrMembers.id, cam!.id)))[0]!.userId).toBeNull();
    await db.update(authUsers).set({ emailVerified: true }).where(eq(authUsers.id, "u-cam"));
    expect((await request(camApp).get(url("/me")).expect(200)).body).toMatchObject({ onTeam: true, member: { id: cam!.id }, role: "member" });
  });

  // ---- A7: routes an agent's key could still call ---------------------------------------------

  it("A7: an agent's key changes nothing in the Drives and starts nothing (no tethr agent calls these)", async () => {
    const NO_SUCH = "00000000-0000-4000-8000-00000000abcd";
    for (const [p, body] of [
      ["/drive/file", { path: "/notes/x.md", content: "x" }],
      ["/drive/folder", { path: "/notes" }],
      [`/drive/node/${NO_SUCH}/archive`, {}],
      ["/fsdrive/folder", { parent: "", name: "x" }],
      [`/agents/${NO_SUCH}/run-now`, {}],
      ["/digest", {}],
      ["/agents/propose", {}],
      ["/mirror/backfill", {}],
      ["/route", { request: "hello" }],
    ] as const) {
      const refused = await api("agent").post(url(p)).send(body);
      expect(refused.status, p).toBe(403);
    }
    // A viewer neither.
    expect((await api("viewer").post(url("/drive/file")).send({ path: "/notes/x.md", content: "x" })).status).toBe(403);
  });

  // ---- SF.10: a re-save never rewrites the connection's budget ---------------------------------

  it("SF.10: saving an agent's sheet again with the cap it showed leaves the connection's budget alone", async () => {
    const team = teamService(db);
    const ownCap = { spend: { mode: "ask" as const, monthlyCapUsd: 300 }, outside: "ask" as const, deletes: "ask" as const };
    await team.update(companyId, adsTag, { connectors: ["Gmail", "Meta Ads"], settings: { "Meta Ads": { mode: "ask", autonomy: ownCap } } }, { userId: "u-mark" });
    await setMetaBudget(1000);
    const sheet = async (who: "admin" | "alec") => (await api(who).get(url(`/team/${adsTag}/settings`)).expect(200)).body as { tools: Array<{ connector: string; autonomy: unknown }> };
    const shown = (await sheet("admin")).tools.find((t) => t.connector === "Meta Ads")!.autonomy;
    const resave = (who: "admin" | "alec", extra: Record<string, unknown> = {}) =>
      api(who).put(url(`/team/${adsTag}/settings`)).send({ tools: { "Meta Ads": { mode: "ask", autonomy: shown } }, ...extra });
    // The admin changes only its icon and mode row, as the sheet sends them: nothing about money moves.
    await resave("admin", { icon: "rocket" }).expect(200);
    const capNow = () => getIntegrations(companyId).connectors["Meta Ads"]?.autonomy?.spend.monthlyCapUsd;
    expect(capNow()).toBe(1000);
    // Its person may save the same row too: an unchanged cap isn't a budget change.
    await resave("alec").expect(200);
    expect(capNow()).toBe(1000);
    // A cap actually typed is the connection's budget: an admin's.
    const typed = { tools: { "Meta Ads": { mode: "ask", autonomy: { ...(shown as object), spend: { mode: "ask", monthlyCapUsd: 800 } } } } };
    expect((await api("alec").put(url(`/team/${adsTag}/settings`)).send(typed)).status).toBe(403);
    expect(capNow()).toBe(1000);
    await api("admin").put(url(`/team/${adsTag}/settings`)).send(typed).expect(200);
    expect(capNow()).toBe(800);
  });

  // ---- A8: what the app is told -------------------------------------------------------------

  it("A8: emails, Slack IDs and the Slack claim go to admins only, and no response carries a sign-in id", async () => {
    await updateSetup(companyId, (st) => ({ ...st, slackClaim: { slackUserId: "UCLAIM001", name: "Someone", at: new Date().toISOString() } }));
    for (const who of ["bea", "viewer", "agent"] as const) {
      const body = (await api(who).get(url("/setup")).expect(200)).body;
      const text = JSON.stringify(body);
      for (const secret of ["alec@example.test", "UALEC0001", "UMARK0001", "UCLAIM001"]) expect(text, `${who}: ${secret}`).not.toContain(secret);
      expect(body.profile.members.find((m: { id: string }) => m.id === alec.id)).toMatchObject({ email: null, slackUserId: null, slackLinked: true });
    }
    expect(JSON.stringify((await api("bea").get(url("/people")).expect(200)).body)).not.toContain("alec@example.test");
    const forAdmin = (await api("admin").get(url("/setup")).expect(200)).body;
    expect(forAdmin.state.slackClaim).toMatchObject({ slackUserId: "UCLAIM001" });
    expect(forAdmin.profile.members.find((m: { id: string }) => m.id === alec.id)).toMatchObject({ email: "alec@example.test", slackUserId: "UALEC0001" });
    await updateSetup(companyId, (st) => ({ ...st, slackClaim: null }));

    // A card Mark approved, in his chat: its run, its card and its approval name him, never "u-mark".
    const turn = await turnIn(companyId, { member: mark });
    const card = await cardInTurn(turn.id, companyId);
    await api("admin").post(url(`/outputs/${card.id}/decide`)).send({ decision: "approve" }).expect(200);
    const runs = JSON.stringify((await api("admin").get(url(`/chats/${companyId}/runs`)).expect(200)).body);
    const one = (await api("admin").get(url(`/outputs/${card.id}`)).expect(200)).body;
    const runOne = JSON.stringify((await api("admin").get(url(`/route-runs/${turn.id}`)).expect(200)).body);
    for (const text of [runs, JSON.stringify(one), runOne]) expect(text).not.toContain("u-mark");
    expect(one.output.meta.decidedBy).toMatchObject({ name: "Mark Karam" });
    // The activity log: people only, and by name.
    await api("agent").get(url("/audit")).expect(403);
    const audit = (await api("admin").get(url("/audit")).expect(200)).body as Array<{ actorType: string; actorId: string }>;
    expect(JSON.stringify(audit)).not.toContain("u-mark");
    expect(audit.some((e) => e.actorType === "user" && e.actorId === "Mark Karam")).toBe(true);
    await clearCards();
  });

  // ---- Q2: a held task is never lost ----------------------------------------------------------

  it("Q2: two tasks held at the same moment are both kept, and a release clears only what it dealt with", async () => {
    const team = teamService(db);
    const { agents } = await import("@paperclipai/db");
    const books = (await team.list(companyId)).find((a) => a.agentId === booksAgentId)!;
    const heldOf = async () => ((await db.select({ c: agents.adapterConfig }).from(agents).where(eq(agents.id, booksAgentId)))[0]!.c as { heldIssues?: string[] }).heldIssues ?? [];
    const [a, b] = [crypto.randomUUID(), crypto.randomUUID()];
    // Both from the same snapshot of the agent, as two task runs would have it.
    await Promise.all([team.holdTask(books, a), team.holdTask(books, b)]);
    expect((await heldOf()).sort()).toEqual([a, b].sort());
    // Neither task is waiting any more (they're gone): a release takes both off, and nothing else.
    await team.holdTask(books, a);
    expect(await team.releaseHeld(companyId, books.tag)).toBe(0);
    expect(await heldOf()).toEqual([]);
  });

  // ---- Q8: the feed never guesses who someone is ----------------------------------------------

  it("Q8: a sign-in tied to nobody is never named as the only admin; a caller's own name is used as it is", async () => {
    expect(await personName(db, companyId, "u-nobody")).toBe(UNNAMED_PERSON);
    expect(await personName(db, companyId, "u-mark")).toBe("Mark Karam");
    expect(await personName(db, companyId, "local-board")).toBe("Mark Karam");
    expect(await personName(db, companyId, "Sam (Slack)")).toBe("Sam");
    // Someone who runs the instance and has no row on the team saves Integrations: the feed names them as they signed in.
    const { tethrChanges } = await import("@paperclipai/db");
    const root = await appFor(session("u-root", "owner", { isInstanceAdmin: true, userName: "Robin Root" }));
    await request(root).put(url("/integrations")).send({ connectors: { Gmail: { mode: "read" } } }).expect(200);
    const [latest] = await db.select().from(tethrChanges).where(eq(tethrChanges.companyId, companyId)).orderBy(desc(tethrChanges.at)).limit(1);
    expect(latest).toMatchObject({ actor: "Robin Root" });
    await updateIntegrations(companyId, { connectors: { Gmail: { mode: "auto" } } });
  });
});
