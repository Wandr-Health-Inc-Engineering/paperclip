import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { AdapterExecutionContext, AdapterExecutionResult } from "@paperclipai/adapter-utils";
import { authUsers, companyMemberships, costEvents, createDb, issues, tethrMembers, tethrNotifications, tethrRouteRuns } from "@paperclipai/db";
import type { TethrRunMeta } from "@paperclipai/shared";
import { initTethrAdapter } from "../tethr/adapter.ts";
import { HOLD_PROVIDER, KEY_NOT_FOR_PEOPLE_MESSAGE, liftHolds, LOGINS_LOST_MESSAGE, NO_BRAIN_MESSAGE, setLimitSlackPosterForTests, startWaitingWork } from "../tethr/assistant/brains.ts";
import { buildSettings } from "../tethr/assistant/gate.ts";
import { blankedSecrets, childMayKeep } from "../tethr/assistant/child-env.ts";
import { activeHolds, holdOn, holdUntil, limitFrom, MAX_HOLD_MS, recordHold } from "../tethr/assistant/limits.ts";
import { addLogin, getLogin, KEY_BRAIN, loginsStore, MAC_BRAIN, removeLogin, setAuthStatusRunnerForTests, updateBrainSettings, type Brain } from "../tethr/assistant/logins.ts";
import { assistantRunner, resetAssistantRunnerForTests, setAssistantRunnerForTests } from "../tethr/assistant/runner.ts";
import { ALREADY_SENT_AGAIN } from "../tethr/assistant/retry.ts";
import { recoverTurnsAfterRestart, TURN_CUT_OFF_ERROR, TURN_RESENT_ERROR } from "../tethr/assistant/restart.ts";
import { addSideChat, setSideChatShared } from "../tethr/chats.ts";
import { stableThreadId } from "../tethr/ids.ts";
import { clearStoreLoss } from "../tethr/store-file.ts";
import { validateTeamSpec } from "../tethr/team-spec.ts";
import { teamConnectorLabels, teamService } from "../tethr/team.ts";
import { seedTethrCore } from "../tethr/seed/tethr-core.ts";
import { DAY, HOUR } from "../tethr/time.ts";
import { tethrRoutes } from "../routes/tethr.ts";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { settleBackgroundRuns } from "./helpers/settle-background.js";

// Security audit fixes, 2026-11-13 (brains, stores and health): one regression
// test per finding (B1 to B8, L1, L2, Q4 to Q6, Q10). No real Claude runs here:
// the adapter's execute() and every CLI call are faked.

const ZONE = "America/New_York";
/** A Friday at 10:15 am in New York. */
const NOW = new Date("2026-11-13T15:15:00Z");

describe("B1: a usage limit's reset time is never trusted past what a limit can be", () => {
  const opts = { timeZone: ZONE, now: NOW };

  it("reads no reset time from a date that already passed (it would roll to next year)", () => {
    // "Nov 12" was yesterday: the words name no time a limit could reset at.
    expect(limitFrom(null, "You've hit your weekly limit · resets Nov 12 at 9am", [], opts)).toEqual({ kind: "weekly", resetsAt: null });
    // A stream event years ahead, or in the past, names none either.
    const event = (at: string) => ({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: Math.floor(new Date(at).getTime() / 1000) } });
    expect(limitFrom(null, "", [event("2031-01-01T00:00:00Z")], opts)).toEqual({ kind: "session", resetsAt: null });
    expect(limitFrom(null, "", [event("2026-11-01T00:00:00Z")], opts)).toEqual({ kind: "session", resetsAt: null });
  });

  it("caps a hold at eight days from now, whatever the reset time says", () => {
    expect(MAX_HOLD_MS).toBe(8 * DAY);
    const far = new Date(NOW.getTime() + 300 * DAY).toISOString();
    expect(holdUntil({ kind: "weekly", resetsAt: far }, NOW).getTime()).toBe(NOW.getTime() + 8 * DAY);
    // A key at its Console limit until next month rests eight days, then one turn finds out.
    expect(holdUntil({ kind: "key_budget", resetsAt: "2026-12-01T00:00:00.000Z" }, NOW).getTime()).toBe(NOW.getTime() + 8 * DAY);
    // A reset inside eight days is kept as it is; none named rests the short default.
    const soon = new Date(NOW.getTime() + 3 * HOUR).toISOString();
    expect(holdUntil({ kind: "session", resetsAt: soon }, NOW).toISOString()).toBe(soon);
    expect(holdUntil({ kind: "session", resetsAt: null }, NOW).getTime()).toBe(NOW.getTime() + HOUR);
  });
});

