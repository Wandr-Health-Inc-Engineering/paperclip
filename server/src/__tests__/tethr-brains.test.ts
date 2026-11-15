import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { AdapterExecutionContext, AdapterExecutionResult } from "@paperclipai/adapter-utils";
import { authUsers, companyMemberships, costEvents, createDb, issues, tethrMembers, tethrNotifications, tethrRouteRuns } from "@paperclipai/db";
import type { TethrRunMeta } from "@paperclipai/shared";
import { initTethrAdapter } from "../tethr/adapter.ts";
import {
  agentRunsOn,
  brainsSetUp,
  companyBrain,
  HOLD_PROVIDER,
  keyMonth,
  liftHolds,
  KEY_NOT_FOR_PEOPLE_MESSAGE,
  NO_BRAIN_MESSAGE,
  personalConnectors,
  personBrains,
  resolveBrain,
  setLimitSlackPosterForTests,
  turnEnv,
  workHold,
  type BrainTurn,
  type BrainWorld,
} from "../tethr/assistant/brains.ts";
import { blankedSecrets, childMayKeep, isSecretName } from "../tethr/assistant/child-env.ts";
import {
  activeHolds,
  clearHolds,
  holdCovers,
  holdOn,
  isOnlyALimitMessage,
  limitFrom,
  limitMessage,
  parseResetTime,
  recordHold,
  slackLimitText,
  troubleFrom,
  untilWords,
  zonedTime,
} from "../tethr/assistant/limits.ts";
import {
  addLogin,
  brainFromKey,
  brainKey,
  brainSettings,
  checkLogin,
  DEFAULT_BRAIN_SETTINGS,
  getLogin,
  KEY_BRAIN,
  listLogins,
  LoginInputError,
  loginOwner,
  MAC_BRAIN,
  MAC_LOGIN_ID,
  mayManageLogin,
  parseAuthStatus,
  removeLogin,
  sanitizeBrainSettings,
  setAuthStatusRunnerForTests,
  signInCommand,
  signOutCommand,
  updateBrainSettings,
  updateLogin,
  type Brain,
  type Hold,
  type Login,
} from "../tethr/assistant/logins.ts";
import { assistantRunner, resetAssistantRunnerForTests, setAssistantRunnerForTests } from "../tethr/assistant/runner.ts";
import { runTethrTool } from "../tethr/assistant/tethr-tools.ts";
import { chatTaskResult, didNotRun } from "../tethr/assistant/turns.ts";
import { setUsageReaderForTests, usageWindows } from "../tethr/assistant/usage.ts";
import { addSideChat, getSession } from "../tethr/chats.ts";
import { claudeCheck } from "../tethr/connections.ts";
import { SECRET_READ_DENY, buildSettings } from "../tethr/assistant/gate.ts";
import { stableThreadId } from "../tethr/ids.ts";
import { planReset, transcriptDirFor } from "../tethr/reset.ts";
import { seedTethrCore } from "../tethr/seed/tethr-core.ts";
import { deliverSlackTurn, setSlackChatPosterForTests } from "../tethr/slack-chat.ts";
import { brainService, noteReport } from "../tethr/team-brain.ts";
import { validateTeamSpec } from "../tethr/team-spec.ts";
import { teamConnectorLabels, teamService } from "../tethr/team.ts";
import { updateIntegrations } from "../tethr/integrations.ts";
import { tethrRoutes } from "../routes/tethr.ts";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { settleBackgroundRuns } from "./helpers/settle-background.js";

// Phase 32: brains for a team. Which brain a turn runs on (a Claude login or the
// company's own API key), what its Claude process may see of the server's
// environment, usage limits (detected, held, switched), logins, real costs on
// the key, and the usage view. No real Claude runs here: the adapter's execute()
// and every CLI call are faked.

const ZONE = "America/New_York";
/** A Friday at 10:15 am in New York. */
const NOW = new Date("2026-11-13T15:15:00Z");

describe("what a chat turn's Claude process may see of the server", () => {
  it("names secrets by how they end and by tethr's own connections", () => {
    for (const name of ["ANTHROPIC_API_KEY", "SLACK_BOT_TOKEN", "BETTER_AUTH_SECRET", "CC_PASSWORD", "PGPASSWORD", "DATABASE_URL", "TEST_DATABASE_URL", "GOOGLE_ADS_CUSTOMER_ID", "TYPESAFE_API_URL", "POSTHOG_HOST", "STRIPE_ACCOUNT", "SLACK_SCOUT_CHANNEL", "TETHR_COMPANY_API_KEY", "TETHR_GDRIVE_SA_KEY_PATH", "AWS_SESSION_TOKEN", "GOOGLE_APPLICATION_CREDENTIALS"]) {
      expect(isSecretName(name), name).toBe(true);
    }
    for (const name of ["PATH", "HOME", "TETHR_HOOK_URL", "TETHR_CLAUDE_CODE_BIN", "NODE_ENV", "CLAUDE_CONFIG_DIR", "MCP_CONNECTION_NONBLOCKING", "TETHR_MIRROR_DIR", "KEYBOARD_LAYOUT"]) {
      expect(isSecretName(name), name).toBe(false);
    }
  });

  it("blanks every secret the server holds, and nothing else", () => {
    const server = { PATH: "/usr/bin", SLACK_BOT_TOKEN: "xoxb-1", DATABASE_URL: "postgres://u:p@h/db", VENDOR_SECRET: "s", EMPTY_TOKEN: "", HOME: "/Users/someone" };
    expect(blankedSecrets(server)).toEqual({ SLACK_BOT_TOKEN: "", DATABASE_URL: "", VENDOR_SECRET: "" });
    // An operator can pass a name through (a cloud provider's own sign-in, say).
    expect(blankedSecrets({ ...server, TETHR_CHILD_ENV_KEEP: "VENDOR_SECRET, PATH" })).toEqual({ SLACK_BOT_TOKEN: "", DATABASE_URL: "" });
  });
});

describe("a usage limit, read from a finished turn", () => {
  const opts = { timeZone: ZONE, now: NOW };
  const at = (hour: number, minute: number, day = 13) => zonedTime(ZONE, 2026, 11, day, hour, minute).toISOString();

  it("knows today's wording, with the reset time in the setup time zone", () => {
    expect(limitFrom(null, "You've hit your session limit · resets 3:45pm", [], opts)).toEqual({ kind: "session", resetsAt: at(15, 45) });
    // Monday 12:00 am is the coming Monday (the 16th).
    expect(limitFrom(null, "You've hit your weekly limit · resets Mon 12:00am", [], opts)).toEqual({ kind: "weekly", resetsAt: at(0, 0, 16) });
    // A typographic apostrophe, other separators and other time zones read the same.
    expect(limitFrom(null, "You’ve hit your session limit ∙ resets 9am", [], opts)).toEqual({ kind: "session", resetsAt: at(9, 0, 14) });
    expect(limitFrom(null, "You've hit your session limit · resets 3:45pm", [], { timeZone: "America/Los_Angeles", now: NOW })?.resetsAt).toBe(zonedTime("America/Los_Angeles", 2026, 11, 13, 15, 45).toISOString());
    // A zone in the message wins over the setup one.
    expect(limitFrom(null, "You've hit your session limit · resets 8pm (UTC)", [], opts)?.resetsAt).toBe("2026-11-13T20:00:00.000Z");
    // The wording the CLI really printed (seen 2026-11-12): a named window, and the zone in brackets.
    expect(limitFrom(null, "You've hit your 5-hour limit · resets 11:50pm (America/Los_Angeles)", [], opts)).toEqual({
      kind: "session",
      resetsAt: zonedTime("America/Los_Angeles", 2026, 11, 13, 23, 50).toISOString(),
    });
  });

  it("knows the per-model variants", () => {
    expect(limitFrom(null, "You've hit your Opus limit · resets Mon 12:00am", [], opts)).toEqual({ kind: "model", model: "opus", resetsAt: at(0, 0, 16) });
    expect(limitFrom(null, "You've hit your weekly Opus limit · resets Nov 18 at 9am", [], opts)).toEqual({ kind: "model", model: "opus", resetsAt: at(9, 0, 18) });
    expect(limitFrom(null, "You've reached your usage limit for Sonnet. It resets in 3 hours.", [], opts)).toEqual({ kind: "model", model: "sonnet", resetsAt: new Date(NOW.getTime() + 3 * 3_600_000).toISOString() });
    expect(limitFrom(null, "Opus weekly limit reached ∙ resets Mon 12am", [], opts)).toMatchObject({ kind: "model", model: "opus" });
  });

  it("knows the earlier wordings", () => {
    expect(limitFrom(null, "Claude usage limit reached. Your limit will reset at 3pm (America/New_York).", [], opts)).toEqual({ kind: "session", resetsAt: at(15, 0) });
    expect(limitFrom(null, "5-hour limit reached ∙ resets 1pm", [], opts)).toEqual({ kind: "session", resetsAt: at(13, 0) });
    expect(limitFrom(null, "Weekly limit reached ∙ resets Mon 12am", [], opts)).toEqual({ kind: "weekly", resetsAt: at(0, 0, 16) });
    expect(limitFrom(null, "You're out of extra usage · resets 4:30pm", [], opts)).toEqual({ kind: "session", resetsAt: at(16, 30) });
    // The oldest form carries the reset as seconds since 1970.
    const epoch = Math.floor(new Date("2026-11-13T19:00:00Z").getTime() / 1000);
    expect(limitFrom(null, `Claude AI usage limit reached|${epoch}`, [], opts)).toEqual({ kind: "session", resetsAt: "2026-11-13T19:00:00.000Z" });
  });

  it("reads the adapter's error message and retry time, and the stream's limit events", () => {
    // The message can be in the adapter's error instead of the turn's text.
    expect(limitFrom({ errorMessage: "Claude run failed: subtype=success: You've hit your session limit · resets 3:45pm" }, "", [], opts)).toEqual({ kind: "session", resetsAt: at(15, 45) });
    // No time in the words: the adapter's own retry time is used.
    expect(limitFrom({ errorCode: "claude_transient_upstream", retryNotBefore: "2026-11-13T21:00:00.000Z" }, "Usage limit reached.", [], opts)).toEqual({ kind: "session", resetsAt: "2026-11-13T21:00:00.000Z" });
    // A refused limit event names the window and its reset.
    const event = (type: string, status = "rejected") => ({ type: "rate_limit_event", rate_limit_info: { status, rateLimitType: type, resetsAt: Math.floor(new Date("2026-11-16T05:00:00Z").getTime() / 1000) } });
    expect(limitFrom(null, "", [event("seven_day")], opts)).toEqual({ kind: "weekly", resetsAt: "2026-11-16T05:00:00.000Z" });
    expect(limitFrom(null, "", [event("seven_day_opus")], opts)).toEqual({ kind: "model", model: "opus", resetsAt: "2026-11-16T05:00:00.000Z" });
    expect(limitFrom(null, "", [event("five_hour", "allowed_warning")], opts)).toBeNull();
    // Nothing named a time: the limit is known, its reset isn't.
    expect(limitFrom(null, "You've hit your session limit", [], opts)).toEqual({ kind: "session", resetsAt: null });
  });

  it("knows an API key that is out of room, and tells a busy service from a limit", () => {
    expect(limitFrom(null, "Credit balance is too low to access the Anthropic API.", [], opts)).toEqual({ kind: "key_budget", resetsAt: null });
    expect(limitFrom(null, "You have reached your specified workspace API usage limits. You will regain access on 2026-12-01 at 00:00 UTC.", [], opts)).toEqual({ kind: "key_budget", resetsAt: "2026-12-01T00:00:00.000Z" });
    for (const passing of ["API Error: 529 overloaded_error", "rate_limit_error: too many requests", "Service temporarily unavailable, try again later", "The plan resets next month."]) {
      expect(limitFrom({ errorCode: "claude_transient_upstream" }, passing, [], opts), passing).toBeNull();
    }
    expect(isOnlyALimitMessage("You've hit your session limit · resets 3:45pm")).toBe(true);
    // An answer that talks about limits isn't one.
    expect(isOnlyALimitMessage(`Here is the plan. ${"It covers what happens when you've hit your weekly limit and how the reset works. ".repeat(4)}`)).toBe(false);
    expect(isOnlyALimitMessage("All done.")).toBe(false);
  });

  it("reads reset times, and words them for a sentence", () => {
    expect(parseResetTime("resets 3:45pm", opts)?.toISOString()).toBe(at(15, 45));
    // Already past today: tomorrow.
    expect(parseResetTime("resets 9:30 a.m.", opts)?.toISOString()).toBe(at(9, 30, 14));
    expect(parseResetTime("resets 15:45", opts)?.toISOString()).toBe(at(15, 45));
    expect(parseResetTime("resets Friday 8pm", opts)?.toISOString()).toBe(at(20, 0));
    expect(parseResetTime("resets in 20 minutes", opts)?.toISOString()).toBe(new Date(NOW.getTime() + 20 * 60_000).toISOString());
    // A month is not a Monday, and words with no time name none.
    expect(parseResetTime("resets next month", opts)).toBeNull();
    expect(untilWords(at(15, 45), ZONE, NOW)).toBe("3:45 pm");
    expect(untilWords(at(0, 0, 16), ZONE, NOW)).toBe("Mon 12:00 am");
    expect(untilWords(zonedTime(ZONE, 2026, 12, 1).toISOString(), ZONE, NOW)).toBe("Dec 1");
    const hold: Hold = { brain: "login:mac", kind: "session", since: NOW.toISOString(), until: at(15, 45) };
    expect(limitMessage("Team", hold, ZONE, NOW)).toBe("Team is out of usage until 3:45 pm (its session limit).");
    expect(limitMessage("Team", { ...hold, kind: "model", model: "opus" }, ZONE, NOW)).toBe("Team is out of usage until 3:45 pm (its weekly limit for Opus).");
    expect(slackLimitText(at(15, 45), ZONE, NOW)).toBe("Claude is out of usage until 3:45 pm.");
  });

  it("tells an expired sign-in and a missing CLI from a limit", () => {
    expect(troubleFrom({ errorCode: "claude_auth_required" }, null, "")).toBe("auth");
    expect(troubleFrom({ errorMessage: "Invalid API key · Please run /login" }, null, "")).toBe("auth");
    expect(troubleFrom(null, 'Command not found in PATH: "claude"', "")).toBe("missing");
    expect(troubleFrom(null, "spawn claude ENOENT", "")).toBe("missing");
    expect(troubleFrom({ errorMessage: "Claude exited with code 1" }, null, "Something else went wrong.")).toBeNull();
  });

  it("holds only the model that ran out", () => {
    const opus: Hold = { brain: "login:mac", kind: "model", model: "opus", since: NOW.toISOString(), until: at(15, 45) };
    expect(holdCovers(opus, "opus")).toBe(true);
    expect(holdCovers(opus, "claude-opus-5-5[1m]")).toBe(true);
    expect(holdCovers(opus, "sonnet")).toBe(false);
    expect(holdCovers({ ...opus, kind: "weekly", model: undefined }, "sonnet")).toBe(true);
  });
});

