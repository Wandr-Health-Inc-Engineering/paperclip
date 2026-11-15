import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { AdapterExecutionContext, AdapterExecutionResult } from "@paperclipai/adapter-utils";
import { createDb, tethrAgentProfiles, tethrMembers, tethrOutputs, tethrRouteRuns } from "@paperclipai/db";
import { agentRunsOn } from "../tethr/assistant/brains.ts";
import { handlePreToolUse } from "../tethr/assistant/hook-handler.ts";
import { addLogin, MAC_LOGIN_ID } from "../tethr/assistant/logins.ts";
import { classify, parseMcpTool } from "../tethr/assistant/policy.ts";
import { assistantRunner, resetAssistantRunnerForTests, setAssistantRunnerForTests } from "../tethr/assistant/runner.ts";
import { COMPANY_ENTRIES, companyEntries, companyMcpServers } from "../tethr/connections/company.ts";
import { labelOfServer, providerOfServer, serversOfLabel } from "../tethr/connections/labels.ts";
import { isPersonalLabel, labelsOnLogin, lentTo, noteSeenOnLogin, recordImpliedLoans } from "../tethr/connections/loans.ts";
import { connectionRefusal } from "../tethr/connections/owners.ts";
import { denyRulesFor, getIntegrations, updateIntegrations } from "../tethr/integrations.ts";
import { agentDenyRules, validateTeamSpec } from "../tethr/team-spec.ts";
import { teamConnectorLabels, teamService } from "../tethr/team.ts";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { settleBackgroundRuns } from "./helpers/settle-background.js";

// Phase 33: connections have an owner. tethr's own tools and what it reaches
// with a company key are the company's; every other connector belongs to the
// person whose Claude login the turn runs on. The gate checks the person as
// well as the connection, and an agent uses a person's connection only on loan.

const STRIPE = COMPANY_ENTRIES.find((e) => e.label === "Stripe")!;
const KEY = "rk_test_company_key_for_tests";
const policyCtx = { workspaceDir: "/tmp/ws", readableRoots: ["/tmp/ws"], internalAddresses: [] };