describe("B5: the Claude process keeps only the settings it needs", () => {
  it("blanks every setting that isn't on the known-safe list, secrets on that list included", () => {
    const server = {
      PATH: "/usr/bin",
      HOME: "/Users/someone",
      LANG: "en_US.UTF-8",
      LC_ALL: "en_US.UTF-8",
      HTTPS_PROXY: "http://proxy:3128",
      NODE_EXTRA_CA_CERTS: "/etc/ca.pem",
      CLAUDE_CONFIG_DIR: "/Users/someone/.claude",
      DATABASE_MIGRATION_URL: "postgres://u:p@h/db",
      DISCORD_WEBHOOK_URL: "https://discord.example/api/webhooks/1/abc",
      NGROK_AUTHTOKEN: "2abc",
      VENDOR_APIKEY: "k-1",
      REDIS_URL: "redis://:pw@h:6379",
      SSH_AUTH_SOCK: "/tmp/agent.sock",
      NODE_AUTH_TOKEN: "npm-token",
      CLAUDE_CODE_OAUTH_TOKEN: "host-token",
    };
    expect(blankedSecrets(server)).toEqual({
      DATABASE_MIGRATION_URL: "",
      DISCORD_WEBHOOK_URL: "",
      NGROK_AUTHTOKEN: "",
      VENDOR_APIKEY: "",
      REDIS_URL: "",
      SSH_AUTH_SOCK: "",
      NODE_AUTH_TOKEN: "",
      CLAUDE_CODE_OAUTH_TOKEN: "",
    });
    for (const name of ["PATH", "HOME", "LC_ALL", "https_proxy", "NODE_EXTRA_CA_CERTS", "CLAUDE_CONFIG_DIR", "MCP_TIMEOUT"]) expect(childMayKeep(name), name).toBe(true);
    // An operator still passes a name through by hand (a cloud provider's own settings, say).
    expect(blankedSecrets({ ...server, TETHR_CHILD_ENV_KEEP: "REDIS_URL" })).not.toHaveProperty("REDIS_URL");
  });
});

describe("B8: the secret deny rules follow the instance folder where it really is", () => {
  it("denies its .env, secrets and logins outside the home folder too", () => {
    const saved = process.env.PAPERCLIP_HOME;
    process.env.PAPERCLIP_HOME = "/paperclip";
    try {
      const deny = buildSettings({ nodePath: "/usr/bin/node", hookScript: "/x/hook.mjs", deny: [] }).permissions.deny;
      expect(deny).toEqual(expect.arrayContaining(["Read(//paperclip/instances/default/**/.env)", "Read(//paperclip/instances/default/**/secrets/**)", "Read(~/.paperclip/**/.env)"]));
    } finally {
      if (saved === undefined) delete process.env.PAPERCLIP_HOME;
      else process.env.PAPERCLIP_HOME = saved;
    }
  });
});

const support = await getEmbeddedPostgresTestSupport();
const describePg = support.supported ? describe : describe.skip;

const line = (o: unknown) => JSON.stringify(o) + "\n";
const SESSION_LIMIT = "You've hit your session limit · resets 3:45pm";
const COMPANY_KEY = "sk-ant-company-test-key";

/** What the fake Claude does with one turn. */
interface Plan {
  /** What the model writes (streamed as its own text). */
  say?: string;
  /** The CLI ends the turn on an error result with this text (its own words, never the model's). */
  cliError?: string;
  /** The CLI ends on an error result with no text of its own (it ran out of steps). */
  outOfSteps?: boolean;
  /** The process exits badly after the model's answer was the result. */
  badExitAfterAnswer?: boolean;
  /** Use a tool before ending. */
  tool?: boolean;
  /** The turn times out after the model used these tokens. */
  timeOutAfter?: { input: number; output: number };
  /** What Claude says the turn cost. */
  costUsd?: number;
  /** Wait here until the test lets the turn go on. */
  hold?: Promise<void>;
}