describe("which brain a turn runs on: the rules", () => {
  const login = (id: string, memberId: string | null, label = id): Login => ({ id, label, configDir: id === MAC_LOGIN_ID ? null : `/logins/claude-${id}`, memberId, status: null, createdAt: null });
  const mac = login(MAC_LOGIN_ID, null, "This computer's login");
  const hold = (brain: Brain): Hold => ({ brain: brainKey(brain), kind: "session", since: NOW.toISOString(), until: "2026-11-13T20:45:00.000Z" });
  const world = (over: Partial<BrainWorld> & { held?: Brain[] } = {}): BrainWorld => ({
    logins: [mac],
    settings: { ...DEFAULT_BRAIN_SETTINGS },
    keySet: false,
    firstAdminId: "admin",
    holdOf: (brain) => ((over.held ?? []).some((h) => brainKey(h) === brainKey(brain)) ? hold(brain) : null),
    overPersonCap: false,
    monthEnds: "2026-12-01T05:00:00.000Z",
    ...over,
  });
  const chat = (memberId: string | null): BrainTurn => ({ job: "chat", personTurn: true, senderMemberId: memberId, agent: null, sessionBrain: null });
  const own: Brain = { kind: "login", loginId: "a1" };

  it("runs a single-user install on this Mac's login, as before", () => {
    expect(resolveBrain(chat("admin"), world())).toEqual({ ok: true, brain: MAC_BRAIN, passedOver: null, staysOn: null });
    // Before setup made anyone: the person running the install.
    expect(resolveBrain(chat(null), world({ firstAdminId: null }))).toMatchObject({ ok: true, brain: MAC_BRAIN });
    // Every kind of company work too.
    for (const job of ["agents", "scheduled", "quick", "study_plan", "study_research", "study_apply"] as const) {
      expect(resolveBrain({ job, personTurn: false, senderMemberId: null, agent: null, sessionBrain: null }, world())).toMatchObject({ ok: true, brain: MAC_BRAIN });
    }
  });

  it("runs a person's own chat on their own login, then this Mac's when it is theirs, then the company key", () => {
    const both = world({ logins: [mac, login("a1", "alec"), login("b1", "bea")] });
    expect(resolveBrain(chat("alec"), both)).toMatchObject({ ok: true, brain: own, passedOver: null });
    expect(personBrains(both, "alec")).toEqual([own]);
    // The admin with a login of their own: it comes first, this Mac's after.
    expect(personBrains(world({ logins: [mac, login("m1", "admin")] }), "admin")).toEqual([{ kind: "login", loginId: "m1" }, MAC_BRAIN]);
    // This computer's login can be named as someone else's.
    expect(personBrains(world({ logins: [login(MAC_LOGIN_ID, "bea")] }), "bea")).toEqual([MAC_BRAIN]);
    expect(personBrains(world({ logins: [login(MAC_LOGIN_ID, "bea")] }), "admin")).toEqual([]);
    // No login of their own: the company key, only when it is set and an admin allows chats on it.
    const allowed = world({ keySet: true, settings: { ...DEFAULT_BRAIN_SETTINGS, keyForChats: true } });
    expect(resolveBrain(chat("bea"), allowed)).toMatchObject({ ok: true, brain: KEY_BRAIN });
    expect(resolveBrain(chat("bea"), world({ keySet: true }))).toEqual({ ok: false, reason: "none", message: NO_BRAIN_MESSAGE });
    // Someone else has a login, she has none, and there is no key: refused too.
    expect(resolveBrain(chat("bea"), world({ logins: [mac, login("a1", "alec")], settings: { ...DEFAULT_BRAIN_SETTINGS, keyForChats: true } }))).toEqual({ ok: false, reason: "none", message: NO_BRAIN_MESSAGE });
    expect(NO_BRAIN_MESSAGE).toMatch(/Ask an admin to set up a company key, or link your own Claude login/);
    // Until anyone sets up a key or a login, everyone's chat runs on this Mac's login, as before.
    expect(brainsSetUp(world())).toBe(false);
    expect(resolveBrain(chat("bea"), world())).toMatchObject({ ok: true, brain: MAC_BRAIN });
    expect(resolveBrain(chat("bea"), world({ settings: { ...DEFAULT_BRAIN_SETTINGS, keyForChats: true } }))).toMatchObject({ ok: true, brain: MAC_BRAIN });
    expect(brainsSetUp(world({ keySet: true }))).toBe(true);
    expect(brainsSetUp(world({ logins: [mac, login("a1", "alec")] }))).toBe(true);
    expect(brainsSetUp(world({ logins: [login(MAC_LOGIN_ID, "bea")] }))).toBe(true);
  });

  it("passes over a brain that is out for the next one a person may use, and stops when all are out", () => {
    const settings = { ...DEFAULT_BRAIN_SETTINGS, keyForChats: true };
    const w = (held: Brain[], over: Partial<BrainWorld> = {}) => world({ logins: [mac, login("a1", "alec")], keySet: true, settings, held, ...over });
    expect(resolveBrain(chat("alec"), w([own]))).toEqual({ ok: true, brain: KEY_BRAIN, passedOver: { brain: own, hold: hold(own) }, staysOn: null });
    expect(resolveBrain(chat("alec"), w([own, KEY_BRAIN]))).toEqual({ ok: false, reason: "held", brain: own, hold: hold(own), personal: false });
    // Their month's share of the key is used: the key is passed over; alone, it is a personal limit until the month ends.
    expect(resolveBrain(chat("alec"), w([], { overPersonCap: true }))).toMatchObject({ ok: true, brain: own });
    expect(resolveBrain(chat("bea"), w([], { overPersonCap: true }))).toMatchObject({ ok: false, reason: "held", brain: KEY_BRAIN, personal: true, hold: { kind: "key_budget", until: "2026-12-01T05:00:00.000Z" } });
  });

  it("runs company work where an admin put it, and never moves it by itself when that brain is out", () => {
    const settings = { ...DEFAULT_BRAIN_SETTINGS, runsOn: { agents: KEY_BRAIN, scheduled: { kind: "login", loginId: "t1" } as Brain } };
    const w = world({ logins: [mac, login("t1", null, "Team")], keySet: true, settings });
    const work = (job: BrainTurn["job"], agent: BrainTurn["agent"] = null): BrainTurn => ({ job, personTurn: false, senderMemberId: null, agent, sessionBrain: null });
    expect(resolveBrain(work("agents", { tag: "@scout", connectors: ["Tethr tools", "Google Ads"] }), w)).toMatchObject({ ok: true, brain: KEY_BRAIN, staysOn: null });
    expect(resolveBrain(work("scheduled"), w)).toMatchObject({ ok: true, brain: { kind: "login", loginId: "t1" } });
    // A kind with no setting stays on this Mac's login.
    expect(resolveBrain(work("quick"), w)).toMatchObject({ ok: true, brain: MAC_BRAIN });
    // A person writing in an agent's chat is the agent's work: on the key only where people's messages may use it.
    const person = { ...work("agents", { tag: "@scout", connectors: [] }), personTurn: true, senderMemberId: "bea" };
    expect(resolveBrain(person, w)).toEqual({ ok: false, reason: "none", message: KEY_NOT_FOR_PEOPLE_MESSAGE });
    expect(resolveBrain(person, { ...w, settings: { ...settings, keyForChats: true } })).toMatchObject({ ok: true, brain: KEY_BRAIN });
    // Its brain is out: held, not moved.
    expect(resolveBrain(work("scheduled"), { ...w, holdOf: (b) => (brainKey(b) === "login:t1" ? hold(b) : null) })).toMatchObject({ ok: false, reason: "held", brain: { kind: "login", loginId: "t1" } });
    // The key was removed, or the login forgotten: back to this Mac's login.
    expect(companyBrain({ ...w, keySet: false }, "agents", null)).toEqual({ brain: MAC_BRAIN, staysOn: null });
    expect(companyBrain({ ...w, logins: [mac] }, "scheduled", null)).toEqual({ brain: MAC_BRAIN, staysOn: null });
  });

  it("keeps an agent that uses a personal connector off the company key, and says why", () => {
    const w = world({ keySet: true, settings: { ...DEFAULT_BRAIN_SETTINGS, runsOn: { agents: KEY_BRAIN } } });
    expect(personalConnectors(["Stripe", "Tethr tools", "Google Ads", "Gmail"])).toEqual(["Stripe", "Gmail"]);
    expect(companyBrain(w, "agents", { tag: "@paid-ads", connectors: ["Stripe", "Tethr tools"] })).toEqual({ brain: MAC_BRAIN, staysOn: "stays on This computer's login: it uses Stripe through a person's own Claude login" });
    expect(companyBrain(w, "agents", { tag: "@mail", connectors: ["Gmail", "Google Calendar", "Slack"] }).staysOn).toBe("stays on This computer's login: it uses Gmail, Google Calendar and Slack through a person's own Claude login");
    expect(companyBrain(w, "agents", { tag: "@scout", connectors: ["Tethr tools"] })).toEqual({ brain: KEY_BRAIN, staysOn: null });
  });

  it("keeps a turn tethr starts in a person's chat on the brain that chat's conversation is on", () => {
    const w = world({ logins: [mac, login("a1", "alec")], keySet: true, settings: { ...DEFAULT_BRAIN_SETTINGS, runsOn: { scheduled: KEY_BRAIN } } });
    const system = (sessionBrain: Brain | null): BrainTurn => ({ job: "chat", personTurn: false, senderMemberId: null, agent: null, sessionBrain });
    expect(resolveBrain(system(own), w)).toMatchObject({ ok: true, brain: own });
    // No conversation yet, or one on a login that was removed: where scheduled work runs.
    expect(resolveBrain(system(null), w)).toMatchObject({ ok: true, brain: KEY_BRAIN });
    expect(resolveBrain(system({ kind: "login", loginId: "gone" }), w)).toMatchObject({ ok: true, brain: KEY_BRAIN });
  });
});