describe("a connection is known by its label, whichever server provides it", () => {
  afterEach(() => {
    delete process.env.STRIPE_AGENT_KEY;
  });

  it("maps a label to its servers and back in one place", () => {
    expect(labelOfServer("claude_ai_Google_Calendar")).toBe("Google Calendar");
    expect(labelOfServer(STRIPE.server)).toBe("Stripe");
    expect(labelOfServer("tethr", "ads_change")).toBe("Google Ads");
    expect(labelOfServer("tethr", "goals_list")).toBe("Tethr tools");
    expect([providerOfServer("tethr"), providerOfServer(STRIPE.server), providerOfServer("claude_ai_Gmail"), providerOfServer("company_unknown")]).toEqual(["tethr", "company", "login", "login"]);
    // A company entry's server is named only while its key is set.
    expect(serversOfLabel("Stripe")).toEqual(["claude_ai_Stripe"]);
    process.env.STRIPE_AGENT_KEY = KEY;
    expect(serversOfLabel("Stripe")).toEqual(["claude_ai_Stripe", STRIPE.server]);
    expect(serversOfLabel("Tethr tools")).toEqual(["tethr"]);
  });

  it("gives the company's Stripe the same class and mode as the claude.ai connector of that name", () => {
    // The connector's own tool names: the same class on either server.
    for (const tool of ["stripe_api_read", "stripe_api_write", "stripe_analytics", "manage_stripe_accounts", "anything_else"]) {
      const personal = classify(`mcp__claude_ai_Stripe__${tool}`, {}, policyCtx);
      const company = classify(`mcp__${STRIPE.server}__${tool}`, {}, policyCtx);
      expect(company.connector, tool).toBe("Stripe");
      expect(company.cls, tool).toBe(personal.cls);
    }
    expect(parseMcpTool(`mcp__${STRIPE.server}__create_refund`)).toEqual({ server: STRIPE.server, connector: "Stripe", name: "create_refund" });
    // Stripe's own server names tools by what they do: looking up reads, a change follows Spending.
    expect(["list_customers", "retrieve_balance", "search_documentation"].map((t) => classify(`mcp__${STRIPE.server}__${t}`, {}, policyCtx).cls)).toEqual(["read", "read", "read"]);
    expect(["create_refund", "create_payment_link", "cancel_subscription", "update_dispute"].map((t) => classify(`mcp__${STRIPE.server}__${t}`, {}, policyCtx).cls)).toEqual(["money", "money", "money", "money"]);
    // Those names mean nothing special on a person's connector: its rules are untouched.
    expect(classify("mcp__claude_ai_Stripe__list_customers", {}, policyCtx).cls).toBe("write");

    // Off is Off for every server that provides it; an agent without it is denied both.
    const cfg = { ...getIntegrations("no-such-company"), connectors: { Stripe: { mode: "off" as const } } };
    expect(denyRulesFor(cfg)).toContain("mcp__claude_ai_Stripe");
    expect(denyRulesFor(cfg)).not.toContain(`mcp__${STRIPE.server}`);
    process.env.STRIPE_AGENT_KEY = KEY;
    expect(denyRulesFor(cfg)).toEqual(expect.arrayContaining(["mcp__claude_ai_Stripe", `mcp__${STRIPE.server}`]));
    expect(agentDenyRules(["Gmail"], ["Gmail", "Stripe"])).toEqual(expect.arrayContaining(["mcp__claude_ai_Stripe", `mcp__${STRIPE.server}`]));
    expect(agentDenyRules(["Gmail", "Stripe"], ["Gmail", "Stripe"])).not.toContain(`mcp__${STRIPE.server}`);
  });

  it("switches a company connection on only with its key, and keeps the key to the MCP config", () => {
    expect(companyEntries({})).toEqual([]);
    expect(companyMcpServers(() => true, {})).toEqual({});
    expect(companyMcpServers(() => true, { STRIPE_AGENT_KEY: "  " })).toEqual({});
    expect(companyMcpServers(() => true, { STRIPE_AGENT_KEY: KEY })).toEqual({ [STRIPE.server]: { type: "http", url: "https://mcp.stripe.com", headers: { Authorization: `Bearer ${KEY}` } } });
    // A connection that is Off, or one an agent wasn't given, gets no server.
    expect(companyMcpServers(() => false, { STRIPE_AGENT_KEY: KEY })).toEqual({});
    // With a company key, Stripe is the company's; without, it comes from a person's login.
    expect(isPersonalLabel("Stripe", {})).toBe(true);
    expect(isPersonalLabel("Stripe", { STRIPE_AGENT_KEY: KEY })).toBe(false);
    expect([isPersonalLabel("Gmail"), isPersonalLabel("Google Ads"), isPersonalLabel("Tethr tools")]).toEqual([true, false, false]);
  });
});

const support = await getEmbeddedPostgresTestSupport();
const describePg = support.supported ? describe : describe.skip;
const decisionOf = (reply: { stdout?: string }) => JSON.parse(reply.stdout ?? "{}").hookSpecificOutput as { permissionDecision: string; permissionDecisionReason: string };

