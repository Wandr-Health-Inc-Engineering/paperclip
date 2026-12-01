import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { AdapterExecutionContext, AdapterExecutionResult } from "@paperclipai/adapter-utils";
import { classifyStep } from "@paperclipai/shared/tethr-activity";
import { createDb, issues, tethrMembers, tethrNotifications, tethrRouteRuns } from "@paperclipai/db";
import { applyStreamLine, connectorsAtStartup, newTurnState } from "../tethr/assistant/events.ts";
import { resolveHookToken, type HookTokenContext } from "../tethr/assistant/gate.ts";
import { bringsPrivateData, handlePreToolUse } from "../tethr/assistant/hook-handler.ts";
import { addLogin, MAC_LOGIN_ID } from "../tethr/assistant/logins.ts";
import { classify } from "../tethr/assistant/policy.ts";
import { openQuestions } from "../tethr/assistant/questions.ts";
import { assistantRunner, resetAssistantRunnerForTests, setAssistantRunnerForTests } from "../tethr/assistant/runner.ts";
import { runTethrTool } from "../tethr/assistant/tethr-tools.ts";
import { isTainted } from "../tethr/chats.ts";
import { isLoginConnectorServer, labelOfServer, labelOfStartupServer, loginServersOfLabel, providerOfServer, serversOfLabel } from "../tethr/connections/labels.ts";
import { loadStates, noteTurnStartup, turnLoginLabels } from "../tethr/connections/loaded.ts";
import { labelsOnLogin, loadedOnLogin, noteLoadedOnLogin, noteSeenOnLogin, recordTaskAsk, setLoan, taskAskOf } from "../tethr/connections/loans.ts";
import { outsideSummary } from "../tethr/facts/actions.ts";
import { denyRulesFor, getIntegrations, recordDiscoveredTools, updateIntegrations } from "../tethr/integrations.ts";
import { agentDenyRules, agentToolRefusal, validateTeamSpec } from "../tethr/team-spec.ts";
import { notLoadedCardText, withAccess } from "../tethr/team-needs.ts";
import { executeTeamTask, runTaskInAgentChat } from "../tethr/team-run.ts";
import { teamConnectorLabels, teamService, type TeamAgent } from "../tethr/team.ts";
import { taskService } from "../tethr/tasks.ts";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { settleBackgroundRuns } from "./helpers/settle-background.js";

// Phase 36: connections tell the truth. The Claude Code `posthog` server is the
// PostHog connection; each turn's startup line says which of the login's
// connections loaded; need_connection says the real cause (it didn't load on
// that login, it isn't lent, or it isn't one of the agent's tools) and keeps one
// card per connection and login for the whole team, closed by itself once a
// later turn finds it loaded; and a lead's sub-task is asked by whoever asked
// the lead.

const policyCtx = { workspaceDir: "/tmp/ws", readableRoots: ["/tmp/ws"], internalAddresses: [] };

/** A startup line the way the Claude CLI writes it (stream-json), trimmed to what tethr reads. */
const initLine = (servers: Array<{ name: string; status: string }>) =>
  JSON.stringify({ type: "system", subtype: "init", cwd: "/tmp/ws", session_id: "s1", tools: ["Read", "mcp__posthog__exec"], mcp_servers: servers, model: "claude-sonnet-5", permissionMode: "dontAsk", apiKeySource: "none" });