describe("logins: a folder each, one command to sign in, never a password", () => {
  const COMPANY = "11111111-1111-4111-8111-111111111111";
  let dir!: string;
  const saved: Record<string, string | undefined> = {};
  const ENV = ["TETHR_LOGINS_FILE", "TETHR_LOGINS_DIR", "CLAUDE_CONFIG_DIR", "TETHR_COMPANY_API_KEY"];

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tethr-logins-"));
    for (const k of ENV) saved[k] = process.env[k];
    process.env.TETHR_LOGINS_FILE = path.join(dir, "logins.json");
    process.env.TETHR_LOGINS_DIR = path.join(dir, "logins");
    // Stands in for the computer's own Claude folder, with one installed skill.
    process.env.CLAUDE_CONFIG_DIR = path.join(dir, "claude-home");
    fs.mkdirSync(path.join(dir, "claude-home", "skills", "paid-ads"), { recursive: true });
    delete process.env.TETHR_COMPANY_API_KEY;
  });
  afterAll(() => {
    setAuthStatusRunnerForTests(null);
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("always has this Mac's login, which has no folder of its own", () => {
    expect(listLogins(COMPANY)).toEqual([{ id: "mac", label: "This computer's login", configDir: null, memberId: null, status: null, createdAt: null }]);
    expect(signInCommand(getLogin(COMPANY, "mac")!)).toBe("claude auth login");
    // With nobody named it is the first admin's.
    expect(loginOwner(getLogin(COMPANY, "mac")!, "admin-id")).toBe("admin-id");
  });

  it("adds a login: a private folder with the skills linked in, and the command that signs it in", async () => {
    const { login, command } = await addLogin(COMPANY, { label: "  Team   account ", memberId: null });
    expect(login).toMatchObject({ label: "Team account", memberId: null, status: null });
    expect(login.configDir).toBe(path.join(dir, "logins", `claude-${login.id}`));
    expect(fs.statSync(login.configDir!).mode & 0o777).toBe(0o700);
    // The playbooks still load: the installed skills are linked, not copied.
    expect(fs.lstatSync(path.join(login.configDir!, "skills")).isSymbolicLink()).toBe(true);
    expect(fs.readdirSync(path.join(login.configDir!, "skills"))).toEqual(["paid-ads"]);
    expect(command).toBe(`CLAUDE_CONFIG_DIR="${login.configDir}" claude auth login`);
    expect(signOutCommand(login)).toBe(`CLAUDE_CONFIG_DIR="${login.configDir}" claude auth logout`);
    // A path is quoted for the shell it is pasted into.
    expect(signInCommand({ configDir: '/tmp/my "odd" $HOME/dir' })).toBe('CLAUDE_CONFIG_DIR="/tmp/my \\"odd\\" \\$HOME/dir" claude auth login');
    expect(listLogins(COMPANY).map((l) => l.label)).toEqual(["This computer's login", "Team account"]);
    await expect(addLogin(COMPANY, { label: "team ACCOUNT", memberId: null })).rejects.toThrow(/already a login called/);
    await expect(addLogin(COMPANY, { label: "   ", memberId: null })).rejects.toThrow(LoginInputError);
  });

  it("checks a sign-in through the CLI and keeps only what it reports", async () => {
    const team = listLogins(COMPANY)[1]!;
    // Under tests nothing is asked unless a test stands in for the CLI.
    expect((await checkLogin(COMPANY, team.id)).status).toBeNull();
    const asked: Array<string | null> = [];
    setAuthStatusRunnerForTests(async (configDir) => {
      asked.push(configDir);
      return JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "team@example.test", orgName: "Example Co", subscriptionType: "team", accessToken: "never-kept" });
    });
    const checked = await checkLogin(COMPANY, team.id, NOW);
    expect(asked).toEqual([team.configDir]);
    expect(checked.status).toEqual({ checkedAt: NOW.toISOString(), signedIn: true, email: "team@example.test", organization: "Example Co", plan: "team", error: null });
    expect(JSON.stringify(fs.readFileSync(process.env.TETHR_LOGINS_FILE!, "utf8"))).not.toContain("never-kept");
    // This computer's login is asked with no folder.
    setAuthStatusRunnerForTests(async () => JSON.stringify({ loggedIn: false }));
    expect((await checkLogin(COMPANY, "mac", NOW)).status).toMatchObject({ signedIn: false, email: null });
    // The CLI isn't installed.
    setAuthStatusRunnerForTests(async () => {
      throw Object.assign(new Error("spawn claude ENOENT"), { code: "ENOENT" });
    });
    expect((await checkLogin(COMPANY, "mac", NOW)).status).toMatchObject({ signedIn: false, error: expect.stringContaining("isn't installed") });
    expect(parseAuthStatus("Not logged in. Run claude auth login.", NOW)).toMatchObject({ signedIn: false });
  });

  it("says who may touch a login: its person, or an admin", () => {
    const mine = { id: "x1", memberId: "alec" };
    expect(mayManageLogin({ role: "member", memberId: "alec" }, mine, "admin")).toBe(true);
    expect(mayManageLogin({ role: "member", memberId: "bea" }, mine, "admin")).toBe(false);
    expect(mayManageLogin({ role: "admin", memberId: "admin" }, mine, "admin")).toBe(true);
    expect(mayManageLogin({ role: "viewer", memberId: "alec" }, mine, "admin")).toBe(false);
    // This computer's login belongs to the first admin unless someone else is named.
    expect(mayManageLogin({ role: "member", memberId: "alec" }, { id: "mac", memberId: null }, "admin")).toBe(false);
    expect(mayManageLogin({ role: "member", memberId: "alec" }, { id: "mac", memberId: "alec" }, "admin")).toBe(true);
  });

  it("renames and links a login, and forgets one without touching its folder", async () => {
    const team = listLogins(COMPANY)[1]!;
    expect(await updateLogin(COMPANY, team.id, { label: "Team", memberId: "22222222-2222-4222-8222-222222222222" })).toMatchObject({ label: "Team", memberId: "22222222-2222-4222-8222-222222222222" });
    expect(await updateLogin(COMPANY, "mac", { label: "Office Mac" })).toMatchObject({ id: "mac", label: "Office Mac", configDir: null });
    // Work that ran on it, and its holds, go with it.
    await updateBrainSettings(COMPANY, { runsOn: { scheduled: { kind: "login", loginId: team.id }, quick: KEY_BRAIN } });
    await recordHold(COMPANY, { kind: "login", loginId: team.id }, { kind: "session", resetsAt: null });
    const { signOut, folder } = await removeLogin(COMPANY, team.id);
    expect(signOut).toBe(`CLAUDE_CONFIG_DIR="${team.configDir}" claude auth logout`);
    expect(folder).toBe(team.configDir);
    // The folder, and whatever sign-in it holds, is still there: tethr only forgot it.
    expect(fs.existsSync(team.configDir!)).toBe(true);
    expect(listLogins(COMPANY).map((l) => l.id)).toEqual(["mac"]);
    expect(brainSettings(COMPANY).runsOn).toEqual({ quick: KEY_BRAIN });
    expect(activeHolds(COMPANY)).toEqual([]);
    await expect(removeLogin(COMPANY, "mac")).rejects.toThrow(/can't be removed/);
  });

  it("cleans the settings an admin sends", () => {
    const clean = (body: Record<string, unknown>) => sanitizeBrainSettings(COMPANY, body);
    expect(clean({ onLimit: "switch", keyForChats: true, keyMonthlyLimitUsd: "250", personMonthlyCapUsd: 20.4 })).toEqual({ onLimit: "switch", keyForChats: true, keyMonthlyLimitUsd: 250, personMonthlyCapUsd: 20 });
    expect(clean({ onLimit: "always", keyForChats: "yes", keyMonthlyLimitUsd: 0, personMonthlyCapUsd: -4 })).toEqual({});
    // A kind of work goes on the company key or a login tethr knows; anything else puts it back on this Mac's login.
    expect(clean({ runsOn: { agents: { kind: "company_key" }, scheduled: { kind: "login", loginId: "nope" }, quick: { kind: "login", loginId: "mac" }, study_plan: null, chat: { kind: "company_key" } } })).toEqual({
      runsOn: { agents: KEY_BRAIN, scheduled: null, quick: null, study_plan: null },
    });
    expect(brainFromKey("key")).toEqual(KEY_BRAIN);
    expect(brainFromKey("login:abc")).toEqual({ kind: "login", loginId: "abc" });
    expect(brainFromKey(undefined)).toBeNull();
  });

  it("gives each brain its own way in, and nothing of the server's", async () => {
    const { login } = await addLogin(COMPANY, { label: "Alec", memberId: null });
    const server = { PATH: "/usr/bin", ANTHROPIC_API_KEY: "sk-old-classic", SLACK_BOT_TOKEN: "xoxb", CLAUDE_CODE_OAUTH_TOKEN: "host-token", TETHR_COMPANY_API_KEY: "sk-company" };
    process.env.TETHR_COMPANY_API_KEY = "sk-company";
    // This computer's login: its own sign-in, the classic engine's key blanked.
    expect(turnEnv(COMPANY, MAC_BRAIN, server)).toEqual({ ANTHROPIC_API_KEY: "", SLACK_BOT_TOKEN: "", TETHR_COMPANY_API_KEY: "" });
    expect(turnEnv(COMPANY, MAC_BRAIN, { ...server, TETHR_ASSISTANT_BILLING: "api" })).toEqual({ SLACK_BOT_TOKEN: "", TETHR_COMPANY_API_KEY: "", TETHR_ASSISTANT_BILLING: "" });
    // A login with a folder: that folder, and never the host's own token.
    expect(turnEnv(COMPANY, { kind: "login", loginId: login.id }, server)).toEqual({ ANTHROPIC_API_KEY: "", SLACK_BOT_TOKEN: "", CLAUDE_CODE_OAUTH_TOKEN: "", TETHR_COMPANY_API_KEY: "", CLAUDE_CONFIG_DIR: login.configDir });
    // The company key: the key as the CLI's API key, under no other name.
    expect(turnEnv(COMPANY, KEY_BRAIN, server)).toEqual({ ANTHROPIC_API_KEY: "sk-company", SLACK_BOT_TOKEN: "", CLAUDE_CODE_OAUTH_TOKEN: "", TETHR_COMPANY_API_KEY: "" });
    delete process.env.TETHR_COMPANY_API_KEY;
  });

  it("keeps the logins folder out of every turn's reach, and counts it in a reset", async () => {
    expect(SECRET_READ_DENY).toContain("Read(~/.paperclip/**/logins/**)");
    const settings = buildSettings({ nodePath: "/usr/bin/node", hookScript: "/x/hook.mjs", deny: [] });
    expect(settings.permissions.deny).toContain(`Read(/${path.join(dir, "logins")}/**)`);
    // A chat that ran on a login left its transcript in that login's folder.
    const login = listLogins(COMPANY).find((l) => l.label === "Alec")!;
    expect(transcriptDirFor("/work/space", os.homedir(), login.configDir!)).toBe(path.join(login.configDir!, "projects", "-work-space"));
  });

  it("says in setup whether Claude is signed in", () => {
    const mac: Login = { id: "mac", label: "This computer's login", configDir: null, memberId: null, status: null, createdAt: null };
    expect(claudeCheck([mac], false)).toMatchObject({ key: "claude", ok: false, detail: "Not checked yet. Press Check" });
    const status = { checkedAt: NOW.toISOString(), signedIn: true, email: "a@example.test", organization: "Example Co", plan: "max", error: null };
    expect(claudeCheck([{ ...mac, status }], false)).toMatchObject({ ok: true, detail: "This computer's login: a@example.test, max plan" });
    expect(claudeCheck([{ ...mac, status: { ...status, signedIn: false } }], false)).toMatchObject({ ok: false, detail: "Not signed in. In a terminal on this computer, run: claude auth login" });
    // The company key alone is enough to think on.
    expect(claudeCheck([{ ...mac, status: { ...status, signedIn: false } }], true)).toMatchObject({ ok: true, detail: "The company key is set" });
  });

  it("reads a login's usage panel with the reset times in the setup time zone", () => {
    const panel = ["Settings:  Status   Config   Usage", "Current session", "█████ 42% used", "Resets 3:45pm (America/New_York)", "Current week (all models)", "██ 17% used", "Resets Mon 12:00am (America/New_York)", "Current week (Opus only)", "0% used"].join("\n");
    expect(usageWindows(panel, ZONE, NOW)).toEqual([
      { label: "Session", usedPercent: 42, resetsAt: zonedTime(ZONE, 2026, 11, 13, 15, 45).toISOString() },
      { label: "Week", usedPercent: 17, resetsAt: zonedTime(ZONE, 2026, 11, 16, 0, 0).toISOString() },
      { label: "Week (Opus)", usedPercent: 0, resetsAt: null },
    ]);
  });
});