describePg("security fixes on real turns", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let dir!: string;
  let companyId!: string;
  let runner!: ReturnType<typeof assistantRunner>;
  let mark!: typeof tethrMembers.$inferSelect;
  let alec!: typeof tethrMembers.$inferSelect;
  let bea!: typeof tethrMembers.$inferSelect;
  const calls: AdapterExecutionContext[] = [];
  let plan: (ctx: AdapterExecutionContext) => Plan = () => ({});
  const slackNotes: Array<{ channel?: string; text: string }> = [];

  const envOf = (ctx: AdapterExecutionContext) => (ctx.config as { env: Record<string, string> }).env;
  const onKey = (ctx: AdapterExecutionContext) => envOf(ctx).ANTHROPIC_API_KEY === COMPANY_KEY;
  const folderOf = (ctx: AdapterExecutionContext) => envOf(ctx).CLAUDE_CONFIG_DIR ?? null;

  const fakeExecute = async (ctx: AdapterExecutionContext): Promise<AdapterExecutionResult> => {
    calls.push(ctx);
    const todo = plan(ctx);
    const model = "claude-sonnet-5";
    const sessionId = (ctx.runtime.sessionId as string | null) ?? `sess-${calls.length}`;
    const billingType = onKey(ctx) ? "api" : "subscription";
    const base = { signal: null, timedOut: false, sessionId, model, provider: "anthropic", biller: "anthropic", billingType } as const;
    const out = (o: unknown) => ctx.onLog("stdout", line(o));
    await out({ type: "system", subtype: "init", session_id: sessionId, model });
    if (todo.hold) await todo.hold;
    if (todo.tool) await out({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "TodoWrite", input: {} }] } });
    const said = todo.say ?? "Done.";
    const usage = { input_tokens: 120, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 600 };
    if (todo.timeOutAfter) {
      await out({ type: "stream_event", event: { type: "message_start", message: { usage: { input_tokens: todo.timeOutAfter.input } } } });
      await out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: said } } });
      await out({ type: "stream_event", event: { type: "message_delta", usage: { output_tokens: todo.timeOutAfter.output } } });
      return { exitCode: null, signal: "SIGTERM", timedOut: true, errorMessage: "Timed out after 900s", errorCode: "timeout" };
    }
    if (todo.cliError) {
      // The CLI's own message arrives as the error result's text; the model wrote whatever it wrote before.
      if (todo.say) await out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: todo.say } } });
      await out({ type: "result", subtype: "success", is_error: true, result: todo.cliError, session_id: sessionId, usage: todo.say ? usage : { input_tokens: 0, output_tokens: 0 } });
      return { ...base, exitCode: 1, errorMessage: `Claude run failed: subtype=success: ${todo.cliError}`, errorCode: null, usage: { inputTokens: 0, outputTokens: 0 }, costUsd: 0 };
    }
    await out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: said } } });
    if (todo.outOfSteps) {
      await out({ type: "result", subtype: "error_max_turns", is_error: true, session_id: sessionId, usage });
      return { ...base, exitCode: 1, errorMessage: "Claude run failed: subtype=error_max_turns", errorCode: "max_turns_exhausted", usage: { inputTokens: 120, outputTokens: 600 }, costUsd: 0, summary: said };
    }
    await out({ type: "result", subtype: "success", result: said, is_error: false, session_id: sessionId, usage });
    const counted = { inputTokens: 120, cachedInputTokens: 0, outputTokens: 600 };
    if (todo.badExitAfterAnswer) {
      // Core's adapter quotes the result's text in its error line: here that text is the model's answer.
      return { ...base, exitCode: 1, errorMessage: `Claude run failed: subtype=success: ${said}`, errorCode: null, usage: counted, costUsd: 0, summary: said };
    }
    return { ...base, exitCode: 0, sessionParams: { sessionId, cwd: String(ctx.config.cwd) }, usage: counted, costUsd: todo.costUsd ?? 0, summary: said };
  };

  const session = (userId: string, role: string) => ({ type: "board", source: "session", userId, userName: userId, userEmail: null, companyIds: [companyId], memberships: [{ companyId, membershipRole: role, status: "active" }], isInstanceAdmin: false });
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
  let apps!: Record<"mark" | "alec" | "bea" | "agent", express.Express>;
  const api = (who: keyof typeof apps) => request(apps[who]);
  const url = (p: string) => `/api/tethr/${companyId}${p}`;

  async function waitDone(runId: string) {
    for (let i = 0; i < 400; i++) {
      const [row] = await db.select().from(tethrRouteRuns).where(eq(tethrRouteRuns.id, runId));
      if (row && ["done", "failed", "stopped"].includes(row.status)) return row;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("turn never finished");
  }
  const waitFor = async <T>(fn: () => Promise<T | null | undefined | false>, ms = 30_000): Promise<T> => {
    const start = Date.now();
    for (;;) {
      const v = await fn();
      if (v) return v as T;
      if (Date.now() - start > ms) throw new Error("waitFor timed out");
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  /** Run one turn: the run's row, and every call the fake Claude got for it. */
  async function turn(start: () => Promise<{ routeRunId: string }>) {
    const { routeRunId } = await start();
    const row = await waitDone(routeRunId);
    const ran = calls.filter((c) => c.runId === routeRunId);
    return { row, ran, ctx: ran[ran.length - 1], meta: row.runMeta as TethrRunMeta | null };
  }
  const say = (who: typeof tethrMembers.$inferSelect | null, threadId: string, text: string) => turn(() => runner.send({ companyId, threadId, text, ...(who ? { fromMemberId: who.id, requestedByUserId: who.userId } : {}) }));
  const thread = (name: string) => stableThreadId(`security-${name}`, companyId);
  const bells = async () => (await db.select().from(tethrNotifications).where(eq(tethrNotifications.companyId, companyId))).map((n) => n.title);
  const settings = (patch: Parameters<typeof updateBrainSettings>[1]) => updateBrainSettings(companyId, patch);
  const loginFor = async (who: typeof tethrMembers.$inferSelect, label: string) => (await addLogin(companyId, { label, memberId: who.id })).login;
  async function newAgent(name: string, connectors: string[]) {
    const team = teamService(db);
    const spec = { name, title: "Research", mission: "Looks things up.", instructions: "Look things up carefully and report what you find.", connectors };
    return team.create(companyId, validateTeamSpec(spec, { takenTags: await team.takenTags(companyId), connectors: teamConnectorLabels(companyId) }), { userId: "u-mark", via: "approval" }, { lead: null });
  }

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tethr-security-brains-"));
    for (const [key, name] of [
      ["TETHR_CHATS_FILE", "chats.json"],
      ["TETHR_INTEGRATIONS_FILE", "integrations.json"],
      ["TETHR_PAUSED_FILE", "paused.json"],
      ["TETHR_SETUP_FILE", "setup.json"],
      ["TETHR_QUESTIONS_FILE", "questions.json"],
      ["TETHR_CHECKLISTS_FILE", "checklists.json"],
      ["TETHR_OVERSEERS_FILE", "overseers.json"],
      ["TETHR_BRAIN_FILE", "brain.json"],
      ["TETHR_LEARNING_FILE", "learning.json"],
      ["TETHR_STUDIES_FILE", "studies.json"],
      ["TETHR_MEMORY_FILE", "memory.json"],
      ["TETHR_GROWTH_MAP_FILE", "map.json"],
      ["TETHR_PACE_FILE", "pace.json"],
      ["TETHR_ARCHIVE_FILE", "archive.json"],
      ["TETHR_CONNECTOR_CHANGES_FILE", "changes.json"],
      ["TETHR_LOGINS_FILE", "logins.json"],
    ] as const) {
      process.env[key] = path.join(dir, name);
    }
    process.env.TETHR_LOGINS_DIR = path.join(dir, "logins");
    process.env.TETHR_ASSISTANT_HOME = path.join(dir, "home");
    process.env.TETHR_WORKSPACE_DIR = path.join(dir, "workspace");
    process.env.TETHR_MEMORY_DIR = path.join(dir, "memory");
    for (const k of ["ANTHROPIC_API_KEY", "SLACK_BOT_TOKEN", "TETHR_COMPANY_API_KEY", "TETHR_ASSISTANT_BILLING", "TETHR_CHILD_ENV_KEEP"]) delete process.env[k];
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-tethr-security-brains-");
    db = createDb(tempDb.connectionString);
    companyId = (await seedTethrCore(db)).companyId;
    initTethrAdapter(db);
    setLimitSlackPosterForTests(async (note) => void slackNotes.push(note));
    [mark] = await db.insert(tethrMembers).values({ companyId, name: "Mark Karam", position: "founder", title: "Founder", role: "admin", userId: "u-mark", slackUserId: "UMARK0001" }).returning();
    [alec] = await db.insert(tethrMembers).values({ companyId, name: "Alec Rivera", position: "coo", title: "COO", role: "member", userId: "u-alec" }).returning();
    [bea] = await db.insert(tethrMembers).values({ companyId, name: "Bea Lind", position: "growth", title: "Growth", role: "member", userId: "u-bea" }).returning();
    const now = new Date();
    for (const m of [mark, alec, bea]) {
      await db.insert(authUsers).values({ id: m.userId!, name: m.name, email: `${m.userId}@example.test`, emailVerified: false, createdAt: now, updatedAt: now });
      await db.insert(companyMemberships).values({ companyId, principalType: "user", principalId: m.userId!, status: "active", membershipRole: "operator" });
    }
    apps = { mark: appFor(session("u-mark", "owner")), alec: appFor(session("u-alec", "operator")), bea: appFor(session("u-bea", "operator")), agent: appFor({ type: "agent", agentId: "00000000-0000-4000-8000-000000000001", companyId }) };
  }, 60_000);

  afterAll(async () => {
    await settleBackgroundRuns(db);
    setLimitSlackPosterForTests(null);
    setAuthStatusRunnerForTests(null);
    setAssistantRunnerForTests(null);
    resetAssistantRunnerForTests();
    for (const k of ["TETHR_COMPANY_API_KEY", "TETHR_LOGINS_FILE", "TETHR_LOGINS_DIR"]) delete process.env[k];
    await tempDb?.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    resetAssistantRunnerForTests();
    runner = assistantRunner(db, { execute: fakeExecute });
    setAssistantRunnerForTests(runner);
    calls.length = 0;
    slackNotes.length = 0;
    plan = () => ({});
    // Each test starts with no company key, no added login, no holds, and nothing spent.
    delete process.env.TETHR_COMPANY_API_KEY;
    for (const name of fs.readdirSync(dir)) if (name.startsWith("logins.json")) fs.rmSync(path.join(dir, name), { force: true });
    await db.update(tethrRouteRuns).set({ runMeta: null }).where(eq(tethrRouteRuns.companyId, companyId));
    await db.delete(tethrNotifications).where(eq(tethrNotifications.companyId, companyId));
  });

  describe("B1: only the CLI's own words can put a brain on hold", () => {
    const QUOTED = [
      "Search is paused for today. You've reached your Google Ads daily budget limit, and it resets Dec 1.",
      "The page says: You've hit your weekly limit · resets Nov 12 at 9am. I'll keep trying.",
      'From the email: "usage limit reached". Nothing else to report.',
      "Stripe replied that your credit balance is too low to run this.",
    ];

    it("a turn that failed for another reason is never held for what the model wrote", async () => {
      for (const [i, words] of QUOTED.entries()) {
        // The model quoted limit wording (a web page, an email, a report), then the turn ran out of steps.
        plan = () => ({ say: words, tool: true, outOfSteps: true });
        const failed = await say(mark, thread(`quoted-${i}`), "Carry on with the checks");
        expect(failed.row.status, words).toBe("failed");
        expect(failed.meta, words).not.toHaveProperty("limit");
        expect(activeHolds(companyId), words).toEqual([]);
      }
      // The same when the model's answer was the result and only the process exited badly:
      // the adapter's error line quotes that answer, and it is still the model's.
      plan = () => ({ say: SESSION_LIMIT, badExitAfterAnswer: true });
      const quoted = await say(mark, thread("quoted-exit"), "What does the page say?");
      expect(quoted.row.status).toBe("failed");
      expect(quoted.meta).not.toHaveProperty("limit");
      expect(activeHolds(companyId)).toEqual([]);
      // Nothing was held, so the next message runs.
      plan = () => ({});
      expect((await say(mark, thread("quoted-exit"), "And now?")).row).toMatchObject({ status: "done", resultText: "Done." });
      // Sign-in wording the model quoted doesn't mark a login signed out either.
      const alecLogin = await loginFor(alec, "Alec");
      plan = () => ({ say: "The docs page says: Invalid API key · Please run /login", tool: true, outOfSteps: true });
      const quotedAuth = await say(alec, thread("quoted-auth"), "Read the setup page");
      expect(quotedAuth.meta).not.toHaveProperty("signIn");
      expect(getLogin(companyId, alecLogin.id)!.status).toBeNull();
    });

    it("still holds the brain when the CLI itself says the limit, and never for longer than eight days", async () => {
      // The CLI's own sentence, as the error result's text, after the model had written something else.
      plan = () => ({ say: "Looking at the numbers now.", cliError: SESSION_LIMIT });
      const hit = await say(mark, thread("real-limit"), "Plan the week");
      expect(hit.row).toMatchObject({ status: "failed", error: expect.stringMatching(/^This computer's login is out of usage until .+ \(its session limit\)\.$/) });
      expect(hit.meta!.limit).toMatchObject({ kind: "session", brain: "This computer's login" });
      expect(holdOn(companyId, MAC_BRAIN)).toMatchObject({ kind: "session" });
      // A date that already passed would roll to next year: the hold rests the short default instead.
      fs.rmSync(process.env.TETHR_LOGINS_FILE!, { force: true });
      const twoDaysAgo = new Date(Date.now() - 2 * DAY).toLocaleDateString("en-US", { month: "short", day: "numeric" });
      plan = () => ({ cliError: `You've hit your weekly limit · resets ${twoDaysAgo} at 9am` });
      const before = Date.now();
      await say(mark, thread("real-limit-past"), "Plan the month");
      const hold = holdOn(companyId, MAC_BRAIN)!;
      expect(hold.kind).toBe("weekly");
      expect(new Date(hold.until).getTime() - before).toBeLessThanOrEqual(8 * DAY + 60_000);
      expect(new Date(hold.until).getTime() - before).toBeLessThanOrEqual(6 * HOUR + 60_000);
    });
  });

  describe("B5: a turn's Claude process gets the server's other settings empty", () => {
    const PLANTED = {
      DATABASE_MIGRATION_URL: "postgres://u:p@h/db",
      DISCORD_WEBHOOK_URL: "https://discord.example/api/webhooks/1/abc",
      NGROK_AUTHTOKEN: "2abc-ngrok",
      VENDOR_APIKEY: "vendor-key",
    };

    it("reaches the fake Claude with each planted setting empty, and the system's own kept", async () => {
      Object.assign(process.env, PLANTED);
      try {
        const ran = await say(mark, thread("env"), "Hello");
        const child = { ...process.env, ...envOf(ran.ctx!) };
        for (const name of Object.keys(PLANTED)) expect(child[name], name).toBe("");
        expect(child.PATH).toBe(process.env.PATH);
        expect(child.HOME).toBe(process.env.HOME);
        expect(child.TETHR_HOOK_TOKEN).toBeTruthy();
      } finally {
        for (const name of Object.keys(PLANTED)) delete process.env[name];
      }
    });
  });

  describe("B3: this computer's login stays its owner's once brains were set up", () => {
    it("runs everyone on this computer's login before anything is set up (32.2)", async () => {
      expect(folderOf((await say(bea, thread("b3-before"), "Hello")).ctx!)).toBeNull();
      expect((await say(alec, thread("b3-before-alec"), "Hello")).row.status).toBe("done");
    });

    it("never puts a member back on it when they unlink their own login, or the key goes away", async () => {
      const alecLogin = await loginFor(alec, "Alec");
      expect(folderOf((await say(alec, thread("b3-alec"), "On my own login")).ctx!)).toBe(alecLogin.configDir);
      await removeLogin(companyId, alecLogin.id);
      // Unlinked: nothing of his own, and this computer's login is the first admin's.
      for (const who of [alec, bea]) {
        const refused = await say(who, thread(`b3-after-${who.name}`), "And now?");
        expect(refused.ran, who.name).toHaveLength(0);
        expect(refused.row, who.name).toMatchObject({ status: "failed", error: NO_BRAIN_MESSAGE });
      }
      // The first admin still runs there.
      expect(folderOf((await say(mark, thread("b3-mark"), "Still fine?")).ctx!)).toBeNull();

      // The same once a company key was found and then removed.
      fs.rmSync(process.env.TETHR_LOGINS_FILE!, { force: true });
      process.env.TETHR_COMPANY_API_KEY = COMPANY_KEY;
      expect((await say(mark, thread("b3-key"), "With a key")).row.status).toBe("done");
      delete process.env.TETHR_COMPANY_API_KEY;
      const afterKey = await say(bea, thread("b3-key-bea"), "Hello?");
      expect(afterKey.ran).toHaveLength(0);
      expect(afterKey.row.error).toBe(NO_BRAIN_MESSAGE);
    });

    it("refuses a person's message plainly while the logins store couldn't be read", async () => {
      fs.writeFileSync(process.env.TETHR_LOGINS_FILE!, "{ not json");
      const refused = await say(mark, thread("b3-lost"), "Anyone there?");
      expect(refused.ran).toHaveLength(0);
      expect(refused.row).toMatchObject({ status: "failed", error: LOGINS_LOST_MESSAGE });
      expect(refused.meta).not.toHaveProperty("signIn");
      // An admin looked and said to carry on.
      expect(clearStoreLoss(loginsStore.ref, companyId)).toBe(true);
      expect((await say(mark, thread("b3-lost"), "And now?")).row.status).toBe("done");
    });
  });

  describe("B4: a person's message on the company key follows the chat rules in an agent's chat too", () => {
    it("refuses it when people's messages may not use the key, and counts it toward their share", async () => {
      process.env.TETHR_COMPANY_API_KEY = COMPANY_KEY;
      await settings({ runsOn: { agents: KEY_BRAIN } });
      const scout = await newAgent("Key Helper", ["Tethr tools"]);
      // Agents' own work runs on the key; Alec's message there may not.
      const refused = await say(alec, scout.threadId, "Look this up");
      expect(refused.ran).toHaveLength(0);
      expect(refused.row).toMatchObject({ status: "failed", error: KEY_NOT_FOR_PEOPLE_MESSAGE });

      // Allowed, with a $1 share: his own chat and the agent's chat add up.
      await settings({ keyForChats: true, personMonthlyCapUsd: 1 });
      plan = () => ({ costUsd: 0.7 });
      const own = await say(alec, thread("b4-own"), "One");
      expect(onKey(own.ctx!)).toBe(true);
      const inAgentChat = await say(alec, scout.threadId, "Two");
      expect(onKey(inAgentChat.ctx!)).toBe(true);
      const capped = await say(alec, scout.threadId, "Three");
      expect(capped.ran).toHaveLength(0);
      expect(capped.meta!.limit).toMatchObject({ kind: "key_budget", personal: true });
      // The agent's own work isn't a person's: it still runs.
      plan = () => ({});
      const work = await turn(() => runner.send({ companyId, threadId: scout.threadId, text: "Scheduled check", kind: "system" }));
      expect(work.row.status).toBe("done");
      expect(onKey(work.ctx!)).toBe(true);
    });
  });

  describe("B2, Q6, L1: every way of sending a message again runs it as its sender, once", () => {
    const rowOf = async (id: string) => (await db.select().from(tethrRouteRuns).where(eq(tethrRouteRuns.id, id)))[0]!;

    it("Send again after a restart runs as the person who sent it, not the admin who tapped, and only once", async () => {
      const side = thread("b2-shared");
      await addSideChat(companyId, side, "Launch plan", alec.id);
      await setSideChatShared(companyId, side, true);
      const [cutOff] = await db
        .insert(tethrRouteRuns)
        .values({ companyId, requestText: "plan the launch", invocationSource: "chat", threadId: side, status: "failed", error: TURN_CUT_OFF_ERROR, requestedByUserId: "u-alec", requestedByMemberId: alec.id })
        .returning();
      // Another member who may write in the chat still isn't its sender.
      expect((await api("bea").post(url(`/chat-turns/${cutOff!.id}/resend`)).expect(403)).body.error).toBe("Only the person who sent this message, or an admin, can send it again.");
      const sent = (await api("mark").post(url(`/chat-turns/${cutOff!.id}/resend`)).expect(202)).body as { routeRunId: string };
      const again = await waitDone(sent.routeRunId);
      expect(again).toMatchObject({ status: "done", requestText: "plan the launch", requestedByUserId: "u-alec", requestedByMemberId: alec.id });
      expect((again.runMeta as TethrRunMeta).from).toEqual({ memberId: alec.id, name: alec.name });
      expect((await rowOf(cutOff!.id)).error).toBe(TURN_RESENT_ERROR);
      // A second tap: plainly already sent.
      expect((await api("mark").post(url(`/chat-turns/${cutOff!.id}/resend`)).expect(409)).body.error).toBe(ALREADY_SENT_AGAIN);
    });

    it("the limit card's buttons send once however often they are tapped, and Try now clears the hold first", async () => {
      const alecLogin = await loginFor(alec, "Alec");
      const own: Brain = { kind: "login", loginId: alecLogin.id };
      plan = (ctx) => (folderOf(ctx) ? { cliError: SESSION_LIMIT } : {});
      const hit = await say(alec, thread("q6-alec"), "Plan the week");
      expect(hit.meta!.limit).toMatchObject({ kind: "session", brain: "Alec" });
      expect(holdOn(companyId, own)).not.toBeNull();

      // Nobody else may tap it (it is Alec's own chat), and the agent's key never.
      await api("bea").post(url(`/chat-turns/${hit.row.id}/try-now`)).expect(403);
      await api("agent").post(url(`/chat-turns/${hit.row.id}/try-now`)).expect(403);
      expect(holdOn(companyId, own)).not.toBeNull();

      // Try now: the hold ends, and the message runs once more on his own login, as him.
      plan = () => ({});
      const taps = await Promise.all([api("alec").post(url(`/chat-turns/${hit.row.id}/try-now`)), api("alec").post(url(`/chat-turns/${hit.row.id}/try-now`))]);
      expect(taps.map((t) => t.status).sort()).toEqual([202, 409]);
      const sent = taps.find((t) => t.status === 202)!.body as { routeRunId: string };
      const again = await waitDone(sent.routeRunId);
      expect(again).toMatchObject({ status: "done", requestText: "Plan the week", requestedByMemberId: alec.id });
      expect((await rowOf(hit.row.id)).runMeta).toMatchObject({ sentAgain: expect.any(String) });
      // However often it is tapped after that: already sent.
      expect((await api("alec").post(url(`/chat-turns/${hit.row.id}/retry`)).send({}).expect(409)).body.error).toBe(ALREADY_SENT_AGAIN);
      expect((await api("alec").post(url(`/chat-turns/${hit.row.id}/try-now`)).expect(409)).body.error).toBe(ALREADY_SENT_AGAIN);
      expect(calls.filter((c) => c.runId !== hit.row.id && c.context.tethrPrompt && String(c.context.tethrPrompt).includes("Plan the week"))).toHaveLength(1);
    });

    it("Check on a login that answers signed in clears its holds", async () => {
      const alecLogin = await loginFor(alec, "Alec");
      const own: Brain = { kind: "login", loginId: alecLogin.id };
      await recordHold(companyId, own, { kind: "weekly", resetsAt: new Date(Date.now() + 3 * DAY).toISOString() });
      setAuthStatusRunnerForTests(async () => JSON.stringify({ loggedIn: false }));
      await api("alec").post(url(`/logins/${alecLogin.id}/check`)).expect(200);
      expect(holdOn(companyId, own)).not.toBeNull();
      setAuthStatusRunnerForTests(async () => JSON.stringify({ loggedIn: true, email: "alec@example.test" }));
      await api("alec").post(url(`/logins/${alecLogin.id}/check`)).expect(200);
      expect(holdOn(companyId, own)).toBeNull();
      setAuthStatusRunnerForTests(null);
    });
  });

  describe("Q4: a follow-up tethr started that met a hold runs by itself once there is room", () => {
    const runsOf = async (threadId: string, text: string) =>
      db.select().from(tethrRouteRuns).where(and(eq(tethrRouteRuns.threadId, threadId), eq(tethrRouteRuns.requestText, text)));

    it("says so, is sent again once when the hold lifts, and its canned line is never in a recap", async () => {
      const chat = thread("q4-wake");
      await recordHold(companyId, MAC_BRAIN, { kind: "session", resetsAt: new Date(Date.now() + HOUR).toISOString() });
      const held = await turn(() => runner.send({ companyId, threadId: chat, kind: "system", text: "Approved: send the weekly report" }));
      expect(held.ran).toHaveLength(0);
      expect(held.row).toMatchObject({ status: "done", llmProvider: HOLD_PROVIDER });
      expect(held.row.resultText).toMatch(/\(its session limit\)\. This didn't run yet; it runs by itself once there is room\.$/);
      expect(held.meta!.limit).toMatchObject({ runsWhenFree: true });

      // The reset: the follow-up runs, once, and the canned line isn't replayed as what tethr said.
      expect(await liftHolds(db, new Date(Date.now() + 2 * HOUR))).toBe(1);
      const again = await waitFor(async () => (await runsOf(chat, "Approved: send the weekly report")).find((r) => r.id !== held.row.id && r.status === "done"));
      const prompt = String(calls.find((c) => c.runId === again.id)!.context.tethrPrompt);
      expect(prompt).not.toMatch(/is out of usage until|This didn't run/);
      await startWaitingWork(db, companyId);
      expect(await runsOf(chat, "Approved: send the weekly report")).toHaveLength(2);
    });

    it("isn't sent again when a person wrote in that chat since: their message carried it", async () => {
      const chat = thread("q4-person");
      await recordHold(companyId, MAC_BRAIN, { kind: "session", resetsAt: new Date(Date.now() + HOUR).toISOString() });
      await turn(() => runner.send({ companyId, threadId: chat, kind: "system", text: "Approved: post the update" }));
      fs.rmSync(process.env.TETHR_LOGINS_FILE!, { force: true });
      expect((await say(mark, chat, "Carry on")).row.status).toBe("done");
      await startWaitingWork(db, companyId);
      expect(await runsOf(chat, "Approved: post the update")).toHaveLength(1);
    });
  });

  describe("Q5: work that waited on a hold starts, whatever this process saw", () => {
    const issueOf = async (id: string) => (await db.select().from(issues).where(eq(issues.id, id)))[0]!;
    const holdAnHour = () => recordHold(companyId, MAC_BRAIN, { kind: "session", resetsAt: new Date(Date.now() + HOUR).toISOString() });

    it("leaves another brain's expired hold for the watch, which says so", async () => {
      const alecLogin = await loginFor(alec, "Alec");
      await recordHold(companyId, MAC_BRAIN, { kind: "session", resetsAt: new Date(Date.now() - HOUR).toISOString() }, new Date(Date.now() - 2 * HOUR));
      await recordHold(companyId, { kind: "login", loginId: alecLogin.id }, { kind: "session", resetsAt: new Date(Date.now() + HOUR).toISOString() });
      expect(await liftHolds(db)).toBe(1);
      expect(await bells()).toContain("This computer's login has room again");
    });

    it("starts a held task at boot after its hold ended while the server was off, and when a new month began across a restart", async () => {
      const worker = await newAgent("Night Shift", ["Tethr tools"]);
      const team = teamService(db);
      await holdAnHour();
      const first = await team.assign(companyId, worker.tag, { title: "Check the numbers", brief: "Look at this week's numbers and say what moved." }, { userId: "u-mark" });
      const held = (id: string) => waitFor(async () => (await team.get(companyId, worker.tag))!.heldIssues.includes(id) && (await issueOf(id)).status === "blocked");
      await held(first.issueId);
      // The hold ended while the server was off (and its record is gone): a plain tick has nothing to lift.
      await loginsStore.update(companyId, (s) => ({ ...s, holds: [] }));
      await liftHolds(db);
      expect((await issueOf(first.issueId)).status).toBe("blocked");
      await liftHolds(db, new Date(), { boot: true });
      await waitFor(async () => (await issueOf(first.issueId)).status === "done", 60_000);

      // Held again; the month the watch last saw (kept in the logins store) was an older one.
      await holdAnHour();
      const second = await team.assign(companyId, worker.tag, { title: "Check the pages", brief: "Look at the landing pages and note what changed." }, { userId: "u-mark" });
      await held(second.issueId);
      await loginsStore.update(companyId, (s) => ({ ...s, holds: [], monthSeen: "2000-01" }));
      await liftHolds(db);
      await waitFor(async () => (await issueOf(second.issueId)).status === "done", 60_000);
    }, 120_000);
  });

  describe("B8: a stopped key turn's cost, and restart recovery", () => {
    it("records the cost of a company-key turn that timed out", async () => {
      process.env.TETHR_COMPANY_API_KEY = COMPANY_KEY;
      await settings({ runsOn: { scheduled: KEY_BRAIN } });
      plan = () => ({ timeOutAfter: { input: 40_000, output: 3_000 } });
      const timedOut = await turn(() => runner.send({ companyId, threadId: thread("b8-cost"), text: "Scheduled: the weekly numbers", kind: "system", job: "scheduled" }));
      expect(timedOut.row.status).toBe("failed");
      expect(onKey(timedOut.ctx!)).toBe(true);
      expect(timedOut.meta!.billedUsd).toBeGreaterThan(0);
      // The runner records the cost just after it marks the run: wait for it.
      const keyCost = async () =>
        (await db.select().from(costEvents).where(and(eq(costEvents.companyId, companyId), eq(costEvents.billingType, "api")))).find((c) => c.inputTokens === 40_000 && c.outputTokens === 3_000);
      for (let i = 0; i < 100 && !(await keyCost()); i++) await new Promise((r) => setTimeout(r, 20));
      expect((await keyCost())?.costCents).toBeGreaterThan(0);
    });

    it("never marks a turn started after boot as cut off", async () => {
      const bootAt = new Date(Date.now() - 60_000);
      const row = (text: string, at: Date) => ({ companyId, requestText: text, invocationSource: "chat", threadId: thread("b8-restart"), status: "running", requestedByMemberId: mark.id, hops: [], createdAt: at });
      const [before] = await db.insert(tethrRouteRuns).values(row("from before the restart", new Date(Date.now() - 120_000))).returning();
      const [after] = await db.insert(tethrRouteRuns).values(row("sent while boot was still going", new Date())).returning();
      const recovery = await recoverTurnsAfterRestart(db, { waitForServer: false, startedBefore: bootAt });
      expect(recovery.cutOff).toEqual([before!.id]);
      expect((await db.select().from(tethrRouteRuns).where(eq(tethrRouteRuns.id, after!.id)))[0]!.status).toBe("running");
      await db.update(tethrRouteRuns).set({ status: "done" }).where(eq(tethrRouteRuns.id, after!.id));
    });
  });

  describe("L2: Slack alerts are an admin's switch, off by default", () => {
    it("reads off, and only an admin turns it on", async () => {
      expect((await api("mark").get(url("/integrations")).expect(200)).body.alertsToSlack).toBe(false);
      await api("alec").put(url("/integrations")).send({ alertsToSlack: true }).expect(403);
      expect((await api("mark").get(url("/integrations")).expect(200)).body.alertsToSlack).toBe(false);
      await api("mark").put(url("/integrations")).send({ alertsToSlack: true }).expect(200);
      expect((await api("alec").get(url("/integrations")).expect(200)).body.alertsToSlack).toBe(true);
      await api("mark").put(url("/integrations")).send({ alertsToSlack: false }).expect(200);
    });
  });
});