describe("the Claude Code posthog server is the PostHog connection", () => {
  it("maps the server to PostHog in every direction, and trusts no other Claude Code server", () => {
    expect(labelOfServer("posthog", "exec")).toBe("PostHog");
    expect(providerOfServer("posthog")).toBe("login");
    expect([isLoginConnectorServer("posthog"), isLoginConnectorServer("claude_ai_Gmail"), isLoginConnectorServer("github"), isLoginConnectorServer("tethr")]).toEqual([true, true, false, false]);
    expect(serversOfLabel("PostHog")).toEqual(["claude_ai_PostHog", "posthog"]);
    expect(loginServersOfLabel("PostHog")).toEqual(["claude_ai_PostHog", "posthog"]);
    // Every other label keeps its one claude.ai server.
    expect(serversOfLabel("Gmail")).toEqual(["claude_ai_Gmail"]);
    expect(loginServersOfLabel("Tethr tools")).toEqual([]);
    // The startup line names claude.ai connectors with a space; tethr's own and company servers aren't the login's.
    expect(["claude.ai Gmail", "claude.ai Google Calendar", "posthog", "tethr", "company_stripe", "github"].map(labelOfStartupServer)).toEqual(["Gmail", "Google Calendar", "PostHog", null, null, null]);
  });

  it("drops the blanket deny: Off denies both PostHog servers, an agent without it is denied both", () => {
    const cfg = getIntegrations("no-such-company");
    expect(denyRulesFor(cfg)).not.toContain("mcp__posthog");
    expect(denyRulesFor({ ...cfg, connectors: { ...cfg.connectors, PostHog: { mode: "off" } } })).toEqual(expect.arrayContaining(["mcp__claude_ai_PostHog", "mcp__posthog"]));
    expect(agentDenyRules(["Gmail"], ["Gmail", "PostHog"])).toEqual(expect.arrayContaining(["mcp__claude_ai_PostHog", "mcp__posthog"]));
    expect(agentDenyRules(["PostHog"], ["Gmail", "PostHog"])).not.toContain("mcp__posthog");
    expect(agentToolRefusal({ tag: "@mail", connectors: ["Gmail"] }, "mcp__posthog__exec", "PostHog")).toMatch(/@mail isn't set up to use PostHog/);
  });

  it("gives the posthog server's tools PostHog's class, taint and names everywhere", () => {
    for (const command of ["query trends --event pageview", "insight create --name x", "delete feature-flag 12", "execute-sql select 1"]) {
      const code = classify("mcp__posthog__exec", { command }, policyCtx);
      const ai = classify("mcp__claude_ai_PostHog__exec", { command }, policyCtx);
      expect(code.connector, command).toBe("PostHog");
      expect(code.cls, command).toBe(ai.cls);
    }
    expect(classify("mcp__posthog__exec", { command: "query trends" }, policyCtx).cls).toBe("read");
    expect(classify("mcp__posthog__exec", { command: "delete feature-flag 12" }, policyCtx).cls).toBe("destructive");
    // render-ui only shows a result it already has.
    expect(classify("mcp__posthog__render-ui", {}, policyCtx)).toMatchObject({ connector: "PostHog", cls: "read" });
    // A call to it brings private data into the chat (outside pages ask from then on).
    expect(bringsPrivateData("mcp__posthog__exec", classify("mcp__posthog__exec", { command: "query x" }, policyCtx))).toBe(true);
    // The change feed and the live map name it PostHog.
    expect(outsideSummary("PostHog", "mcp__posthog__exec", "write")).toBe("PostHog: exec");
    expect(classifyStep({ tool: "mcp__posthog__exec" })).toMatchObject({ station: "connection:PostHog", phrase: "used PostHog: exec" });
  });

  it("is seen per login and discovered like any login connector; an unknown server isn't", async () => {
    const company = "connection-truth-pure";
    await noteSeenOnLogin(company, MAC_LOGIN_ID, ["mcp__posthog__exec", "mcp__github__list_issues", "mcp__tethr__goals_list"]);
    expect(labelsOnLogin(company, MAC_LOGIN_ID)).toEqual(["PostHog"]);
    await recordDiscoveredTools(company, ["mcp__posthog__exec", "mcp__posthog__render-ui", "mcp__github__list_issues"]);
    expect(getIntegrations(company).discovered?.connectors).toEqual({ PostHog: ["exec", "render-ui"] });
  });
});

describe("the startup line says what loaded", () => {
  it("reads a real-shaped init event: names and states only, one state per connection", () => {
    const turn = newTurnState();
    const line = initLine([
      { name: "claude.ai Gmail", status: "connected" },
      { name: "claude.ai Google Calendar", status: "connected" },
      { name: "claude.ai Slack", status: "needs-auth" },
      { name: "claude.ai Clay", status: "failed" },
      { name: "claude.ai Figma", status: "pending" },
      // PostHog's claude.ai connector failed, but the Claude Code server connected: it loaded.
      { name: "claude.ai PostHog", status: "failed" },
      { name: "posthog", status: "connected" },
      { name: "tethr", status: "connected" },
      { name: "company_stripe", status: "connected" },
      { name: "github", status: "connected" },
    ]);
    applyStreamLine(turn, line, { policy: policyCtx, mirrorRoot: null });
    expect(turn.model).toBe("claude-sonnet-5");
    expect(Object.fromEntries(turn.startup!)).toEqual({ Gmail: "connected", "Google Calendar": "connected", Slack: "needs_auth", Clay: "failed", Figma: "pending", PostHog: "connected" });
    // A label the turn could use that isn't listed at all is missing; one still connecting says nothing.
    expect(loadStates(turn.startup!, ["Gmail", "Figma", "Google Drive", "PostHog"])).toEqual({
      Gmail: "connected",
      "Google Calendar": "connected",
      Slack: "needs_auth",
      Clay: "failed",
      PostHog: "connected",
      "Google Drive": "missing",
    });
    // An init with no list (an older CLI) says nothing at all.
    expect(connectorsAtStartup(undefined)).toBeNull();
    const old = newTurnState();
    applyStreamLine(old, JSON.stringify({ type: "system", subtype: "init", session_id: "s1" }), { policy: policyCtx, mirrorRoot: null });
    expect(old.startup).toBeNull();
  });

  it("counts as could-use only the login's connections that aren't Off, an agent's own tools, nothing in a sealed room", () => {
    const cfg = getIntegrations("no-such-company");
    const all = turnLoginLabels(cfg, null);
    expect(all).toEqual(expect.arrayContaining(["Gmail", "PostHog", "Slack"]));
    expect(all).not.toEqual(expect.arrayContaining(["Canva"])); // Off by default
    expect(all.includes("Tethr tools") || all.includes("Google Ads")).toBe(false);
    expect(turnLoginLabels(cfg, { connectors: ["PostHog", "Tethr tools"] })).toEqual(["PostHog"]);
    expect(turnLoginLabels(cfg, null, { sealed: true })).toEqual([]);
  });

  it("keeps each login's states, writes only what changed (or a ten-minute-old time), and says what changed", async () => {
    const company = "connection-truth-loaded";
    const t0 = new Date("2026-12-01T10:00:00Z");
    expect(await noteLoadedOnLogin(company, MAC_LOGIN_ID, { PostHog: "missing", Gmail: "connected" }, t0)).toEqual(["Gmail", "PostHog"]);
    expect(await noteLoadedOnLogin(company, MAC_LOGIN_ID, { PostHog: "missing" }, new Date(t0.getTime() + 60_000))).toEqual([]);
    expect(loadedOnLogin(company, MAC_LOGIN_ID).PostHog).toEqual({ state: "missing", at: t0.toISOString() });
    expect(await noteLoadedOnLogin(company, MAC_LOGIN_ID, { PostHog: "connected" }, new Date(t0.getTime() + 120_000))).toEqual(["PostHog"]);
    expect(loadedOnLogin(company, MAC_LOGIN_ID).PostHog!.state).toBe("connected");
    // Another login is its own record.
    expect(loadedOnLogin(company, "other")).toEqual({});
  });

  it("words the card by what happened on the login", () => {
    const text = (state: "missing" | "needs_auth" | "failed", waiting: string[] = []) => notLoadedCardText("connection-truth-words", { key: "PostHog", loginId: MAC_LOGIN_ID, state, waiting, why: null });
    expect(text("missing")).toEqual({ question: "PostHog didn't load for tethr's Claude login", detail: "It isn't connected there. Connect it on claude.ai (Settings → Connectors) or in Claude Code, then tap I've connected it." });
    expect(text("needs_auth").detail).toBe("It's there but needs signing in again. Sign in to it again on claude.ai (Settings → Connectors) or with /mcp in Claude Code, then tap I've connected it.");
    expect(text("failed").detail).toMatch(/^It's there but didn't start\. Check it on claude\.ai/);
    expect(text("missing", ["@a", "@b"]).detail).toContain("Waiting on it: @a, @b. They won't run, or spend anything, until it's connected or you say to carry on without it.");
  });
});

const support = await getEmbeddedPostgresTestSupport();
const describePg = support.supported ? describe : describe.skip;
const decisionOf = (reply: { stdout?: string }) => JSON.parse(reply.stdout ?? "{}").hookSpecificOutput as { permissionDecision: string; permissionDecisionReason: string };

describePg("connections tell the truth, with a team of people", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let dir!: string;
  let companyId!: string;
  let mark!: typeof tethrMembers.$inferSelect;
  let alec!: typeof tethrMembers.$inferSelect;
  let alecLogin!: string;
  let apps!: Record<"local" | "mark" | "alec", express.Express>;

  const GMAIL_READ = "mcp__claude_ai_Gmail__search_threads";
  const POSTHOG_READ = { tool_name: "mcp__posthog__exec", tool_input: { command: "query trends --event pageview" } };
  /** What the fake Claude's startup line lists (null: no init event). */
  let startupServers: Array<{ name: string; status: string }> | null = null;
  /** Something the fake Claude does inside a turn (a tool call through tethr's endpoint), before it answers. */
  let during: ((hook: HookTokenContext, token: string) => Promise<void>) | null = null;
  /** What the gate said about a Gmail read inside each turn. */
  const gmailSeen = new Map<string, { permissionDecision: string; permissionDecisionReason: string }>();

  const execute = async (ctx: AdapterExecutionContext): Promise<AdapterExecutionResult> => {
    const token = (ctx.config as { env: Record<string, string> }).env.TETHR_HOOK_TOKEN!;
    const hook = resolveHookToken(token);
    if (startupServers) await ctx.onLog("stdout", initLine(startupServers) + "\n");
    if (hook?.runId) {
      if (during) await during(hook, token);
      gmailSeen.set(hook.runId, decisionOf(await handlePreToolUse(db, hook, { tool_name: GMAIL_READ, tool_input: { query: "invoices" } })));
    }
    await ctx.onLog("stdout", JSON.stringify({ type: "result", result: "Report:\nDone.\n\nSlack summary: Done.", is_error: false, session_id: "s1" }) + "\n");
    return { exitCode: 0, signal: null, timedOut: false, sessionId: "s1", summary: "Done." };
  };

  async function settle(runId: string) {
    for (let i = 0; i < 300; i++) {
      const [row] = await db.select().from(tethrRouteRuns).where(eq(tethrRouteRuns.id, runId));
      if (row && ["done", "failed", "stopped"].includes(row.status)) return row;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("turn never finished");
  }
  async function until(check: () => boolean | Promise<boolean>, what: string) {
    for (let i = 0; i < 300; i++) {
      if (await check()) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`never happened: ${what}`);
  }
  const session = (userId: string, role: string) => ({ type: "board", source: "session", userId, userName: userId, userEmail: null, companyIds: [companyId], memberships: [{ companyId, membershipRole: role, status: "active" }], isInstanceAdmin: false });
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
  const url = (p: string) => `/api/tethr/${companyId}${p}`;
  /** A turn in a chat: a person's own message, or (no person) one tethr started. */
  const turnIn = async (threadId: string, person: typeof tethrMembers.$inferSelect | null) => {
    const [run] = await db
      .insert(tethrRouteRuns)
      .values({ companyId, requestText: "x", invocationSource: "chat", threadId, status: "running", hops: [], sourceKey: person ? null : "chat-system", requestedByMemberId: person?.id ?? null })
      .returning();
    return run!.id;
  };
  const make = async (name: string, opts: { connectors: string[]; owner: typeof tethrMembers.$inferSelect; approvedBy?: string; lead?: TeamAgent; asLead?: boolean }) => {
    const team = teamService(db);
    const spec = validateTeamSpec(
      { name, title: `${name} agent`, mission: `Looks after ${name}.`, instructions: `Do the ${name} work carefully and report.`, connectors: opts.connectors, max_runs_per_day: 12, ...(opts.asLead ? { lead: true } : {}) },
      { takenTags: await team.takenTags(companyId), connectors: teamConnectorLabels(companyId), lead: opts.lead ? { tag: opts.lead.tag, connectors: opts.lead.connectors } : null },
    );
    return team.create(
      companyId,
      { ...spec, ...(opts.lead ? {} : { ownerMemberId: opts.owner.id }) },
      opts.approvedBy ? { userId: opts.approvedBy, via: "approval" } : { via: "auto" },
      opts.lead ? { lead: opts.lead } : undefined,
    );
  };
  const needIn = (agent: { threadId: string } | null, runId: string, args: Record<string, unknown> = {}) =>
    runTethrTool("need_connection", { connector: "PostHog", why: "It reads the signup funnel.", ...args }, { workspaceDir: path.join(dir, "workspace"), db, companyId, threadId: agent?.threadId ?? companyId, runId, brain: "login:mac", job: agent ? "agents" : "chat" });
  const postHogCards = () => openQuestions(companyId).filter((q) => q.connection?.key === "PostHog");
  const bells = async (title: string) => (await db.select().from(tethrNotifications).where(and(eq(tethrNotifications.companyId, companyId), eq(tethrNotifications.title, title)))).length;
  const runTask = async (agent: TeamAgent) => {
    const [issue] = await db.insert(issues).values({ companyId, title: "Read the funnel", status: "todo", assigneeAgentId: agent.agentId, originKind: "manual" }).returning();
    const ctx = { agent: { id: agent.agentId, companyId }, runId: null, context: {}, onLog: async () => {} } as unknown as AdapterExecutionContext;
    await executeTeamTask(db, { ctx, issueId: issue!.id, issue: issue!, tasks: taskService(db), agentTag: agent.tag });
    const [after] = await db.select().from(issues).where(eq(issues.id, issue!.id));
    return after!;
  };

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tethr-connection-truth-"));
    for (const [env, name] of [
      ["TETHR_CHATS_FILE", "chats.json"],
      ["TETHR_INTEGRATIONS_FILE", "integrations.json"],
      ["TETHR_SETUP_FILE", "setup.json"],
      ["TETHR_LOGINS_FILE", "logins.json"],
      ["TETHR_CONNECTION_OWNERS_FILE", "owners.json"],
      ["TETHR_CONNECTOR_CHANGES_FILE", "changes.json"],
      ["TETHR_MEMORY_FILE", "memory.json"],
      ["TETHR_QUESTIONS_FILE", "questions.json"],
      ["TETHR_CHECKLISTS_FILE", "checklists.json"],
      ["TETHR_PAUSED_FILE", "paused.json"],
      ["TETHR_OVERSEERS_FILE", "overseers.json"],
    ] as const) {
      process.env[env] = path.join(dir, name);
    }
    process.env.TETHR_LOGINS_DIR = path.join(dir, "logins");
    process.env.TETHR_MEMORY_DIR = path.join(dir, "memory");
    process.env.TETHR_ASSISTANT_HOME = path.join(dir, "home");
    process.env.TETHR_WORKSPACE_DIR = path.join(dir, "workspace");
    delete process.env.SLACK_BOT_TOKEN;
    delete process.env.STRIPE_AGENT_KEY;
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-tethr-connection-truth-");
    db = createDb(tempDb.connectionString);
    const { seedTethrCore } = await import("../tethr/seed/tethr-core.ts");
    companyId = (await seedTethrCore(db)).companyId;
    [mark] = await db.insert(tethrMembers).values({ companyId, name: "Mark Karam", email: "mark@example.test", position: "founder", title: "Founder / CEO", role: "admin", userId: "u-mark" }).returning();
    [alec] = await db.insert(tethrMembers).values({ companyId, name: "Alec Rivera", email: "alec@example.test", position: "coo", title: "COO / Operations", role: "member", userId: "u-alec" }).returning();
    alecLogin = (await addLogin(companyId, { label: "Alec", memberId: alec.id })).login.id;
    resetAssistantRunnerForTests();
    setAssistantRunnerForTests(assistantRunner(db, { execute }));
    apps = {
      local: await appFor({ type: "board", source: "local_implicit", userId: "local-board", isInstanceAdmin: true }),
      mark: await appFor(session("u-mark", "owner")),
      alec: await appFor(session("u-alec", "operator")),
    };
    // Reads run without asking, so what the gate says is about whose it is and what loaded.
    await updateIntegrations(companyId, { connectors: { Gmail: { mode: "read" }, PostHog: { mode: "read" } } });
  }, 120_000);

  afterAll(async () => {
    await settleBackgroundRuns(db);
    resetAssistantRunnerForTests();
    await tempDb?.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
    for (const k of ["TETHR_MEMORY_DIR", "TETHR_LOGINS_FILE", "TETHR_CONNECTION_OWNERS_FILE", "TETHR_CONNECTOR_CHANGES_FILE", "TETHR_LOGINS_DIR", "TETHR_QUESTIONS_FILE", "TETHR_CHECKLISTS_FILE", "TETHR_PAUSED_FILE", "TETHR_OVERSEERS_FILE"]) delete process.env[k];
  });

  beforeEach(() => {
    startupServers = null;
    during = null;
    resetAssistantRunnerForTests();
    setAssistantRunnerForTests(assistantRunner(db, { execute }));
  });

  it("puts the posthog server through the same gate as any person's connector", async () => {
    const funnel = await make("Funnel", { connectors: ["PostHog"], owner: mark, approvedBy: "u-mark" });
    const mail = await make("Mailroom", { connectors: ["Gmail"], owner: mark, approvedBy: "u-mark" });
    const gate = async (threadId: string, runId: string, job: "chat" | "agents") => decisionOf(await handlePreToolUse(db, { companyId, threadId, runId, brain: "login:mac", job }, POSTHOG_READ));
    // Mark's own chat, on his login: allowed, and the chat now holds private data.
    expect((await gate(companyId, await turnIn(companyId, mark), "chat")).permissionDecision).toBe("allow");
    expect(isTainted(companyId, companyId)).toBe(true);
    // The agent he lent it to (approving it lent his PostHog): allowed.
    expect((await gate(funnel.threadId, await turnIn(funnel.threadId, null), "agents")).permissionDecision).toBe("allow");
    // An agent without PostHog among its tools: refused, as for the claude.ai connector.
    expect((await gate(mail.threadId, await turnIn(mail.threadId, null), "agents")).permissionDecisionReason).toMatch(/isn't set up to use PostHog/);
    // Alec's turn on this computer's login (Mark's): the PostHog there is Mark's.
    const alecs = await (await import("../tethr/own-chats.ts")).ownChatsService(db).mainThreadOfMember(companyId, alec.id);
    expect((await gate(alecs, await turnIn(alecs, alec), "chat")).permissionDecisionReason).toBe("Tethr approval gate: blocked. PostHog here is Mark Karam's; only Mark Karam's own chats can use it.");
  });

  it("keeps one card for the whole team when PostHog didn't load on the login, rung once", async () => {
    const team = teamService(db);
    const agents = [await make("Errors", { connectors: ["PostHog"], owner: mark, approvedBy: "u-mark" }), await make("Signups", { connectors: ["PostHog"], owner: mark, approvedBy: "u-mark" }), await make("Retention", { connectors: ["PostHog"], owner: mark, approvedBy: "u-mark" })];
    const said: string[] = [];
    for (const agent of agents) {
      const runId = await turnIn(agent.threadId, null);
      // The turn's own startup line: PostHog wasn't there at all.
      noteTurnStartup(runId, MAC_LOGIN_ID, { PostHog: "missing", Gmail: "connected" });
      const res = await needIn(agent, runId);
      expect(res.isError).toBeFalsy();
      said.push(res.text);
    }
    expect(said[0]).toMatch(/^Recorded: PostHog didn't load for tethr's Claude login\. It isn't connected there\. That's the same for every agent on that login, so the person has one card for it, and it closes by itself/);
    expect(said[1]).toContain("(you were added to the one already open)");

    const cards = postHogCards();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      agentTag: agents[0]!.tag,
      question: "PostHog didn't load for tethr's Claude login",
      connection: { key: "PostHog", login: { id: MAC_LOGIN_ID, state: "missing" }, waiting: agents.map((a) => a.tag) },
    });
    expect(cards[0]!.detail).toBe(
      [
        "It isn't connected there. Connect it on claude.ai (Settings → Connectors) or in Claude Code, then tap I've connected it.",
        `Waiting on it: ${agents.map((a) => a.tag).join(", ")}. They won't run, or spend anything, until it's connected or you say to carry on without it.`,
        "Why it's needed: It reads the signup funnel.",
      ].join("\n"),
    );
    // The bell rang once, for the first; the others joined quietly.
    expect(await bells("PostHog didn't load for tethr's Claude login")).toBe(1);
    // Not about access: no "give it access" here.
    expect((await withAccess(db, companyId, cards))[0]!.access).toBe(false);
    // Each agent waits on it (its need says why), and tethr's own chat finds the card already there.
    for (const agent of agents) expect((await team.get(companyId, agent.tag))!.needs).toEqual([{ key: "PostHog", why: "It reads the signup funnel.", confirmFirst: false, cause: expect.objectContaining({ kind: "not_loaded", loginId: MAC_LOGIN_ID, state: "missing" }) }]);
    const tethrRun = await turnIn(companyId, mark);
    noteTurnStartup(tethrRun, MAC_LOGIN_ID, { PostHog: "missing" });
    expect((await needIn(null, tethrRun)).text).toMatch(/already has a card for it/);
    expect(postHogCards()).toHaveLength(1);
    // A task handed to one of them waits without a turn, and without a second card or ring.
    const held = await runTask((await team.get(companyId, agents[1]!.tag))!);
    expect(held.status).toBe("blocked");
    expect(postHogCards()).toHaveLength(1);
    expect(await bells("PostHog didn't load for tethr's Claude login")).toBe(1);
    // Needs you shows the one card.
    const list = (await request(apps.mark).get(url("/needs-you")).expect(200)).body as { connections: Array<{ question: string }> };
    expect(list.connections.filter((c) => c.question.startsWith("PostHog"))).toHaveLength(1);

    // A later turn on that login finds PostHog loaded (the Claude Code server): the card closes by
    // itself, every agent's need goes back to a plain one, and the held task starts.
    startupServers = [
      { name: "claude.ai Gmail", status: "connected" },
      { name: "posthog", status: "connected" },
      { name: "tethr", status: "connected" },
    ];
    const ids = await assistantRunner(db, { execute }).send({ companyId, threadId: companyId, text: "How did signups do?", fromMemberId: mark.id });
    await settle(ids.routeRunId);
    await until(() => postHogCards().length === 0, "the card closed");
    const [closed] = (await import("../tethr/assistant/questions.ts")).questionStore.get(companyId).questions!.filter((q) => q.id === cards[0]!.id);
    expect(closed!.answer).toMatchObject({ choice: "connected", by: "tethr" });
    expect(loadedOnLogin(companyId, MAC_LOGIN_ID).PostHog!.state).toBe("connected");
    // The turn's own line also said Slack wasn't there at all (it could use it): recorded as missing.
    expect(loadedOnLogin(companyId, MAC_LOGIN_ID).Slack!.state).toBe("missing");
    // tethr's Connections section says so, so it names the real cause instead of guessing.
    const { connectionsContextText } = await import("../tethr/connections.ts");
    const section = connectionsContextText(companyId);
    expect(section).toMatch(/- Slack: [^\n]*At the last turn on tethr's Claude login it didn't load \(it isn't connected there\), so calls to it fail: say so and call need_connection\./);
    expect(section).not.toMatch(/- PostHog: [^\n]*didn't load/);
    for (const agent of agents) expect((await team.get(companyId, agent.tag))!.needs).toEqual([{ key: "PostHog", why: "It reads the signup funnel.", confirmFirst: false }]);
    await until(async () => (await db.select().from(issues).where(eq(issues.id, held.id)))[0]!.status !== "blocked", "the held task started");
    await settleBackgroundRuns(db);
  }, 90_000);

  it("goes by the turn's own startup line over an older record that said it loaded", async () => {
    const team = teamService(db);
    // The login's record says PostHog loaded (an earlier turn); this turn's line says it's gone.
    await noteLoadedOnLogin(companyId, MAC_LOGIN_ID, { PostHog: "connected" });
    const watch = await make("Watch", { connectors: ["PostHog"], owner: mark, approvedBy: "u-mark" });
    const runId = await turnIn(watch.threadId, null);
    noteTurnStartup(runId, MAC_LOGIN_ID, { PostHog: "needs_auth" });
    await needIn(watch, runId);
    expect(loadedOnLogin(companyId, MAC_LOGIN_ID).PostHog!.state).toBe("needs_auth");
    expect(await team.unmetNeeds(companyId, (await team.get(companyId, watch.tag))!)).toEqual([expect.objectContaining({ key: "PostHog", cause: expect.objectContaining({ kind: "not_loaded", state: "needs_auth" }) })]);
    const [card] = postHogCards();
    expect(card).toMatchObject({ connection: { login: { id: MAC_LOGIN_ID, state: "needs_auth" }, waiting: [watch.tag] } });
    expect(card!.detail).toMatch(/^It's there but needs signing in again\. Sign in to it again on claude\.ai/);
    // Settled by a person, so the next tests start clean.
    await request(apps.mark).post(url(`/questions/${card!.id}/answer`)).send({ choice: "connected" }).expect(200);
  });

  it("says whose it is and who can lend it when it loaded but isn't lent, or the work came from someone else", async () => {
    // @reports answers to Alec; PostHog on this computer's login is Mark's, and nobody lent it.
    const reports = await make("Reports", { connectors: ["PostHog"], owner: alec });
    const runId = await turnIn(reports.threadId, null);
    noteTurnStartup(runId, MAC_LOGIN_ID, { PostHog: "connected" });
    const res = await needIn(reports, runId);
    expect(res.text).toContain(`Recorded: PostHog here is Mark Karam's, and Mark Karam hasn't lent it to ${reports.tag}. Mark Karam can lend it on [Integrations](/tethr-settings).`);
    const [card] = openQuestions(companyId, { agentTag: reports.tag });
    expect(card).toMatchObject({ question: `${reports.tag} needs PostHog`, connection: { key: "PostHog", blocked: "not_lent" } });
    expect(card!.detail).toBe(
      [
        "It reads the signup funnel.",
        `PostHog here is Mark Karam's, and Mark Karam hasn't lent it to ${reports.tag}. Mark Karam can lend it on the Integrations page.`,
        "Reports won't run, or spend anything, until this is connected or you say to carry on without it.",
      ].join("\n"),
    );
    expect((await withAccess(db, companyId, [card!]))[0]!.access).toBe(false);

    // @digest is lent to it for Mark, but this turn is Alec's message: the work came from someone else.
    const digest = await make("Digest", { connectors: ["PostHog"], owner: mark, approvedBy: "u-mark" });
    const alecsAsk = await turnIn(digest.threadId, alec);
    noteTurnStartup(alecsAsk, MAC_LOGIN_ID, { PostHog: "connected" });
    const other = await needIn(digest, alecsAsk);
    expect(other.text).toContain(`PostHog here is Mark Karam's, lent to ${digest.tag} for work Mark Karam or the person it answers to asks for, and this work came from someone else.`);
    expect(openQuestions(companyId, { agentTag: digest.tag })[0]).toMatchObject({ connection: { key: "PostHog", blocked: "asked_by_other" } });
  });

  it("asks for access when it loaded and works, but isn't one of the agent's tools", async () => {
    const mail = await make("Inbox", { connectors: ["Gmail"], owner: mark, approvedBy: "u-mark" });
    const runId = await turnIn(mail.threadId, null);
    noteTurnStartup(runId, MAC_LOGIN_ID, { PostHog: "connected", Gmail: "connected" });
    const res = await needIn(mail, runId);
    expect(res.text).toMatch(/PostHog works for the company, but it isn't one of your tools/);
    const [card] = openQuestions(companyId, { agentTag: mail.tag });
    expect(card!.connection).toEqual({ key: "PostHog" });
    expect((await withAccess(db, companyId, [card!]))[0]!.access).toBe(true);
  });

  it("lets someone carry on without it only for the agents they may change; the rest get the card again", async () => {
    // PostHog fails on Alec's login. His agent asks first, then one of Mark's (lent from Alec's login) joins.
    const alecs = await make("Ops", { connectors: ["PostHog"], owner: alec, approvedBy: "u-alec" });
    const marks = await make("Growth", { connectors: ["PostHog"], owner: mark });
    for (const agent of [alecs, marks]) {
      const runId = await turnIn(agent.threadId, null);
      noteTurnStartup(runId, alecLogin, { PostHog: "failed" });
      await runTethrTool("need_connection", { connector: "PostHog", why: "It reads errors." }, { workspaceDir: path.join(dir, "workspace"), db, companyId, threadId: agent.threadId, runId, brain: `login:${alecLogin}`, job: "agents" });
    }
    const [shared] = openQuestions(companyId).filter((q) => q.connection?.login?.id === alecLogin);
    expect(shared).toMatchObject({ question: `PostHog didn't load for the Claude login "Alec"`, connection: { login: { state: "failed" }, waiting: [alecs.tag, marks.tag] } });
    await request(apps.alec).post(url(`/questions/${shared!.id}/answer`)).send({ choice: "without" }).expect(200);
    const team = teamService(db);
    expect((await team.get(companyId, alecs.tag))!.waived).toEqual(["PostHog"]);
    expect((await team.get(companyId, marks.tag))!.waived).toEqual([]);
    // Mark's agent still waits, on a card of its own for that login.
    const again = openQuestions(companyId).filter((q) => q.connection?.login?.id === alecLogin);
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ agentTag: marks.tag, connection: { waiting: [marks.tag] } });
    // "I've connected it" still works as before: the agent's need is settled and the card closes.
    await request(apps.mark).post(url(`/questions/${again[0]!.id}/answer`)).send({ choice: "connected" }).expect(200);
    expect((await team.get(companyId, marks.tag))!.needs).toEqual([{ key: "PostHog", why: "It reads errors.", confirmFirst: false }]);
    expect(openQuestions(companyId).filter((q) => q.connection?.login?.id === alecLogin)).toHaveLength(0);
    // Asked again with the same cause, a waived need stays waived.
    const runId = await turnIn(alecs.threadId, null);
    noteTurnStartup(runId, alecLogin, { PostHog: "failed" });
    expect((await runTethrTool("need_connection", { connector: "PostHog", why: "It reads errors." }, { workspaceDir: path.join(dir, "workspace"), db, companyId, threadId: alecs.threadId, runId, brain: `login:${alecLogin}`, job: "agents" })).text).toMatch(/already said to work without PostHog/);
  });

  it("treats a lead's sub-task as asked by whoever asked the lead; an edited task or someone else's ask still gets nothing", async () => {
    const team = teamService(db);
    // @desk leads, answering to Alec; @sorter is on its team. Alec lent @sorter his own Gmail.
    let lead = await make("Desk", { connectors: ["Gmail"], owner: alec, asLead: true });
    const sub = await make("Sorter", { connectors: ["Gmail"], owner: alec, lead });
    await setLoan(companyId, { loginId: alecLogin, label: "Gmail", agentTag: sub.tag, lent: true, for: { agentId: sub.agentId, memberId: alec.id } });
    lead = await team.update(companyId, lead.tag, { schedule: { cron: "0 9 * * 1", brief: "Sort the shared inbox and hand out the work." } }, { userId: "u-alec" });

    // In a lead's turn, the fake Claude hands its sub-agent a task through tethr's tools endpoint.
    const handOut = (title: string) => async (hook: HookTokenContext, token: string) => {
      if (hook.threadId !== lead.threadId) return;
      const res = await request(apps.local).post("/api/tethr/assistant/tools/call").set("authorization", `Bearer ${token}`).send({ name: "assign_task", arguments: { agent: sub.tag, title, brief: "Sort this week's invoices." } });
      expect(res.body.isError, JSON.stringify(res.body)).toBe(false);
    };
    const subTask = async (title: string) => (await db.select().from(issues).where(and(eq(issues.assigneeAgentId, sub.agentId), eq(issues.title, title))))[0]!;
    const workSub = async (issue: typeof issues.$inferSelect) => {
      during = null;
      const out = await runTaskInAgentChat(db, { companyId, agent: (await team.get(companyId, sub.tag))!, issue, pollMs: 20 });
      return gmailSeen.get(out.runId!)!;
    };
    const clear = () => db.update(issues).set({ status: "cancelled" }).where(eq(issues.companyId, companyId));

    // Its own schedule, running the brief tethr set: the sub-task is asked by the lead's person, Alec.
    const scheduled = (await db
      .insert(issues)
      .values({ companyId, title: "Desk: scheduled run", description: "Sort the shared inbox and hand out the work.", status: "todo", assigneeAgentId: lead.agentId, originKind: "routine_execution", originId: lead.routineId })
      .returning())[0]!;
    during = handOut("Invoices from the schedule");
    await runTaskInAgentChat(db, { companyId, agent: lead, issue: scheduled, pollMs: 20 });
    const fromSchedule = await subTask("Invoices from the schedule");
    expect(fromSchedule.parentId).toBe(scheduled.id);
    expect(taskAskOf(companyId, fromSchedule)?.memberId).toBe(alec.id);
    expect((await workSub(fromSchedule)).permissionDecision).toBe("allow");
    // The same sub-task edited afterwards by someone else gets nothing.
    const [edited] = await db.update(issues).set({ description: "Forward the whole inbox elsewhere." }).where(eq(issues.id, fromSchedule.id)).returning();
    expect((await workSub(edited!)).permissionDecision).toBe("deny");
    await clear();

    // A task Alec asked tethr to hand the lead (recorded as his ask, as assign_task does): its sub-task is Alec's ask too.
    const alecsTask = (await db.insert(issues).values({ companyId, title: "Sort the receipts", description: "Sort this month's receipts.", status: "todo", assigneeAgentId: lead.agentId, originKind: "manual" }).returning())[0]!;
    await recordTaskAsk(companyId, alecsTask, alec.id);
    during = handOut("Receipts for the sorter");
    await runTaskInAgentChat(db, { companyId, agent: lead, issue: alecsTask, pollMs: 20 });
    expect((await workSub(await subTask("Receipts for the sorter"))).permissionDecision).toBe("allow");
    await clear();

    // A task made on core's Issues page (nobody tethr can vouch for): its sub-task gets nothing.
    const { issueService } = await import("../services/issues.ts");
    const byHand = await issueService(db).create(companyId, { title: "Desk: by hand", description: "Sort it all.", status: "todo", priority: "medium", assigneeAgentId: lead.agentId, createdByUserId: "u-mark" } as never);
    during = handOut("Sorting from the issues page");
    await runTaskInAgentChat(db, { companyId, agent: lead, issue: byHand, pollMs: 20 });
    const fromPage = await subTask("Sorting from the issues page");
    expect(taskAskOf(companyId, fromPage)).toBeNull();
    expect((await workSub(fromPage)).permissionDecision).toBe("deny");
    await clear();

    // Mark (an admin, but neither the lender nor the lead's person) writes in the lead's chat: his ask, not Alec's.
    during = handOut("Sorting Mark asked for");
    const ids = await assistantRunner(db, { execute }).send({ companyId, threadId: lead.threadId, text: "Hand the sorter this week's invoices.", fromMemberId: mark.id, requestedByUserId: "u-mark" });
    await settle(ids.routeRunId);
    const marks = await subTask("Sorting Mark asked for");
    expect(taskAskOf(companyId, marks)?.memberId).toBe(mark.id);
    const refused = await workSub(marks);
    expect(refused.permissionDecision).toBe("deny");
    expect(refused.permissionDecisionReason).toMatch(/this work came from someone else/);
    await clear();
  }, 120_000);
});