const support = await getEmbeddedPostgresTestSupport();
const describePg = support.supported ? describe : describe.skip;

const line = (o: unknown) => JSON.stringify(o) + "\n";
const FULL_ID: Record<string, string> = { sonnet: "claude-sonnet-5", haiku: "claude-haiku-5-5", opus: "claude-opus-5-5", fable: "claude-fable-5-2" };
const USAGE = { input_tokens: 120, cache_creation_input_tokens: 4_000, cache_read_input_tokens: 30_000, output_tokens: 600 };
/** What the fake run's tokens cost on Sonnet 5 at API rates. */
const SONNET_TURN_USD = (120 * 2 + 4_000 * 2.5 + 30_000 * 0.2 + 600 * 10) / 1_000_000;
const SESSION_LIMIT = "You've hit your session limit · resets 3:45pm";
const COMPANY_KEY = "sk-ant-company-test-key";

/** What the fake Claude does with one turn. */
interface Plan {
  /** End on this message as an error (a usage limit, in Claude's own words). */
  fail?: string;
  /** The adapter says the sign-in is gone. */
  auth?: boolean;
  /** The CLI isn't installed: the adapter throws. */
  missing?: boolean;
  /** Use a tool before ending. */
  tool?: boolean;
  /** What Claude says the turn cost. */
  costUsd?: number;
  /** What the turn says (instead of "Done."). */
  say?: string;
  /** The model wrote nothing: what was said is the CLI's own message. */
  silent?: boolean;
}