describePg("connections with an owner, at the gate", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let dir!: string;
  let companyId!: string;
  let mark!: typeof tethrMembers.$inferSelect;
  let alec!: typeof tethrMembers.$inferSelect;
  let bea!: typeof tethrMembers.$inferSelect;
  let alecLogin!: string;
  let ads!: Awaited<ReturnType<ReturnType<typeof teamService>["create"]>>;
  let apps!: Record<"mark" | "alec" | "bea" | "agent", express.Express>;
  const calls: AdapterExecutionContext[] = [];
  const configs: Array<{ mcpServers?: Record<string, unknown> } | null> = [];

  const execute = async (ctx: AdapterExecutionContext): Promise<AdapterExecutionResult> => {
    calls.push(ctx);
    const args = ctx.config.extraArgs as string[];
    const at = args.indexOf("--mcp-config");
    configs.push(at >= 0 ? JSON.parse(fs.readFileSync(args[at + 1]!, "utf8")) : null);
    await ctx.onLog("stdout", JSON.stringify({ type: "result", result: "Done.", is_error: false, session_id: "s1" }) + "\n");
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
  const url = (p: string) => `/api/tethr/${companyId}${p}`;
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
  /** A turn in a chat: a person's message (from `who`), or one tethr started (who null). */
  async function turnIn(threadId: string, who: typeof tethrMembers.$inferSelect | null) {
    const [run] = await db
      .insert(tethrRouteRuns)
      .values({ companyId, requestText: "do it", invocationSource: "chat", threadId, status: "running", hops: [], sourceKey: who ? null : "chat-system", requestedByMemberId: who?.id ?? null })
      .returning();
    return run!.id;
  }
  const READ = "mcp__claude_ai_Gmail__search_threads";
  const gate = async (turn: { threadId: string; runId: string; brain?: string; job?: "chat" | "agents" | "scheduled" }, tool = READ, input: Record<string, unknown> = {}) =>
    decisionOf(await handlePreToolUse(db, { companyId, ...turn }, { tool_name: tool, tool_input: input }));
  const mainOf = async (who: "mark" | "alec" | "bea") => (await request(apps[who]).get(url("/chats")).expect(200)).body.mainThreadId as string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tethr-connection-owners-"));
    for (const [env, name] of [
      ["TETHR_CHATS_FILE", "chats.json"],
      ["TETHR_INTEGRATIONS_FILE", "integrations.json"],
      ["TETHR_SETUP_FILE", "setup.json"],
      ["TETHR_LOGINS_FILE", "logins.json"],
      ["TETHR_CONNECTION_OWNERS_FILE", "owners.json"],
      ["TETHR_CONNECTOR_CHANGES_FILE", "changes.json"],
      ["TETHR_MEMORY_FILE", "memory.json"],
    ] as const) {
      process.env[env] = path.join(dir, name);
    }
    process.env.TETHR_LOGINS_DIR = path.join(dir, "logins");
    process.env.TETHR_ASSISTANT_HOME = path.join(dir, "home");
    process.env.TETHR_WORKSPACE_DIR = path.join(dir, "workspace");
    delete process.env.STRIPE_AGENT_KEY;
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-tethr-connection-owners-");
    db = createDb(tempDb.connectionString);
    const { seedTethrCore } = await import("../tethr/seed/tethr-core.ts");
    companyId = (await seedTethrCore(db)).companyId;
    const [profile] = await db.select().from(tethrAgentProfiles).where(eq(tethrAgentProfiles.companyId, companyId));
    resetAssistantRunnerForTests();
    setAssistantRunnerForTests(assistantRunner(db, { execute }));
    apps = {
      mark: await appFor(session("u-mark", "owner")),
      alec: await appFor(session("u-alec", "operator")),
      bea: await appFor(session("u-bea", "operator")),
      agent: await appFor({ type: "agent", agentId: profile!.agentId, companyId }),
    };
    // Gmail may read without asking, so a refusal here is about whose it is.
    await updateIntegrations(companyId, { connectors: { Gmail: { mode: "read" }, Stripe: { mode: "read" } } });
  }, 120_000);

  afterAll(async () => {
    await settleBackgroundRuns(db);
    resetAssistantRunnerForTests();
    await tempDb?.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
    for (const k of ["TETHR_LOGINS_FILE", "TETHR_CONNECTION_OWNERS_FILE", "TETHR_CONNECTOR_CHANGES_FILE", "TETHR_LOGINS_DIR", "STRIPE_AGENT_KEY"]) delete process.env[k];
  });

  it("changes nothing for a team of one: the admin's chats and agents use the Mac's connectors as before", async () => {
    [mark] = await db.insert(tethrMembers).values({ companyId, name: "Mark Karam", email: "mark@example.test", position: "founder", title: "Founder / CEO", role: "admin", userId: "u-mark" }).returning();
    const team = teamService(db);
    const spec = validateTeamSpec(
      { name: "Ads", title: "Ads lead", mission: "Looks after ads.", instructions: "Do the ads work carefully and report.", connectors: ["Gmail"] },
      { takenTags: await team.takenTags(companyId), connectors: teamConnectorLabels(companyId) },
    );
    // Made by tethr on its own (nobody approved it), as an agent from before owners would be. It answers to Mark,
    // the only person: a loan is for the person an agent answers to (security re-review R3).
    ads = await team.create(companyId, { ...spec, ownerMemberId: mark.id }, { via: "auto" });
    expect(lentTo(companyId, MAC_LOGIN_ID, "Gmail")).toEqual([]);

    expect((await gate({ threadId: companyId, runId: await turnIn(companyId, mark) })).permissionDecision).toBe("allow");
    expect((await gate({ threadId: companyId, runId: await turnIn(companyId, null), job: "scheduled" })).permissionDecision).toBe("allow");
    expect((await gate({ threadId: ads.threadId, runId: await turnIn(ads.threadId, null), job: "agents" })).permissionDecision).toBe("allow");
    // The same decision where tethr's own tools run: they are the company's, so nothing is refused there.
    expect(await connectionRefusal(db, companyId, "mcp__tethr__goals_list", { threadId: ads.threadId, runId: null, agent: ads })).toBeNull();

    // The loans existing agents relied on are recorded once, on an install with one admin.
    expect(await recordImpliedLoans("other-company", [{ tag: "@x", connectors: ["Gmail"] }], 2)).toBe(0);
    expect(lentTo("other-company", MAC_LOGIN_ID, "Gmail")).toEqual([]);
    expect(await recordImpliedLoans(companyId, await team.list(companyId), 1)).toBe(1);
    expect(lentTo(companyId, MAC_LOGIN_ID, "Gmail")).toEqual([ads.tag]);
    // Never again: an agent made later is lent nothing by this.
    expect(await recordImpliedLoans(companyId, [{ tag: "@later", connectors: ["Gmail"] }], 1)).toBe(0);
    expect(lentTo(companyId, MAC_LOGIN_ID, "Gmail")).toEqual([ads.tag]);
  });

  it("lets a personal connection be used only in its owner's own turn, on its owner's login", async () => {
    [alec] = await db.insert(tethrMembers).values({ companyId, name: "Alec Rivera", email: "alec@example.test", position: "coo", title: "COO / Operations", role: "member", userId: "u-alec" }).returning();
    [bea] = await db.insert(tethrMembers).values({ companyId, name: "Bea Lind", email: "bea@example.test", position: "growth", title: "Growth / Marketing", role: "member", userId: "u-bea" }).returning();
    alecLogin = (await addLogin(companyId, { label: "Alec", memberId: alec.id })).login.id;
    const [marks, alecs, beas] = [companyId, await mainOf("alec"), await mainOf("bea")];
    const onAlecs = `login:${alecLogin}`;

    // Its owner, on their own login: allowed. This computer's login is the first admin's.
    expect((await gate({ threadId: alecs, runId: await turnIn(alecs, alec), brain: onAlecs })).permissionDecision).toBe("allow");
    expect((await gate({ threadId: marks, runId: await turnIn(marks, mark), brain: "login:mac" })).permissionDecision).toBe("allow");
    // A turn tethr started in a person's own chat is theirs too (an approval's follow-up has to run).
    expect((await gate({ threadId: alecs, runId: await turnIn(alecs, null), brain: onAlecs })).permissionDecision).toBe("allow");

    // The right person on the wrong login: the Gmail there is someone else's.
    const wrongLogin = await gate({ threadId: alecs, runId: await turnIn(alecs, alec), brain: "login:mac" });
    expect(wrongLogin).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: "Tethr approval gate: blocked. Gmail here is Mark Karam's; only Mark Karam's own chats can use it." });
    // Someone else's turn on the owner's login.
    const wrongPerson = await gate({ threadId: beas, runId: await turnIn(beas, bea), brain: onAlecs });
    expect(wrongPerson.permissionDecisionReason).toBe("Tethr approval gate: blocked. Gmail here is Alec Rivera's; only Alec Rivera's own chats can use it.");
    // Another person writing in the owner's chat (one shared with the team) doesn't borrow it either.
    expect((await gate({ threadId: marks, runId: await turnIn(marks, bea), brain: "login:mac" })).permissionDecision).toBe("deny");
    // On the company key no person's connection loads at all.
    expect((await gate({ threadId: alecs, runId: await turnIn(alecs, alec), brain: "key" })).permissionDecisionReason).toMatch(/runs on the company key/);
    // tethr's own tools are the company's: anyone's turn may use them.
    expect((await gate({ threadId: beas, runId: await turnIn(beas, bea), brain: "login:mac" }, "mcp__tethr__goals_list")).permissionDecision).toBe("allow");
  });

  it("lets an agent use a person's connection only after that person lent it by name", async () => {
    const team = teamService(db);
    const make = async (name: string, by?: string, ownerMemberId?: string) => {
      const spec = validateTeamSpec(
        { name, title: `${name} lead`, mission: `Looks after ${name}.`, instructions: `Do the ${name} work carefully and report.`, connectors: ["Gmail"] },
        { takenTags: await team.takenTags(companyId), connectors: teamConnectorLabels(companyId) },
      );
      return team.create(companyId, { ...spec, ...(ownerMemberId ? { ownerMemberId } : {}) }, by ? { userId: by, via: "approval" } : { via: "auto" });
    };
    const agentTurn = async (agent: { threadId: string }, brain = "login:mac") => gate({ threadId: agent.threadId, runId: await turnIn(agent.threadId, null), brain, job: "agents" });

    // The agent from before owners keeps what it had (the implied loan).
    expect((await agentTurn(ads)).permissionDecision).toBe("allow");
    // One tethr made on its own since then has no loan: refused, by name.
    const scout = await make("Scout");
    const refused = await agentTurn(scout);
    expect(refused.permissionDecision).toBe("deny");
    expect(refused.permissionDecisionReason).toBe(
      `Tethr approval gate: blocked. Gmail here is Mark Karam's, and Mark Karam hasn't lent it to ${scout.tag}. Mark Karam can lend it on the Integrations page; until then carry on without it, or call need_connection.`,
    );

    // Only the login's own person lends it: not another member, not an agent's key.
    await request(apps.bea).put(url("/connections/Gmail/loans")).send({ agentTag: scout.tag, lent: true }).expect(403);
    await request(apps.alec).put(url("/connections/Gmail/loans")).send({ agentTag: scout.tag, lent: true, loginId: MAC_LOGIN_ID }).expect(403);
    await request(apps.agent).put(url("/connections/Gmail/loans")).send({ agentTag: scout.tag, lent: true }).expect(403);
    expect(lentTo(companyId, MAC_LOGIN_ID, "Gmail")).toEqual([ads.tag]);
    // A connection the agent doesn't have as a tool can't be lent to it; a company connection is no loan.
    await request(apps.mark).put(url("/connections/Slack/loans")).send({ agentTag: scout.tag, lent: true }).expect(409);
    await request(apps.mark).put(url("/connections/Tethr%20tools/loans")).send({ agentTag: scout.tag, lent: true }).expect(409);

    const lent = await request(apps.mark).put(url("/connections/Gmail/loans")).send({ agentTag: scout.tag, lent: true }).expect(200);
    expect(lent.body).toMatchObject({ label: "Gmail", loginId: MAC_LOGIN_ID, lentTo: [ads.tag, scout.tag].sort() });
    expect((await agentTurn(scout)).permissionDecision).toBe("allow");
    // The loan shows on the agent's settings, on Integrations and in the change feed.
    const settings = (await request(apps.mark).get(url(`/team/${scout.tag}/settings`)).expect(200)).body;
    expect(settings.loans).toEqual([{ label: "Gmail", login: "This computer's login", owner: "Mark Karam" }]);
    const gmail = ((await request(apps.mark).get(url("/integrations")).expect(200)).body.connectors as Array<{ label: string; provider: string; logins: Array<{ loginId: string; mine: boolean; lentTo: string[]; owner: { name: string } | null }> }>).find((c) => c.label === "Gmail")!;
    expect(gmail.provider).toBe("personal");
    expect(gmail.logins.find((l) => l.loginId === MAC_LOGIN_ID)).toMatchObject({ mine: true, owner: { name: "Mark Karam" }, lentTo: [ads.tag, scout.tag].sort() });
    const feed = (await request(apps.mark).get(url("/changes")).expect(200)).body as { changes?: Array<{ summary: string }> } | Array<{ summary: string }>;
    expect(JSON.stringify(feed)).toContain(`lent Gmail (from This computer's login) to ${scout.tag}`);

    // Taken back: refused again.
    await request(apps.mark).put(url("/connections/Gmail/loans")).send({ agentTag: scout.tag, lent: false }).expect(200);
    expect((await agentTurn(scout)).permissionDecision).toBe("deny");

    // The person who approves an agent's card lends it their own connections among its tools, when it answers to them (R3).
    const approved = await make("Mailer", "u-mark", mark.id);
    expect(lentTo(companyId, MAC_LOGIN_ID, "Gmail")).toContain(approved.tag);
    expect((await agentTurn(approved)).permissionDecision).toBe("allow");
    // Alec approves one: it borrows from Alec's login, runs there, and can't also borrow from another login.
    const helper = await make("Helper", "u-alec", alec.id);
    expect(lentTo(companyId, alecLogin, "Gmail")).toEqual([helper.tag]);
    expect(agentRunsOn(companyId, helper)).toEqual({ label: "Alec", staysOn: "stays on Alec: it uses a connection lent from that login" });
    expect((await agentTurn(helper, `login:${alecLogin}`)).permissionDecision).toBe("allow");
    expect((await agentTurn(helper, "login:mac")).permissionDecision).toBe("deny");
    const second = await request(apps.mark).put(url("/connections/Gmail/loans")).send({ agentTag: helper.tag, lent: true });
    expect(second.status).toBe(409);
    expect(second.body.error).toBe(`${helper.tag} already runs on Alec for Gmail. An agent borrows from one login at a time: take that back first.`);
  });

  it("sees a login's connectors per login, and shows each person only their own", async () => {
    await noteSeenOnLogin(companyId, alecLogin, ["mcp__claude_ai_Gmail__search_threads", "mcp__claude_ai_Google_Calendar__list_events", "mcp__tethr__goals_list", "Read"]);
    expect(labelsOnLogin(companyId, alecLogin)).toEqual(["Gmail", "Google Calendar"]);
    expect(labelsOnLogin(companyId, MAC_LOGIN_ID)).toEqual([]);
    type Row = { label: string; provider: string | null; logins: Array<{ login: string; mine: boolean; owner: { name: string } | null }> };
    const view = async (who: "mark" | "alec" | "bea") => (await request(apps[who]).get(url("/integrations")).expect(200)).body as { connectors: Row[]; people: Array<{ name: string; connections: string[] }> };
    const calendar = (v: { connectors: Row[] }) => v.connectors.find((c) => c.label === "Google Calendar")!;

    // Alec sees his own login's Calendar; Bea sees nobody's; an admin sees whose it is, and a list by name.
    expect(calendar(await view("alec")).logins).toEqual([expect.objectContaining({ login: "Alec", mine: true })]);
    expect(calendar(await view("bea")).logins).toEqual([]);
    const admins = await view("mark");
    expect(calendar(admins).logins).toEqual(expect.arrayContaining([expect.objectContaining({ login: "Alec", mine: false, owner: expect.objectContaining({ name: "Alec Rivera" }) })]));
    expect(admins.people).toEqual([expect.objectContaining({ name: "Alec Rivera", connections: ["Gmail", "Google Calendar"] })]);
    expect((await view("alec")).people).toEqual([]);
    expect((await view("alec")).connectors.find((c) => c.label === "Tethr tools")!.provider).toBe("company");
  });

  it("lets a person decide what goes out through their own connection in their own chat", async () => {
    await updateIntegrations(companyId, { connectors: { Gmail: { mode: "ask" } } });
    const alecs = await mainOf("alec");
    const runId = await turnIn(alecs, alec);
    const send = await gate({ threadId: alecs, runId, brain: `login:${alecLogin}` }, "mcp__claude_ai_Gmail__send_message", { to: ["someone@outside.test"], subject: "Hello", body: "A note." });
    expect(send.permissionDecisionReason).toMatch(/sent for approval in tethr/);
    const [card] = await db.select().from(tethrOutputs).where(eq(tethrOutputs.routeRunId, runId));
    expect(card!.meta).toMatchObject({ connectionOwnerMemberId: alec.id });
    // tethr's own outward card is an admin's, except through a person's own connection: then it is theirs.
    await request(apps.bea).post(url(`/outputs/${card!.id}/decide`)).send({ decision: "approve" }).expect(403);
    await request(apps.alec).post(url(`/outputs/${card!.id}/decide`)).send({ decision: "reject" }).expect(200);
    await updateIntegrations(companyId, { connectors: { Gmail: { mode: "read" } } });
  });

  it("adds the company's Stripe to a turn only with its key, never to the model's environment, and keeps company work off a person's Stripe", async () => {
    const runner = assistantRunner(db, { execute });
    const say = async (text: string) => {
      const ids = await runner.send({ companyId, threadId: companyId, text, fromMemberId: mark.id });
      await settle(ids.routeRunId);
    };
    await say("No key yet");
    expect(Object.keys(configs.at(-1)?.mcpServers ?? {})).toEqual(["tethr"]);

    process.env.STRIPE_AGENT_KEY = KEY;
    await say("With the key");
    const servers = configs.at(-1)!.mcpServers!;
    expect(servers[STRIPE.server]).toEqual({ type: "http", url: "https://mcp.stripe.com", headers: { Authorization: `Bearer ${KEY}` } });
    // The key is in the MCP config file and nowhere the model can read.
    const ctx = calls.at(-1)!;
    const env = (ctx.config as { env: Record<string, string> }).env;
    expect(env.STRIPE_AGENT_KEY).toBe("");
    expect(JSON.stringify({ env, prompt: ctx.context, args: ctx.config.extraArgs })).not.toContain(KEY);
    // The file is gone once the turn is over.
    const args = ctx.config.extraArgs as string[];
    expect(fs.existsSync(args[args.indexOf("--mcp-config") + 1]!)).toBe(false);
    // Off: no server at all.
    await updateIntegrations(companyId, { connectors: { Stripe: { mode: "off" } } });
    await say("Stripe is off");
    expect(Object.keys(configs.at(-1)!.mcpServers!)).toEqual(["tethr"]);
    await updateIntegrations(companyId, { connectors: { Stripe: { mode: "read" } } });

    // Company work uses the company's Stripe, with the mode Stripe has; a person's is refused for it.
    const team = teamService(db);
    const books = await team.create(
      companyId,
      validateTeamSpec(
        { name: "Books", title: "Books lead", mission: "Looks after the books.", instructions: "Do the books carefully and report.", connectors: ["Stripe"] },
        { takenTags: await team.takenTags(companyId), connectors: teamConnectorLabels(companyId) },
      ),
      { via: "auto" },
    );
    const turn = { threadId: books.threadId, runId: await turnIn(books.threadId, null), brain: "login:mac", job: "agents" as const };
    expect((await gate(turn, `mcp__${STRIPE.server}__list_customers`)).permissionDecision).toBe("allow");
    const personal = await gate(turn, "mcp__claude_ai_Stripe__list_customers");
    expect(personal).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: "Tethr approval gate: blocked. Company work uses the company's own Stripe connection, not a person's. Use the company's Stripe tools." });
    // Money through the company's Stripe asks, exactly as the connector of that name would.
    expect((await gate(turn, `mcp__${STRIPE.server}__create_refund`, { charge: "ch_1", amount: 500 })).permissionDecisionReason).toMatch(/sent for approval in tethr/);
    // An agent's turn gets the company server only when Stripe is one of its tools.
    const ids = await runner.send({ companyId, threadId: ads.threadId, text: "Task: look", kind: "system", task: true });
    await settle(ids.routeRunId);
    expect(Object.keys(configs.at(-1)?.mcpServers ?? {})).not.toContain(STRIPE.server);
    delete process.env.STRIPE_AGENT_KEY;
  });
});