describePg("brains on real turns", () => {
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
  const PLANTED = { PLANTED_VENDOR_SECRET: "s3cr3t", SLACK_PLANTED: "xoxb-planted", TEST_PLANTED_DATABASE_URL: "postgres://u:p@h/db", GOOGLE_ADS_PLANTED: "ads", BETTER_AUTH_PLANTED: "auth" };

  const envOf = (ctx: AdapterExecutionContext) => (ctx.config as { env: Record<string, string> }).env;
  const onKey = (ctx: AdapterExecutionContext) => envOf(ctx).ANTHROPIC_API_KEY === COMPANY_KEY;
  const folderOf = (ctx: AdapterExecutionContext) => envOf(ctx).CLAUDE_CONFIG_DIR ?? null;

  const fakeExecute = async (ctx: AdapterExecutionContext): Promise<AdapterExecutionResult> => {
    calls.push(ctx);
    const todo = plan(ctx);
    if (todo.missing) throw new Error('Command not found in PATH: "claude"');
    const asked = String(ctx.config.model);
    const model = FULL_ID[asked] ?? asked;
    const sessionId = (ctx.runtime.sessionId as string | null) ?? `sess-${calls.length}`;
    // The adapter decides the billing from the environment it was given.
    const billingType = onKey(ctx) ? "api" : "subscription";
    const base = { signal: null, timedOut: false, sessionId, model, provider: "anthropic", biller: "anthropic", billingType } as const;
    await ctx.onLog("stdout", line({ type: "system", subtype: "init", session_id: sessionId, model }));
    if (todo.auth) return { ...base, exitCode: 1, errorMessage: "Please run `claude login`", errorCode: "claude_auth_required" };
    if (todo.tool) await ctx.onLog("stdout", line({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "TodoWrite", input: {} }] } }));
    const said = todo.say ?? "Done.";
    if (todo.fail && todo.say) await ctx.onLog("stdout", line({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: todo.say } } }));
    if (todo.fail) {
      await ctx.onLog("stdout", line({ type: "result", subtype: "success", is_error: true, result: todo.fail, session_id: sessionId }));
      return { ...base, exitCode: 1, errorMessage: `Claude run failed: subtype=success: ${todo.fail}`, errorCode: null, usage: { inputTokens: 0, outputTokens: 0 }, costUsd: 0 };
    }
    await ctx.onLog("stdout", line({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: said } } }));
    const usage = todo.silent ? { input_tokens: 0, output_tokens: 0 } : USAGE;
    await ctx.onLog("stdout", line({ type: "result", result: said, is_error: false, session_id: sessionId, usage }));
    const counted = todo.silent ? { inputTokens: 0, outputTokens: 0 } : { inputTokens: 120, cachedInputTokens: 30_000, outputTokens: 600 };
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
  const say = (who: typeof tethrMembers.$inferSelect | null, threadId: string, text: string) => turn(() => runner.send({ companyId, threadId, text, ...(who ? { fromMemberId: who.id } : {}) }));
  const scheduled = (threadId: string, text = "Scheduled: Morning brief") => turn(() => runner.send({ companyId, threadId, text, kind: "system", job: "scheduled" }));
  /** A chat's saved session (it lands just after its turn is marked done). */
  async function savedSession(threadId: string, sessionId: string) {
    for (let i = 0; i < 100 && getSession(companyId, threadId)?.sessionId !== sessionId; i++) await new Promise((r) => setTimeout(r, 20));
    return getSession(companyId, threadId);
  }
  const thread = (name: string) => stableThreadId(`brains-${name}`, companyId);
  const bells = async () => (await db.select().from(tethrNotifications).where(eq(tethrNotifications.companyId, companyId))).map((n) => n.title);
  const settings = (patch: Parameters<typeof updateBrainSettings>[1]) => updateBrainSettings(companyId, patch);
  async function newAgent(name: string, connectors: string[], extra: Record<string, unknown> = {}) {
    const team = teamService(db);
    const spec = { name, title: "Research", mission: "Looks things up.", instructions: "Look things up carefully and report what you find.", connectors, ...extra };
    return team.create(companyId, validateTeamSpec(spec, { takenTags: await team.takenTags(companyId), connectors: teamConnectorLabels(companyId) }), { userId: "mark", via: "approval" }, { lead: null });
  }
  /** A login of its own for one person, as "Add a login" makes it. */
  const loginFor = async (who: typeof tethrMembers.$inferSelect, label: string) => (await addLogin(companyId, { label, memberId: who.id })).login;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tethr-brains-"));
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
    Object.assign(process.env, PLANTED);
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-tethr-brains-");
    db = createDb(tempDb.connectionString);
    companyId = (await seedTethrCore(db)).companyId;
    initTethrAdapter(db);
    setLimitSlackPosterForTests(async (note) => void slackNotes.push(note));
  }, 60_000);

  afterAll(async () => {
    await settleBackgroundRuns(db);
    setLimitSlackPosterForTests(null);
    setSlackChatPosterForTests(null);
    setUsageReaderForTests(null);
    setAuthStatusRunnerForTests(null);
    setAssistantRunnerForTests(null);
    resetAssistantRunnerForTests();
    for (const k of [...Object.keys(PLANTED), "TETHR_COMPANY_API_KEY", "TETHR_LOGINS_FILE", "TETHR_LOGINS_DIR"]) delete process.env[k];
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
    fs.rmSync(process.env.TETHR_LOGINS_FILE!, { force: true });
    await db.update(tethrRouteRuns).set({ runMeta: null }).where(eq(tethrRouteRuns.companyId, companyId));
    await db.delete(tethrNotifications).where(eq(tethrNotifications.companyId, companyId));
  });

  it("runs a turn exactly as before when no company key and no login is set up", async () => {
    const main = companyId;
    const first = await say(null, main, "What's next?");
    const config = first.ctx!.config as Record<string, unknown>;
    const env = envOf(first.ctx!);

    // The environment: what the turn itself sets, the old API key blanked, every server setting the CLI doesn't need blanked, nothing else.
    const set = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ""));
    expect(Object.keys(set).sort()).toEqual(["MCP_CONNECTION_NONBLOCKING", "TETHR_HOOK_TOKEN", "TETHR_HOOK_URL"]);
    expect(set.MCP_CONNECTION_NONBLOCKING).toBe("false");
    expect(env.ANTHROPIC_API_KEY).toBe("");
    expect(env).not.toHaveProperty("CLAUDE_CONFIG_DIR");
    for (const [name, value] of Object.entries(env)) {
      if (value !== "" || name === "ANTHROPIC_API_KEY") continue;
      expect(childMayKeep(name), name).toBe(false);
      expect(process.env[name], name).toBeTruthy();
    }
    // A secret planted in the server's environment is empty in what the Claude process gets.
    const child = { ...process.env, ...env };
    for (const name of Object.keys(PLANTED)) expect(child[name], name).toBe("");
    expect(child.PATH).toBe(process.env.PATH);
    expect(child.HOME).toBe(process.env.HOME);

    // The arguments and the rest of the run, as they were.
    const args = config.extraArgs as string[];
    const rest = args[0] === "--mcp-config" ? args.slice(2) : args;
    expect(rest).toEqual(["--settings", expect.stringContaining(`settings-${companyId}.json`), "--permission-mode", "dontAsk", "--include-partial-messages", "--tools", "Read,Glob,Grep,Write,Edit,MultiEdit,ToolSearch,TodoWrite,WebSearch,WebFetch,Skill"]);
    expect(config).toMatchObject({ command: "claude", model: "sonnet", cwd: path.join(dir, "workspace"), promptTemplate: "{{context.tethrPrompt}}", dangerouslySkipPermissions: false, maxTurnsPerRun: 40, timeoutSec: 900, graceSec: 10 });
    expect(config).not.toHaveProperty("effort");
    expect(first.ctx!.runtime.sessionId).toBeNull();

    // The record: no brain, no limit, no cost; the subscription is billed nothing.
    expect(first.row).toMatchObject({ status: "done", resultText: "Done.", error: null, llmProvider: "claude-code:claude-sonnet-5" });
    expect(Object.keys(first.meta!).sort()).toEqual(["apiUsd", "effort", "job", "model", "modelId", "tokens"]);
    const [cost] = await db.select().from(costEvents).where(eq(costEvents.companyId, companyId));
    expect(cost).toMatchObject({ costCents: 0, billingType: "subscription" });

    // The conversation resumes on the next message, as before.
    expect(await savedSession(main, "sess-1")).toMatchObject({ sessionId: "sess-1", brain: "login:mac" });
    const second = await say(null, main, "And after that?");
    expect(second.ctx!.runtime.sessionId).toBe("sess-1");
    expect(String(second.ctx!.context.tethrPrompt)).not.toContain("Earlier in this conversation");
  });

  it("gives each brain's turn its own way in: the folder on a login, the key only on the key, no server secret on any", async () => {
    [mark] = await db.insert(tethrMembers).values({ companyId, name: "Mark Karam", position: "founder", title: "Founder", role: "admin", userId: "u-mark", slackUserId: "UMARK0001" }).returning();
    [alec] = await db.insert(tethrMembers).values({ companyId, name: "Alec Rivera", position: "coo", title: "COO", role: "member", userId: "u-alec" }).returning();
    [bea] = await db.insert(tethrMembers).values({ companyId, name: "Bea Lind", position: "growth", title: "Growth", role: "member", userId: "u-bea" }).returning();
    const now = new Date();
    for (const m of [mark, alec, bea]) {
      await db.insert(authUsers).values({ id: m.userId!, name: m.name, email: `${m.userId}@example.test`, emailVerified: false, createdAt: now, updatedAt: now });
      await db.insert(companyMemberships).values({ companyId, principalType: "user", principalId: m.userId!, status: "active", membershipRole: "operator" });
    }
    apps = { mark: appFor(session("u-mark", "owner")), alec: appFor(session("u-alec", "operator")), bea: appFor(session("u-bea", "operator")), agent: appFor({ type: "agent", agentId: "00000000-0000-4000-8000-000000000001", companyId }) };
    const blank = (ctx: AdapterExecutionContext) => Object.keys(PLANTED).every((name) => envOf(ctx)[name] === "");

    // A person's own login: its folder, no key.
    const alecLogin = await loginFor(alec, "Alec");
    const own = await say(alec, thread("alec"), "Hello from Alec");
    expect(folderOf(own.ctx!)).toBe(alecLogin.configDir);
    expect(envOf(own.ctx!).ANTHROPIC_API_KEY).toBe("");
    expect(blank(own.ctx!)).toBe(true);
    expect(own.meta!.brain).toEqual({ kind: "login", loginId: alecLogin.id, label: "Alec" });
    expect((await savedSession(thread("alec"), own.ctx!.runtime.sessionId ?? `sess-${calls.length}`))?.brain).toBe(`login:${alecLogin.id}`);

    // The admin, whose login this Mac's is: no folder, no key, as before.
    const admin = await say(mark, thread("mark"), "Hello from Mark");
    expect(folderOf(admin.ctx!)).toBeNull();
    expect(envOf(admin.ctx!).ANTHROPIC_API_KEY).toBe("");
    expect(blank(admin.ctx!)).toBe(true);
    expect(admin.meta).not.toHaveProperty("brain");

    // Company work moved to the company key: the key as the CLI's API key, under no other name, and no login folder.
    process.env.TETHR_COMPANY_API_KEY = COMPANY_KEY;
    await settings({ runsOn: { scheduled: KEY_BRAIN } });
    const work = await scheduled(thread("ops"));
    expect(envOf(work.ctx!).ANTHROPIC_API_KEY).toBe(COMPANY_KEY);
    expect(envOf(work.ctx!).TETHR_COMPANY_API_KEY).toBe("");
    expect(folderOf(work.ctx!)).toBeNull();
    expect(blank(work.ctx!)).toBe(true);
    expect(work.meta!.brain).toEqual({ kind: "company_key", label: "The company key" });
    // A turn tethr starts in a person's chat (an approval's follow-up) stays on the brain that chat's
    // conversation is on, even though scheduled work now runs on the key: the conversation carries on.
    await savedSession(thread("mark"), admin.ctx!.runtime.sessionId ?? `sess-2`);
    const markSession = getSession(companyId, thread("mark"))!.sessionId;
    const followUp = await turn(() => runner.send({ companyId, threadId: thread("mark"), text: "Approved: send the note", kind: "system" }));
    expect(onKey(followUp.ctx!)).toBe(false);
    expect(followUp.ctx!.runtime.sessionId).toBe(markSession);
    // With the key set, turns that are not on it still never see it.
    const stillOwn = await say(alec, thread("alec"), "Still on my own login?");
    expect(Object.values(envOf(stillOwn.ctx!))).not.toContain(COMPANY_KEY);
    expect(folderOf(stillOwn.ctx!)).toBe(alecLogin.configDir);
  });

  it("refuses a person with nothing to run on, in a plain sentence, once the team has set brains up", async () => {
    // Nothing set up yet: a member's chat runs on this Mac's login, as it did before.
    const asBefore = await say(bea, thread("bea-none"), "Can I use this?");
    expect(asBefore.row.status).toBe("done");
    expect(folderOf(asBefore.ctx!)).toBeNull();
    expect(asBefore.meta).not.toHaveProperty("brain");
    // The company has a key now, and chats aren't allowed on it: she has nothing of her own to run on.
    process.env.TETHR_COMPANY_API_KEY = COMPANY_KEY;
    const none = await say(bea, thread("bea-none"), "And now?");
    expect(none.ran).toHaveLength(0);
    expect(none.row).toMatchObject({ status: "failed", error: NO_BRAIN_MESSAGE });
    expect(none.meta!.signIn).toEqual({ reason: "no_brain" });
    // The admin, whose login this Mac's is, carries on there.
    expect(folderOf((await say(mark, thread("mark-none"), "Still fine?")).ctx!)).toBeNull();
    await settings({ keyForChats: true });
    const allowed = await say(bea, thread("bea-none"), "And now?");
    expect(allowed.row.status).toBe("done");
    expect(onKey(allowed.ctx!)).toBe(true);
  });

  it("bills a turn on the company key for real, so the budgets tethr has bind", async () => {
    process.env.TETHR_COMPANY_API_KEY = COMPANY_KEY;
    // People's messages may use the key: the admin writes in an agent's chat whose work runs there.
    await settings({ runsOn: { scheduled: KEY_BRAIN, agents: KEY_BRAIN }, keyForChats: true });
    const costsOf = async (agentId: string) => (await db.select().from(costEvents).where(and(eq(costEvents.companyId, companyId), eq(costEvents.agentId, agentId)))).map((c) => [c.costCents, c.billingType]);

    // What Claude said the turn cost.
    plan = () => ({ costUsd: 0.37 });
    const priced = await scheduled(thread("ops-cost"));
    expect(priced.meta).toMatchObject({ billedUsd: 0.37, brain: { kind: "company_key" } });
    const tethrId = priced.row.agentId!;
    const before = await costsOf(tethrId);
    expect(before[before.length - 1]).toEqual([37, "api"]);

    // Claude named no cost: tethr prices the tokens itself, and small change carries to the next turn.
    plan = () => ({});
    const unpriced = await scheduled(thread("ops-cost"));
    expect(unpriced.meta!.billedUsd).toBeCloseTo(SONNET_TURN_USD, 9);
    expect(unpriced.meta!.apiUsd).toBeCloseTo(SONNET_TURN_USD, 9);
    const after = await costsOf(tethrId);
    expect(after[after.length - 1]).toEqual([Math.floor(SONNET_TURN_USD * 100), "api"]);
    expect((await keyMonth(db, companyId)).spentUsd).toBeCloseTo(0.37 + SONNET_TURN_USD, 6);

    // An agent with a $1 a month hard stop: two 60 cent turns, and the third is refused by the budget.
    const scout = await newAgent("Key Scout", ["Tethr tools"], { budget_usd: 1 });
    plan = () => ({ costUsd: 0.6 });
    expect((await say(mark, scout.threadId, "First job")).row.status).toBe("done");
    expect((await say(mark, scout.threadId, "Second job")).row.status).toBe("done");
    expect(await costsOf(scout.agentId)).toEqual([
      [60, "api"],
      [60, "api"],
    ]);
    const stopped = await say(mark, scout.threadId, "Third job");
    expect(stopped.ran).toHaveLength(0);
    expect(stopped.row).toMatchObject({ status: "failed", error: expect.stringMatching(/^Budget: /) });

    // The same agent on this Mac's login would have cost nothing.
    const free = await newAgent("Mac Scout", ["Tethr tools", "Stripe"]);
    const onMac = await say(mark, free.threadId, "A job");
    expect(onKey(onMac.ctx!)).toBe(false);
    expect(await costsOf(free.agentId)).toEqual([[0, "subscription"]]);
  });

  it("keeps an agent that uses a personal connector off the company key, and says so", async () => {
    process.env.TETHR_COMPANY_API_KEY = COMPANY_KEY;
    const team = teamService(db);
    const ads = (await team.get(companyId, "@mac-scout"))!;
    const scout = (await team.get(companyId, "@key-scout"))!;
    // Nothing moved yet: nothing to say.
    expect(agentRunsOn(companyId, ads)).toBeNull();
    await settings({ runsOn: { agents: KEY_BRAIN } });
    expect(agentRunsOn(companyId, ads)).toEqual({ label: "This computer's login", staysOn: "stays on This computer's login: it uses Stripe through a person's own Claude login" });
    expect(agentRunsOn(companyId, scout)).toEqual({ label: "The company key", staysOn: null });
    const stays = await say(mark, ads.threadId, "Check the payments");
    expect(Object.values(envOf(stays.ctx!))).not.toContain(COMPANY_KEY);
    expect(stays.meta).not.toHaveProperty("brain");
    // tethr's own roster says it, and so do the agent's settings.
    const roster = await runTethrTool("team_list", {}, { workspaceDir: path.join(dir, "workspace"), db, companyId, threadId: companyId });
    expect(roster.text).toContain("Runs on: stays on This computer's login: it uses Stripe through a person's own Claude login");
    expect(roster.text).toContain("Runs on: The company key");
    expect((await api("mark").get(url(`/team/${encodeURIComponent("@mac-scout")}/settings`)).expect(200)).body.runsOn).toEqual({ label: "This computer's login", staysOn: "stays on This computer's login: it uses Stripe through a person's own Claude login" });
  });

  it("stops turns on the company key at its monthly limit, and tells the admins at 80% and at 100%", async () => {
    process.env.TETHR_COMPANY_API_KEY = COMPANY_KEY;
    await settings({ runsOn: { scheduled: KEY_BRAIN }, keyMonthlyLimitUsd: 2 });
    plan = () => ({ costUsd: 0.5 });
    await scheduled(thread("ops-limit"));
    expect(await bells()).toEqual([]);
    // $1.70 of $2: past 80%.
    plan = () => ({ costUsd: 1.2 });
    await scheduled(thread("ops-limit"));
    await waitFor(async () => (await bells()).length === 1);
    expect(await bells()).toEqual(["The company key has used 80% of this month's limit ($2)"]);
    // $2.10: at the limit. One more bell, and a Slack note, because work stops.
    plan = () => ({ costUsd: 0.4 });
    await scheduled(thread("ops-limit"));
    await waitFor(async () => (await bells()).length === 2);
    expect(await bells()).toContain("The company key reached this month's limit ($2)");
    expect(slackNotes).toEqual([{ channel: "UMARK0001", text: expect.stringContaining("The company key reached this month's limit ($2)") }]);

    // Past the limit: background work on the key doesn't run and doesn't fail; a person's turn says so plainly.
    const before = calls.length;
    const held = await scheduled(thread("ops-limit"));
    expect(calls.length).toBe(before);
    expect(held.row).toMatchObject({ status: "done", llmProvider: HOLD_PROVIDER, error: null });
    expect(held.row.resultText).toMatch(/^The company key is out of usage until [A-Z][a-z]{2} \d+ \(its spending limit\)\. This didn't run; it waits until then\.$/);
    expect(held.meta!.limit).toMatchObject({ kind: "key_budget", brain: "The company key" });
    expect(didNotRun(held.row)).toBe(true);
    expect(chatTaskResult(held.row, { runId: held.row.id, timedOut: false, waitMs: 1, outputs: [] })).toMatchObject({ status: "skipped", held: { until: held.meta!.limit!.until } });
    await settings({ keyForChats: true });
    const person = await say(bea, thread("bea-limit"), "Anything left?");
    expect(person.ran).toHaveLength(0);
    expect(person.row).toMatchObject({ status: "failed", error: expect.stringMatching(/^The company key is out of usage until/) });
    // No more bells however many turns are refused.
    await scheduled(thread("ops-limit"));
    expect((await bells()).length).toBe(2);

    // An admin raises the limit: the key has room again.
    await api("mark").put(url("/brains/settings")).send({ keyMonthlyLimitUsd: 10 }).expect(200);
    expect((await scheduled(thread("ops-limit"))).row).toMatchObject({ status: "done", resultText: "Done." });
  });

  it("caps what one person's chats may cost on the company key each month", async () => {
    process.env.TETHR_COMPANY_API_KEY = COMPANY_KEY;
    await settings({ keyForChats: true, personMonthlyCapUsd: 1, keyMonthlyLimitUsd: 100 });
    plan = () => ({ costUsd: 0.7 });
    expect((await say(bea, thread("bea-cap"), "One")).row.status).toBe("done");
    expect((await say(bea, thread("bea-cap"), "Two")).row.status).toBe("done");
    // $1.40 of her $1: her next message is refused. The key itself has room for everyone else.
    const capped = await say(bea, thread("bea-cap"), "Three");
    expect(capped.ran).toHaveLength(0);
    expect(capped.row).toMatchObject({ status: "failed", error: expect.stringMatching(/^Your chats have used this month's share of the company key \(\$1\)\. It starts over /) });
    expect(capped.meta!.limit).toMatchObject({ kind: "key_budget", personal: true });
    await settings({ runsOn: { scheduled: KEY_BRAIN } });
    expect((await scheduled(thread("ops-cap"))).row.status).toBe("done");
    // Her own login, once she links one, isn't the key: it runs.
    const beaLogin = await loginFor(bea, "Bea");
    const own = await say(bea, thread("bea-cap"), "Four");
    expect(folderOf(own.ctx!)).toBe(beaLogin.configDir);
  });

  it("never resumes a conversation on another brain: it starts fresh there, with the recap", async () => {
    process.env.TETHR_COMPANY_API_KEY = COMPANY_KEY;
    await settings({ keyForChats: true });
    const alecLogin = await loginFor(alec, "Alec");
    const own: Brain = { kind: "login", loginId: alecLogin.id };
    const chat = thread("alec-session");
    const first = await say(alec, chat, "Our budget is small.");
    await savedSession(chat, "sess-1");
    const second = await say(alec, chat, "Remember that.");
    expect(second.ctx!.runtime.sessionId).toBe("sess-1");

    // His login runs out: the next message goes to the company key, on a fresh session that is told what was said.
    await recordHold(companyId, own, { kind: "session", resetsAt: new Date(Date.now() + 3_600_000).toISOString() });
    const onTheKey = await say(alec, chat, "What did I say?");
    expect(onKey(onTheKey.ctx!)).toBe(true);
    expect(onTheKey.ctx!.runtime.sessionId).toBeNull();
    expect(String(onTheKey.ctx!.context.tethrPrompt)).toContain("Earlier in this conversation");
    expect(String(onTheKey.ctx!.context.tethrPrompt)).toContain("Our budget is small.");
    // The line above the answer: what it switched from, and until when.
    expect(onTheKey.meta!.switchedFrom).toEqual({ label: "Alec", until: holdOn(companyId, own)!.until });
    expect(onTheKey.meta!.brain).toEqual({ kind: "company_key", label: "The company key" });
    expect((await savedSession(chat, `sess-${calls.length}`))?.brain).toBe("key");

    // His login has room again: back on it, fresh again (the key's conversation isn't its own).
    await clearHolds(companyId, own);
    const back = await say(alec, chat, "And now?");
    expect(folderOf(back.ctx!)).toBe(alecLogin.configDir);
    expect(back.ctx!.runtime.sessionId).toBeNull();
    expect(String(back.ctx!.context.tethrPrompt)).toContain("Earlier in this conversation");
    expect(back.meta).not.toHaveProperty("switchedFrom");
    expect(first.row.status).toBe("done");
  });

  it("ends a person's turn that hit a limit with what ran out and until when, for the limit card", async () => {
    process.env.TETHR_COMPANY_API_KEY = COMPANY_KEY;
    await settings({ keyForChats: true });
    const alecLogin = await loginFor(alec, "Alec");
    const own: Brain = { kind: "login", loginId: alecLogin.id };
    const chat = thread("alec-ask");
    // "Ask me" is the default: the turn runs once and stops.
    plan = (ctx) => (folderOf(ctx) ? { fail: SESSION_LIMIT } : {});
    const hit = await say(alec, chat, "Plan the week");
    expect(hit.ran).toHaveLength(1);
    const hold = holdOn(companyId, own)!;
    expect(hold).toMatchObject({ brain: `login:${alecLogin.id}`, kind: "session" });
    expect(new Date(hold.until).getTime()).toBeGreaterThan(Date.now());
    expect(hit.row).toMatchObject({ status: "failed", error: limitMessage("Alec", hold, ZONE) });
    expect(hit.row.error).toMatch(/^Alec is out of usage until .+ \(its session limit\)\.$/);
    // Claude's own limit sentence isn't kept as the answer (a later recap would replay it).
    expect(hit.row.resultText).toBe("");
    expect(hit.meta!.limit).toEqual({ kind: "session", brain: "Alec", until: hold.until, switchTo: "The company key" });

    // Only the person who sent it, or an admin, may run it again; an agent never.
    await api("bea").post(url(`/chat-turns/${hit.row.id}/retry`)).send({}).expect(403);
    expect((await api("agent").post(url(`/chat-turns/${hit.row.id}/retry`)).send({}).expect(403)).body.error).toContain("Only a person");
    const again = (await api("alec").post(url(`/chat-turns/${hit.row.id}/retry`)).send({}).expect(202)).body as { routeRunId: string };
    const retried = await waitDone(again.routeRunId);
    expect(retried).toMatchObject({ status: "done", resultText: "Done.", requestText: "Plan the week", requestedByMemberId: alec.id });
    expect((retried.runMeta as TethrRunMeta).switchedFrom).toEqual({ label: "Alec", until: hold.until });
    // A message that didn't stop on a limit has nothing to run again.
    await api("alec").post(url(`/chat-turns/${again.routeRunId}/retry`)).send({}).expect(409);
  });

  it("switches by itself when the team chose that: the message runs once more, and never loops", async () => {
    process.env.TETHR_COMPANY_API_KEY = COMPANY_KEY;
    await settings({ keyForChats: true, onLimit: "switch" });
    const alecLogin = await loginFor(alec, "Alec");
    const own: Brain = { kind: "login", loginId: alecLogin.id };

    // His login is out, the key has room: one message, two runs, one answer.
    plan = (ctx) => (folderOf(ctx) ? { fail: SESSION_LIMIT } : {});
    const switched = await say(alec, thread("alec-switch"), "Plan the week");
    expect(switched.ran.map((c) => (onKey(c) ? "key" : "login"))).toEqual(["login", "key"]);
    expect(switched.row).toMatchObject({ status: "done", resultText: "Done.", error: null });
    expect(switched.meta!.switchedFrom).toEqual({ label: "Alec", until: holdOn(companyId, own)!.until });
    expect(switched.meta!.brain).toEqual({ kind: "company_key", label: "The company key" });
    expect(switched.meta).not.toHaveProperty("limit");
    // The second run started fresh, with what was said before.
    expect(switched.ran[1]!.runtime.sessionId).toBeNull();

    // Everything is out: the message runs on each brain once, then stops with the card. No third run.
    await clearHolds(companyId, own);
    plan = () => ({ fail: SESSION_LIMIT });
    const both = await say(alec, thread("alec-switch"), "Try again");
    expect(both.ran.map((c) => (onKey(c) ? "key" : "login"))).toEqual(["login", "key"]);
    expect(both.row.status).toBe("failed");
    expect(both.meta!.limit).toMatchObject({ kind: "session", brain: "The company key", switchTo: null });
    // And the next message doesn't run at all: nothing he may use has room.
    const before = calls.length;
    const refused = await say(alec, thread("alec-switch"), "Once more");
    expect(calls.length).toBe(before);
    expect(refused.row).toMatchObject({ status: "failed", error: expect.stringMatching(/^Alec is out of usage until/) });

    // A turn that already used a tool isn't run again by itself: nothing is done twice.
    await clearHolds(companyId, own);
    await clearHolds(companyId, KEY_BRAIN);
    plan = (ctx) => (folderOf(ctx) ? { tool: true, fail: SESSION_LIMIT } : {});
    const midway = await say(alec, thread("alec-switch"), "Do the thing");
    expect(midway.ran).toHaveLength(1);
    expect(midway.meta!.limit).toMatchObject({ switchTo: "The company key" });
  });

  it("doesn't mistake an answer about limits, or another failure, for a limit", async () => {
    // The model itself explains a limit message: an answer, not a limit.
    plan = () => ({ say: `"${SESSION_LIMIT}" means the five-hour window is used up.` });
    const explained = await say(mark, thread("mark-explain"), "What does this message mean?");
    expect(explained.row).toMatchObject({ status: "done", error: null });
    expect(explained.meta).not.toHaveProperty("limit");
    expect(activeHolds(companyId)).toEqual([]);
    // A long answer that mentions a limit early, then fails for another reason: not a limit either.
    plan = () => ({ say: `If you've hit your weekly limit, wait for the reset. ${"Here is the rest of the plan, step by step. ".repeat(20)}`, fail: "Reached the maximum number of turns." });
    const other = await say(mark, thread("mark-explain"), "Write the plan");
    expect(other.row).toMatchObject({ status: "failed", error: "Claude run failed: subtype=success: Reached the maximum number of turns." });
    expect(other.meta).not.toHaveProperty("limit");
    expect(activeHolds(companyId)).toEqual([]);
    // The CLI ends a turn with nothing but its limit sentence and no error: the model wrote nothing, so it is a limit.
    plan = () => ({ say: SESSION_LIMIT, silent: true });
    const quiet = await say(mark, thread("mark-explain"), "Hello?");
    expect(quiet.row).toMatchObject({ status: "failed", resultText: "", error: expect.stringMatching(/^This computer's login is out of usage until .+ \(its session limit\)\.$/) });
    expect(quiet.meta!.limit).toMatchObject({ kind: "session", brain: "This computer's login" });
    expect(holdOn(companyId, MAC_BRAIN)).not.toBeNull();
  });

  it("offers a lighter model when only one model's weekly limit ran out", async () => {
    const alecLogin = await loginFor(alec, "Alec");
    const chat = thread("alec-opus");
    // Phase 33: a chat's model is its owner's to pick, so this one is Alec's side chat.
    await addSideChat(companyId, chat, "Think it through", alec.id);
    await api("alec").put(url(`/chats/${chat}/model-choice`)).send({ model: "opus" }).expect(200);
    plan = (ctx) => (ctx.config.model === "opus" ? { fail: "You've hit your Opus limit · resets Mon 12:00am" } : {});
    const hit = await say(alec, chat, "Think hard");
    expect(hit.meta!.limit).toMatchObject({ kind: "model", model: "opus", lighterModel: "sonnet", brain: "Alec", switchTo: null });
    expect(hit.row.error).toMatch(/\(its weekly limit for Opus\)\.$/);
    // The same login still runs other models.
    expect(holdOn(companyId, { kind: "login", loginId: alecLogin.id }, "sonnet")).toBeNull();
    expect(holdOn(companyId, { kind: "login", loginId: alecLogin.id }, "opus")).not.toBeNull();
    const again = (await api("alec").post(url(`/chat-turns/${hit.row.id}/retry`)).send({ lighterModel: true }).expect(202)).body as { routeRunId: string };
    const retried = await waitDone(again.routeRunId);
    expect(retried).toMatchObject({ status: "done", resultText: "Done." });
    const ctx = calls.find((c) => c.runId === again.routeRunId)!;
    expect(ctx.config.model).toBe("sonnet");
    expect(folderOf(ctx)).toBe(alecLogin.configDir);
  });

  it("names the login and the command when a sign-in expired, and says when the CLI is missing", async () => {
    const alecLogin = await loginFor(alec, "Alec");
    plan = () => ({ auth: true });
    const expired = await say(alec, thread("alec-auth"), "Hello?");
    const command = `CLAUDE_CONFIG_DIR="${alecLogin.configDir}" claude auth login`;
    expect(expired.row).toMatchObject({ status: "failed", error: `Alec needs to sign in again. In a terminal, run: ${command}` });
    expect(expired.meta!.signIn).toEqual({ reason: "needs_sign_in", loginId: alecLogin.id, label: "Alec", command });
    expect(getLogin(companyId, alecLogin.id)!.status).toMatchObject({ signedIn: false });
    // Signed in again: the sign-in card's "Run it again" sends the same message, as the same person.
    plan = () => ({});
    const again = (await api("alec").post(url(`/chat-turns/${expired.row.id}/retry`)).send({}).expect(202)).body as { routeRunId: string };
    expect(await waitDone(again.routeRunId)).toMatchObject({ status: "done", requestText: "Hello?", requestedByMemberId: alec.id });
    await api("bea").post(url(`/chat-turns/${expired.row.id}/retry`)).send({}).expect(403);
    plan = () => ({ auth: true });
    // This computer's login.
    const mac = await say(mark, thread("mark-auth"), "Hello?");
    expect(mac.row.error).toBe("This computer's login needs to sign in again. In a terminal, run: claude auth login");
    plan = () => ({ missing: true });
    const missing = await say(mark, thread("mark-auth"), "Hello again?");
    expect(missing.row).toMatchObject({ status: "failed", error: expect.stringContaining("Claude Code isn't installed on this computer") });
    expect(missing.meta!.signIn).toEqual({ reason: "missing" });
    // The company key refused.
    process.env.TETHR_COMPANY_API_KEY = COMPANY_KEY;
    await settings({ runsOn: { scheduled: KEY_BRAIN } });
    plan = () => ({ auth: true });
    expect((await scheduled(thread("ops-auth"))).row.error).toBe("The company key was refused. Check TETHR_COMPANY_API_KEY on the Environment page.");
  });

  it("holds background work while its brain is out, tells the admins once, and starts it by itself after the reset", async () => {
    const worker = await newAgent("Night Owl", ["Tethr tools"]);
    const team = teamService(db);
    const issueOf = async (id: string) => (await db.select().from(issues).where(eq(issues.id, id)))[0]!;
    await recordHold(companyId, MAC_BRAIN, { kind: "session", resetsAt: new Date(Date.now() + 3_600_000).toISOString() });

    // Two tasks handed to an agent: neither runs, neither fails; both wait.
    const first = await team.assign(companyId, worker.tag, { title: "Check the numbers", brief: "Look at this week's numbers and say what moved." }, { userId: "mark" });
    const second = await team.assign(companyId, worker.tag, { title: "Check the pages", brief: "Look at the three landing pages and note what changed." }, { userId: "mark" });
    // The task is marked blocked first and joins the held list a moment later: wait for the list.
    await waitFor(async () => (await team.get(companyId, worker.tag))!.heldIssues.length === 2);
    expect((await issueOf(first.issueId)).status).toBe("blocked");
    expect((await issueOf(second.issueId)).status).toBe("blocked");
    expect(calls).toHaveLength(0);
    expect((await team.get(companyId, worker.tag))!.heldIssues.sort()).toEqual([first.issueId, second.issueId].sort());

    // Scheduled work, check-ins and idea checks are skipped, like the throttle.
    expect(await workHold(db, companyId, { job: "scheduled" })).toMatchObject({ label: "This computer's login", message: expect.stringMatching(/^This computer's login is out of usage until .+ \(its session limit\)\.$/) });
    const skipped = await scheduled(thread("ops-held"));
    expect(skipped.row).toMatchObject({ status: "done", llmProvider: HOLD_PROVIDER });
    const idea = await turn(() => runner.sendPrivate({ companyId, threadId: thread("ideas-held"), summary: "Idea check", prompt: "Is there an idea here?" }));
    expect(didNotRun(idea.row)).toBe(true);
    await updateIntegrations(companyId, { team: { autonomy: { actOnReports: true } } } as never);
    await noteReport(companyId, { tag: worker.tag, title: "A report", outcome: "done" }, new Date(Date.now() - 10 * 60_000));
    const sent: string[] = [];
    const brain = brainService(db, { send: async (input) => void sent.push(input.text) });
    expect(await brain.tickCompany(companyId, new Date())).toBeNull();
    expect(sent).toEqual([]);
    expect(calls).toHaveLength(0);

    // One bell and one Slack note for the hold, however much it holds.
    const told = (await bells()).filter((title) => /is out of usage until/.test(title));
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/^This computer's login is out of usage until /);
    expect(slackNotes).toHaveLength(1);
    expect(slackNotes[0]).toMatchObject({ channel: "UMARK0001", text: expect.stringContaining("wait until then and start by themselves") });

    // A person writing meanwhile gets the plain message, not raw error text.
    const person = await say(mark, thread("mark-held"), "Anyone there?");
    expect(person.ran).toHaveLength(0);
    expect(person.row).toMatchObject({ status: "failed", error: expect.stringMatching(/^This computer's login is out of usage until/) });

    // The reset comes: the hold lifts by itself, the bell says so, and the tasks start.
    expect(await liftHolds(db, new Date(Date.now() + 2 * 3_600_000))).toBe(1);
    expect(activeHolds(companyId)).toEqual([]);
    expect(await bells()).toContain("This computer's login has room again");
    await waitFor(async () => (await issueOf(first.issueId)).status === "done" && (await issueOf(second.issueId)).status === "done");
    expect(calls.filter((c) => c.agent.id === worker.agentId)).toHaveLength(2);
    expect((await team.get(companyId, worker.tag))!.heldIssues).toEqual([]);
    // The check-in that waited runs once the reports (the two tasks' too) have sat quiet.
    expect(await brain.tickCompany(companyId, new Date(Date.now() + 10 * 60_000))).toBe("check-in");
    expect(sent).toHaveLength(1);
  }, 90_000);

  it("holds an agent's task when its own turn is the first to find the limit", async () => {
    const worker = (await teamService(db).get(companyId, "@night-owl"))!;
    plan = (ctx) => (ctx.agent.id === worker.agentId ? { fail: SESSION_LIMIT } : {});
    const task = await teamService(db).assign(companyId, worker.tag, { title: "Check the inbox", brief: "Look at the inbox folder and list what is new." }, { userId: "mark" });
    const issueOf = async () => (await db.select().from(issues).where(eq(issues.id, task.issueId)))[0]!;
    // The task is marked blocked first and joins the held list a moment later: wait for the list.
    await waitFor(async () => (await teamService(db).get(companyId, worker.tag))!.heldIssues.includes(task.issueId));
    expect((await issueOf()).status).toBe("blocked");
    expect((await teamService(db).get(companyId, worker.tag))!.heldIssues).toEqual([task.issueId]);
    const [run] = await db.select().from(tethrRouteRuns).where(and(eq(tethrRouteRuns.threadId, worker.threadId), eq(tethrRouteRuns.status, "failed")));
    expect((run!.runMeta as TethrRunMeta).limit).toMatchObject({ kind: "session", brain: "This computer's login" });
    // It isn't reported as the agent's failure: its work waits.
    const reports = await db.select().from(tethrRouteRuns).where(and(eq(tethrRouteRuns.companyId, companyId), eq(tethrRouteRuns.sourceKey, "tethr-agent-report")));
    expect(reports.filter((r) => r.requestText.includes("Check the inbox"))).toEqual([]);
    expect((await bells()).filter((title) => /is out of usage until/.test(title))).toHaveLength(1);
    plan = () => ({});
    await liftHolds(db, new Date(Date.now() + 26 * 3_600_000));
    await waitFor(async () => (await issueOf()).status === "done");
  }, 60_000);

  it("answers a Slack thread whose turn hit a limit in one plain line", async () => {
    const posts: Array<{ channel?: string; threadTs?: string; text: string }> = [];
    setSlackChatPosterForTests(async (message) => {
      posts.push(message);
      return { ok: true };
    });
    plan = () => ({ fail: SESSION_LIMIT });
    const target = { channel: "D0MARK", dm: true, askedBy: "UMARK0001" };
    const hit = await turn(() => runner.send({ companyId, threadId: thread("mark-slack"), text: "What's on today?", fromMemberId: mark.id, slack: target }));
    await waitFor(async () => posts.length > 0);
    expect(posts).toEqual([{ channel: "D0MARK", threadTs: undefined, text: slackLimitText(hit.meta!.limit!.until, ZONE) }]);
    expect(posts[0]!.text).toMatch(/^Claude is out of usage until .+\.$/);
    // Delivered once more by hand, it says the same (never the raw error).
    posts.length = 0;
    await deliverSlackTurn(db, { companyId, threadId: thread("mark-slack"), runId: hit.row.id, target });
    expect(posts[0]!.text).not.toContain("subtype=success");
  });

  it("lets a person link, check and forget their own login, and an admin anyone's", async () => {
    setAuthStatusRunnerForTests(async (configDir) => JSON.stringify({ loggedIn: true, email: configDir ? "alec@example.test" : "mark@example.test", orgName: "Example Co", subscriptionType: "team" }));
    // A member adds a login: it is theirs, whatever they send.
    const added = (await api("alec").post(url("/logins")).send({ label: "Alec", memberId: bea.id }).expect(201)).body as { login: Login; command: string };
    expect(added.login).toMatchObject({ label: "Alec", memberId: alec.id });
    expect(added.command).toBe(`CLAUDE_CONFIG_DIR="${added.login.configDir}" claude auth login`);
    expect(fs.statSync(added.login.configDir!).mode & 0o777).toBe(0o700);
    // An agent's key can't; nor can anyone touch a login that isn't theirs.
    expect((await api("agent").post(url("/logins")).send({ label: "Mine" }).expect(403)).body.error).toContain("Only a person");
    const mine = url(`/logins/${added.login.id}`);
    await api("bea").post(`${mine}/check`).expect(403);
    await api("bea").patch(mine).send({ label: "Bea's now" }).expect(403);
    expect((await api("bea").delete(mine).expect(403)).body.error).toBe("Only an admin or the person this login belongs to can change it.");
    await api("alec").post(url("/logins/mac/check")).expect(403);

    // Its person checks it; what Claude reports is kept.
    const checked = (await api("alec").post(`${mine}/check`).expect(200)).body as { login: Login };
    expect(checked.login.status).toMatchObject({ signedIn: true, email: "alec@example.test", organization: "Example Co", plan: "team" });
    // Only an admin says whose a login is; a member may rename their own.
    await api("alec").patch(mine).send({ memberId: bea.id }).expect(403);
    expect((await api("alec").patch(mine).send({ label: "Alec's seat" }).expect(200)).body.login.label).toBe("Alec's seat");
    await api("mark").patch(mine).send({ memberId: "not-a-person" }).expect(400);
    // An admin adds one for the company (nobody), checks this Mac's, and manages anyone's.
    const company = (await api("mark").post(url("/logins")).send({ label: "Team", memberId: null }).expect(201)).body as { login: Login };
    expect(company.login.memberId).toBeNull();
    expect((await api("mark").post(url("/logins/mac/check")).expect(200)).body.login.status).toMatchObject({ signedIn: true, email: "mark@example.test" });
    await api("mark").post(`${mine}/check`).expect(200);
    await api("mark").delete(url("/logins/mac")).expect(400);

    // Forgetting says how to sign out, and leaves the folder alone.
    const gone = (await api("alec").delete(mine).expect(200)).body as { signOut: string; folder: string };
    expect(gone.signOut).toBe(`CLAUDE_CONFIG_DIR="${added.login.configDir}" claude auth logout`);
    expect(fs.existsSync(gone.folder)).toBe(true);
    expect(listLogins(companyId).map((l) => l.label)).toEqual(["This computer's login", "Team"]);
    await api("alec").delete(mine).expect(404);
  });

  it("keeps where tethr thinks, the key's limit and what happens on a limit an admin's call", async () => {
    process.env.TETHR_COMPANY_API_KEY = COMPANY_KEY;
    const body = { onLimit: "switch", keyForChats: true, keyMonthlyLimitUsd: 120, runsOn: { agents: { kind: "company_key" } } };
    expect((await api("alec").put(url("/brains/settings")).send(body).expect(403)).body.error).toBe("Only an admin can change where tethr thinks.");
    expect((await api("agent").put(url("/brains/settings")).send(body).expect(403)).body.error).toContain("Only a person");
    expect(brainSettings(companyId)).toEqual(DEFAULT_BRAIN_SETTINGS);
    expect((await api("mark").put(url("/brains/settings")).send(body).expect(200)).body.settings).toEqual({ ...DEFAULT_BRAIN_SETTINGS, onLimit: "switch", keyForChats: true, keyMonthlyLimitUsd: 120, runsOn: { agents: KEY_BRAIN } });
    // The change feed says it in plain words: the kind of work by its label, never its key.
    const { recentChanges } = await import("../tethr/facts/changes.ts");
    const moved = (await recentChanges(db, companyId, { limit: 5 })).find((c) => c.summary.startsWith("moved "));
    expect(moved).toMatchObject({ subject: 'Where "Agents" runs', summary: `moved "Agents" from this computer's login to the company key` });
    // Putting a kind of work back on this Mac's login removes its entry.
    expect((await api("mark").put(url("/brains/settings")).send({ runsOn: { agents: { kind: "login", loginId: "mac" } } }).expect(200)).body.settings.runsOn).toEqual({});
  });

  it("shows a member their own login and the company key's totals, and an admin everything", async () => {
    process.env.TETHR_COMPANY_API_KEY = COMPANY_KEY;
    const alecLogin = await loginFor(alec, "Alec");
    await settings({ runsOn: { scheduled: KEY_BRAIN }, keyForChats: true, keyMonthlyLimitUsd: 40 });
    plan = () => ({ costUsd: 1.25 });
    await scheduled(thread("ops-usage"));
    plan = () => ({});
    await say(alec, thread("alec-usage"), "Hello");
    const panel = ["Current session", "42% used", "Resets 3:45pm (America/New_York)", "Current week (all models)", "17% used", "Resets Mon 12:00am"].join("\n");
    const read: Array<string | null> = [];
    setUsageReaderForTests(async (login) => {
      read.push(login.configDir);
      return panel;
    });
    // A reset time that names no zone is in the CLI's clock (this computer's, or TETHR_CLI_TIME_ZONE), like a limit's.
    process.env.TETHR_CLI_TIME_ZONE = "Asia/Tokyo";

    // Asking the CLI takes a few seconds: the page gets what is known at once and is told a reading is on its way.
    const first = (await api("mark").get(url("/usage")).expect(200)).body;
    expect(first.logins[1].usage).toEqual({ windows: null, error: null, readAt: null, pending: true });
    const admin = (await api("mark").get(url("/usage?wait=1")).expect(200)).body;
    expect(admin.admin).toBe(true);
    expect(admin.logins.map((l: { label: string }) => l.label)).toEqual(["This computer's login", "Alec"]);
    expect(admin.logins[0]).toMatchObject({ mac: true, mine: true, canManage: true, owner: { memberId: mark.id, name: "Mark Karam" }, command: "claude auth login" });
    // What runs on each: the admin's chats and every kind of work nobody moved; scheduled work went to the key.
    expect(admin.logins[0].usedFor).toEqual(["Mark's chats", "Agents", "Quick checks", "Sage: planning a study", "Sage: research", "Sage: writing skills"]);
    expect(admin.logins[1]).toMatchObject({ mac: false, mine: false, owner: { memberId: alec.id, name: "Alec Rivera" }, usedFor: ["Alec's chats"] });
    expect(admin.logins[1].usage.windows).toEqual([
      { label: "Session", usedPercent: 42, resetsAt: expect.any(String) },
      { label: "Week", usedPercent: 17, resetsAt: expect.any(String) },
    ]);
    delete process.env.TETHR_CLI_TIME_ZONE;
    const weekReset = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Tokyo", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(admin.logins[1].usage.windows[1].resetsAt));
    expect(weekReset).toBe("Mon 00:00");
    expect(admin.key).toMatchObject({ set: true, spentUsd: 1.25, limitUsd: 40, forChats: true, personCapUsd: 50, mineUsd: 0 });
    expect(admin.runsOn.find((r: { job: string }) => r.job === "scheduled")).toMatchObject({ label: "Scheduled work", brain: KEY_BRAIN, brainLabel: "The company key" });
    expect(admin.brains.map((b: { label: string }) => b.label)).toEqual(["This computer's login", "Alec", "The company key"]);
    expect(admin.byJob.map((b: { key: string }) => b.key).sort()).toEqual(["chat", "scheduled"]);
    expect(admin.allOut).toBeNull();
    expect(read.sort()).toEqual([alecLogin.configDir, null].sort());
    // A reading is kept five minutes: asking again doesn't run the CLI again, and nothing is pending.
    const kept = (await api("mark").get(url("/usage")).expect(200)).body;
    expect(kept.logins[1].usage.windows).toHaveLength(2);
    expect(kept.logins[1].usage).not.toHaveProperty("pending");
    expect(read).toHaveLength(2);

    // A member: their own login and the key's totals. No one else's login, no settings, no breakdown.
    const member = (await api("alec").get(url("/usage")).expect(200)).body;
    expect(member.admin).toBe(false);
    expect(member.logins.map((l: { label: string }) => l.label)).toEqual(["Alec"]);
    expect(member.logins[0]).toMatchObject({ mine: true, canManage: true });
    expect(member.key).toMatchObject({ set: true, spentUsd: 1.25, limitUsd: 40 });
    expect(member).toMatchObject({ runsOn: null, brains: null, byJob: null });
    expect((await api("bea").get(url("/usage")).expect(200)).body.logins).toEqual([]);
    expect((await api("agent").get(url("/usage")).expect(403)).body.error).toContain("Only a person");
    expect((await api("agent").get(url("/usage/hold")).expect(403)).body.error).toContain("Only a person");

    // The pill: only when every brain is out (one model's limit doesn't count).
    expect((await api("alec").get(url("/usage/hold")).expect(200)).body).toEqual({ out: null });
    const soon = new Date(Date.now() + 3_600_000).toISOString();
    const later = new Date(Date.now() + 5 * 3_600_000).toISOString();
    await recordHold(companyId, MAC_BRAIN, { kind: "session", resetsAt: later });
    await recordHold(companyId, { kind: "login", loginId: alecLogin.id }, { kind: "model", model: "opus", resetsAt: soon });
    await recordHold(companyId, KEY_BRAIN, { kind: "key_budget", resetsAt: later });
    expect((await api("alec").get(url("/usage/hold")).expect(200)).body).toEqual({ out: null });
    await recordHold(companyId, { kind: "login", loginId: alecLogin.id }, { kind: "weekly", resetsAt: soon });
    // Back when the first of them has room again.
    expect((await api("alec").get(url("/usage/hold")).expect(200)).body).toEqual({ out: { until: soon } });
    expect((await api("mark").get(url("/usage")).expect(200)).body.logins[1].holds).toEqual(expect.arrayContaining([{ kind: "weekly", model: null, until: soon }]));
  });

  it("counts each login's transcripts in a reset, and the logins store", async () => {
    const login = await loginFor(alec, "Alec");
    const ws = path.join(dir, "workspace");
    const inLogin = transcriptDirFor(ws, os.homedir(), login.configDir!);
    fs.mkdirSync(inLogin, { recursive: true });
    fs.writeFileSync(path.join(inLogin, "session.jsonl"), "{}");
    const plan = await planReset(db, ["WD"]);
    expect(plan.stores.map((f) => path.basename(f))).toContain("logins.json");
    expect(plan.transcriptDirs).toContain(inLogin);
  });
});
