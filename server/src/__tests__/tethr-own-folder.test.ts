import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import type { AdapterExecutionContext, AdapterExecutionResult } from "@paperclipai/adapter-utils";
import { activityLog, authUsers, companyMemberships, createDb, tethrMembers, tethrRouteRuns } from "@paperclipai/db";
import type { TethrRunMeta } from "@paperclipai/shared";
import { initTethrAdapter } from "../tethr/adapter.ts";
import { inOwnFolderNow, pickTurnBrain, sessionOnBrain, turnEnded, turnEnv } from "../tethr/assistant/brains.ts";
import { activeHolds, recordHold } from "../tethr/assistant/limits.ts";
import {
  brainsWereSetUp,
  checkLogin,
  computerFolderStatus,
  getLogin,
  getOwnFolder,
  LoginInputError,
  MAC_BRAIN,
  MAC_LOGIN_ID,
  ownFolderInUse,
  setAuthStatusRunnerForTests,
  signInCommand,
  updateOwnFolder,
  addLogin,
} from "../tethr/assistant/logins.ts";
import { connectorLabel, connectorState, parseMcpList } from "../tethr/assistant/mcp-list.ts";
import {
  accountWords,
  checkOwnFolder,
  connectorsPending,
  connectorsRead,
  makeOwnFolder,
  OWN_FOLDER_SIGN_IN_NOTE,
  ownFolderView,
  readConnectors,
  setMcpListRunnerForTests,
} from "../tethr/assistant/own-folder.ts";
import { assistantRunner, resetAssistantRunnerForTests, setAssistantRunnerForTests } from "../tethr/assistant/runner.ts";
import { loginUsage, setUsageReaderForTests } from "../tethr/assistant/usage.ts";
import { getSession, setSession } from "../tethr/chats.ts";
import { claudeCheck } from "../tethr/connections.ts";
import { lenderOf, loadedOnLogin, noteLoadedOnLogin, setLoan } from "../tethr/connections/loans.ts";
import { recentChanges } from "../tethr/facts/changes.ts";
import { stableThreadId } from "../tethr/ids.ts";
import { seedTethrCore } from "../tethr/seed/tethr-core.ts";
import { validateTeamSpec } from "../tethr/team-spec.ts";
import { teamConnectorLabels, teamService } from "../tethr/team.ts";
import { tethrRoutes } from "../routes/tethr.ts";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { settleBackgroundRuns } from "./helpers/settle-background.js";

// Phase 36: tethr's own Claude sign-in for this computer's login, apart from the
// person's own Claude Code. The folder, its sign-in, its connectors beside the
// computer's own, and the switch: every turn on this computer's login moves to the
// folder together, its conversations and holds start over, and nothing else about
// brains changes. No real Claude runs here: every CLI call and execute() is faked.

const NOW = new Date("2026-12-01T15:00:00Z");
const TEAM_ACCOUNT = { loggedIn: true, authMethod: "claude.ai", email: "tethr@example.test", orgName: "Wandr Team", subscriptionType: "team", accessToken: "never-kept" };
const OWN_ACCOUNT = { loggedIn: true, authMethod: "claude.ai", email: "mark@example.test", orgName: "Wandr", subscriptionType: "max" };

/** What `claude mcp list` really prints (Claude Code 2.1.252), addresses included. */
const COMPUTER_LIST = [
  "Checking MCP server health…",
  "",
  "claude.ai Gmail: https://gmail.mcp.claude.com/mcp - ✔ Connected",
  "claude.ai Google Calendar: https://gcal.mcp.claude.com/mcp - ✔ Connected",
  "claude.ai Mercury: https://mcp.mercury.com/mcp?token=secret-in-query - ✔ Connected",
  "posthog: https://mcp.posthog.com/mcp (HTTP) - ✔ Connected",
  "asana: https://mcp.asana.com/sse (SSE) - ! Needs authentication",
  "local-notes: npx -y notes-server --dir /Users/someone/private - ✗ Failed to connect — spawn npx ENOENT at /Users/someone",
].join("\n");
const OWN_LIST = ["Checking MCP server health…", "", "claude.ai Gmail: https://gmail.mcp.claude.com/mcp - ✔ Connected", "claude.ai Google Calendar: https://gcal.mcp.claude.com/mcp - ! Needs authentication"].join("\n");

describe("what `claude mcp list` says, as names and states", () => {
  it("reads every line the CLI prints, keeping names and states only", () => {
    const servers = parseMcpList(COMPUTER_LIST)!;
    expect(servers).toEqual([
      { name: "claude.ai Gmail", label: "Gmail", state: "connected", claudeAi: true },
      { name: "claude.ai Google Calendar", label: "Google Calendar", state: "connected", claudeAi: true },
      { name: "claude.ai Mercury", label: "Mercury", state: "connected", claudeAi: true },
      // A server added to Claude Code itself keeps its own name until connections/labels.ts names it (the "PostHog" lane).
      { name: "posthog", label: "PostHog", state: "connected", claudeAi: false },
      { name: "asana", label: "asana", state: "needs_auth", claudeAi: false },
      { name: "local-notes", label: "local-notes", state: "failed", claudeAi: false },
    ]);
    // Never an address, a command or a reason: an address can carry a key, a reason can quote anything.
    const kept = JSON.stringify(servers);
    for (const gone of ["https", "token=", "secret-in-query", "npx", "/Users/someone", "ENOENT"]) expect(kept).not.toContain(gone);
  });

  it("knows each status the CLI can show", () => {
    expect(connectorState("✔ Connected")).toBe("connected");
    expect(connectorState("✓ Connected")).toBe("connected");
    expect(connectorState("! Needs authentication")).toBe("needs_auth");
    expect(connectorState("! Connected · tools fetch failed — 401")).toBe("failed");
    expect(connectorState("✗ Failed to connect — timed out")).toBe("failed");
    expect(connectorState("✗ Connection error")).toBe("failed");
    expect(connectorState("- Not configured")).toBe("off");
    expect(connectorState("⏸ Pending approval (run `claude` to approve)")).toBe("off");
    expect(connectorState("⊘ Disabled for this project (re-enable via /mcp)")).toBe("off");
    expect(connectorState("✗ Rejected (see disabledMcpjsonServers in settings)")).toBe("off");
    expect(parseMcpList("broken: https://x.example/mcp - - Not configured")).toEqual([{ name: "broken", label: "broken", state: "off", claudeAi: false }]);
    expect(connectorLabel("claude.ai Google Drive")).toBe("Google Drive");
  });

  it("says none when the folder has none, and can't-tell when it printed something else", () => {
    expect(parseMcpList("No MCP servers configured. Use `claude mcp add` to add a server.\n")).toEqual([]);
    expect(parseMcpList("Checking MCP server health…\n")).toBeNull();
    expect(parseMcpList("Error: something went wrong")).toBeNull();
    // Colour codes and a carriage return don't get in the way.
    expect(parseMcpList("\u001b[32mclaude.ai Gmail\u001b[0m: https://g.example/mcp - ✔ Connected\r\n")).toEqual([{ name: "claude.ai Gmail", label: "Gmail", state: "connected", claudeAi: true }]);
  });
});

describe("tethr's own folder for this computer's login", () => {
  const COMPANY = "33333333-3333-4333-8333-333333333333";
  let dir!: string;
  const saved: Record<string, string | undefined> = {};
  const ENV = ["TETHR_LOGINS_FILE", "TETHR_LOGINS_DIR", "CLAUDE_CONFIG_DIR", "TETHR_COMPANY_API_KEY", "TETHR_ASSISTANT_BILLING"];

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tethr-own-folder-"));
    for (const k of ENV) saved[k] = process.env[k];
    process.env.TETHR_LOGINS_FILE = path.join(dir, "logins.json");
    process.env.TETHR_LOGINS_DIR = path.join(dir, "logins");
    // Stands in for the computer's own Claude folder, with one installed skill.
    process.env.CLAUDE_CONFIG_DIR = path.join(dir, "claude-home");
    fs.mkdirSync(path.join(dir, "claude-home", "skills", "paid-ads"), { recursive: true });
    delete process.env.TETHR_COMPANY_API_KEY;
    delete process.env.TETHR_ASSISTANT_BILLING;
  });
  afterEach(() => {
    setAuthStatusRunnerForTests(null);
    setMcpListRunnerForTests(null);
    setUsageReaderForTests(null);
  });
  afterAll(() => {
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("is made private, with the installed skills linked in, and switched off; making it again changes nothing", async () => {
    expect(getOwnFolder(COMPANY)).toBeNull();
    expect(ownFolderView(COMPANY)).toMatchObject({ made: false, on: false, command: null });
    const { folder, command, note } = await makeOwnFolder(COMPANY, NOW);
    expect(folder).toEqual({ dir: path.join(dir, "logins", "claude-tethr"), on: false, status: null, connectors: null, computerConnectors: null, createdAt: NOW.toISOString(), since: NOW.toISOString() });
    expect(fs.statSync(folder.dir).mode & 0o777).toBe(0o700);
    expect(fs.lstatSync(path.join(folder.dir, "skills")).isSymbolicLink()).toBe(true);
    expect(fs.readdirSync(path.join(folder.dir, "skills"))).toEqual(["paid-ads"]);
    // The command names the folder; the note says what to pick and that the person's own Claude Code stays as it is.
    expect(command).toBe(`CLAUDE_CONFIG_DIR="${folder.dir}" claude auth login`);
    expect(note).toBe(OWN_FOLDER_SIGN_IN_NOTE);
    expect(note).toContain("pick the organization tethr should use");
    expect(note).toContain("Your own Claude Code stays signed in as it is.");
    // Off: this computer's login is the computer's own folder, as before.
    expect(getLogin(COMPANY, MAC_LOGIN_ID)).toMatchObject({ configDir: null });
    expect(signInCommand(getLogin(COMPANY, MAC_LOGIN_ID)!)).toBe("claude auth login");
    const again = await makeOwnFolder(COMPANY, new Date(NOW.getTime() + 60_000));
    expect(again.folder).toEqual(folder);
  });

  it("checks the folder's sign-in through the CLI, apart from the computer's own", async () => {
    const asked: Array<string | null> = [];
    // Under tests nothing is asked unless a test stands in for the CLI.
    expect((await checkOwnFolder(COMPANY, NOW)).status).toBeNull();
    setAuthStatusRunnerForTests(async (configDir) => {
      asked.push(configDir);
      return JSON.stringify(configDir ? { loggedIn: false } : OWN_ACCOUNT);
    });
    expect((await checkOwnFolder(COMPANY, NOW)).status).toMatchObject({ signedIn: false });
    await checkLogin(COMPANY, MAC_LOGIN_ID, NOW);
    setAuthStatusRunnerForTests(async (configDir) => {
      asked.push(configDir);
      return JSON.stringify(configDir ? TEAM_ACCOUNT : OWN_ACCOUNT);
    });
    const checked = await checkOwnFolder(COMPANY, NOW);
    expect(checked.status).toEqual({ checkedAt: NOW.toISOString(), signedIn: true, email: "tethr@example.test", organization: "Wandr Team", plan: "team", error: null });
    expect(asked).toEqual([checked.dir, null, checked.dir]);
    // Each folder keeps its own answer; nothing of a token is kept.
    expect(computerFolderStatus(COMPANY)).toMatchObject({ organization: "Wandr", plan: "max" });
    expect(getLogin(COMPANY, MAC_LOGIN_ID)!.status).toMatchObject({ organization: "Wandr", plan: "max" });
    expect(fs.readFileSync(process.env.TETHR_LOGINS_FILE!, "utf8")).not.toContain("never-kept");
    expect(accountWords(checked.status)).toBe("Wandr Team, team plan");
    await expect(checkOwnFolder("44444444-4444-4444-8444-444444444444")).rejects.toThrow(LoginInputError);
  });

  it("reads both folders' connectors in the background, and keeps them side by side", async () => {
    // Under tests nothing runs unless a test stands in for the CLI.
    expect(readConnectors(COMPANY, NOW)).toEqual({ started: false });
    const asked: Array<string | null> = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    setMcpListRunnerForTests(async (configDir) => {
      asked.push(configDir);
      await gate;
      return configDir ? OWN_LIST : COMPUTER_LIST;
    });
    expect(readConnectors(COMPANY, NOW)).toEqual({ started: true });
    // A second press while they're on their way asks nothing more.
    readConnectors(COMPANY, NOW);
    expect(connectorsPending(COMPANY)).toBe(true);
    expect(ownFolderView(COMPANY).connectors.pending).toBe(true);
    release();
    await connectorsRead(COMPANY);
    expect(connectorsPending(COMPANY)).toBe(false);
    const folder = getOwnFolder(COMPANY)!;
    expect(asked.sort()).toEqual([folder.dir, null].sort());
    expect(folder.connectors).toEqual({
      readAt: NOW.toISOString(),
      error: null,
      servers: [
        { name: "claude.ai Gmail", label: "Gmail", state: "connected", claudeAi: true },
        { name: "claude.ai Google Calendar", label: "Google Calendar", state: "needs_auth", claudeAi: true },
      ],
    });
    expect(folder.computerConnectors!.servers!.map((s) => s.label)).toEqual(["Gmail", "Google Calendar", "Mercury", "PostHog", "asana", "local-notes"]);
    expect(fs.readFileSync(process.env.TETHR_LOGINS_FILE!, "utf8")).not.toContain("secret-in-query");
    // A CLI that isn't there says so, plainly.
    setMcpListRunnerForTests(async () => {
      throw Object.assign(new Error("spawn claude ENOENT"), { code: "ENOENT" });
    });
    readConnectors(COMPANY, NOW);
    await connectorsRead(COMPANY);
    expect(getOwnFolder(COMPANY)!.connectors).toMatchObject({ servers: null, error: expect.stringContaining("isn't installed") });
  });

  it("once switched on, is this computer's login everywhere: the turn's folder, the check, the usage reading and the sign-in command", async () => {
    const folder = getOwnFolder(COMPANY)!;
    const server = { PATH: "/usr/bin", ANTHROPIC_API_KEY: "sk-old-classic", CLAUDE_CODE_OAUTH_TOKEN: "host-token" };
    expect(turnEnv(COMPANY, MAC_BRAIN, server)).toEqual({ ANTHROPIC_API_KEY: "" });
    expect(inOwnFolderNow(COMPANY, MAC_BRAIN)).toBe(false);
    expect(ownFolderInUse()).toBeNull();
    await updateOwnFolder(COMPANY, (f) => ({ ...f!, on: true }));
    // The turn: the folder, and never the computer's own token or the old key.
    expect(turnEnv(COMPANY, MAC_BRAIN, server)).toEqual({ ANTHROPIC_API_KEY: "", CLAUDE_CODE_OAUTH_TOKEN: "", CLAUDE_CONFIG_DIR: folder.dir });
    // Even with the old API billing switch on, the folder's own sign-in is what runs.
    expect(turnEnv(COMPANY, MAC_BRAIN, { ...server, TETHR_ASSISTANT_BILLING: "api" })).toMatchObject({ ANTHROPIC_API_KEY: "", CLAUDE_CONFIG_DIR: folder.dir });
    expect(inOwnFolderNow(COMPANY, MAC_BRAIN)).toBe(true);
    expect(ownFolderInUse()).toBe(folder.dir);
    const mac = getLogin(COMPANY, MAC_LOGIN_ID)!;
    expect(mac).toMatchObject({ id: "mac", label: "This computer's login", configDir: folder.dir, memberId: null, status: { organization: "Wandr Team", plan: "team" } });
    expect(signInCommand(mac)).toBe(`CLAUDE_CONFIG_DIR="${folder.dir}" claude auth login`);
    // Check on this computer's login asks the folder, and keeps the answer there.
    const asked: Array<string | null> = [];
    setAuthStatusRunnerForTests(async (configDir) => {
      asked.push(configDir);
      return JSON.stringify({ ...TEAM_ACCOUNT, email: "second@example.test" });
    });
    await checkLogin(COMPANY, MAC_LOGIN_ID, NOW);
    expect(asked).toEqual([folder.dir]);
    expect(getOwnFolder(COMPANY)!.status!.email).toBe("second@example.test");
    expect(computerFolderStatus(COMPANY)!.email).toBe("mark@example.test");
    // The usage reader reads the folder, and a reading of the other folder isn't shown for it.
    const read: Array<string | null> = [];
    setUsageReaderForTests(async (login) => {
      read.push(login.configDir);
      return "Current session\n10% used";
    });
    await loginUsage(COMPANY, getLogin(COMPANY, MAC_LOGIN_ID)!, { wait: true });
    expect(read).toEqual([folder.dir]);
    // Setup's "Claude is signed in" row names the folder's account and command.
    expect(claudeCheck([getLogin(COMPANY, MAC_LOGIN_ID)!], false)).toMatchObject({ ok: true, detail: "This computer's login: second@example.test, team plan" });
    expect(claudeCheck([{ ...getLogin(COMPANY, MAC_LOGIN_ID)!, status: { ...mac.status!, signedIn: false } }], false).detail).toBe(`Not signed in. In a terminal on this computer, run: CLAUDE_CONFIG_DIR="${folder.dir}" claude auth login`);
    await updateOwnFolder(COMPANY, (f) => ({ ...f!, on: false }));
    expect(turnEnv(COMPANY, MAC_BRAIN, server)).toEqual({ ANTHROPIC_API_KEY: "" });
    expect(getLogin(COMPANY, MAC_LOGIN_ID)!.status!.email).toBe("mark@example.test");
  });

  it("runs the classic engine's Claude Code backend in the folder too, once it is switched on", async () => {
    // A stand-in CLI that answers with the Claude folder it was started in.
    const fake = path.join(dir, "fake-claude.mjs");
    fs.writeFileSync(fake, `#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify({ result: JSON.stringify({ tag: "@tethr", reason: process.env.CLAUDE_CONFIG_DIR || "default" }), usage: {} }));\n`, { mode: 0o755 });
    const before = process.env.TETHR_CLAUDE_CODE_BIN;
    process.env.TETHR_CLAUDE_CODE_BIN = fake;
    try {
      vi.resetModules();
      const { ClaudeCodeProvider } = await import("../tethr/llm/claude-code.ts");
      const ask = async () => (await new ClaudeCodeProvider().classify({ layer: "helm", actorTag: "@tethr", request: "hi", options: [{ tag: "@tethr", description: "d", when: [] }] })).reason;
      expect(await ask()).toBe(path.join(dir, "claude-home"));
      await updateOwnFolder(COMPANY, (f) => ({ ...f!, on: true }));
      expect(await ask()).toBe(getOwnFolder(COMPANY)!.dir);
      await updateOwnFolder(COMPANY, (f) => ({ ...f!, on: false }));
      expect(await ask()).toBe(path.join(dir, "claude-home"));
    } finally {
      if (before === undefined) delete process.env.TETHR_CLAUDE_CODE_BIN;
      else process.env.TETHR_CLAUDE_CODE_BIN = before;
      vi.resetModules();
    }
  });

  it("resumes a conversation on this computer's login only in the folder it was made in", () => {
    expect(sessionOnBrain({ brain: "login:mac" }, MAC_BRAIN, false)).toBe(true);
    expect(sessionOnBrain({}, MAC_BRAIN, false)).toBe(true);
    expect(sessionOnBrain({ brain: "login:mac" }, MAC_BRAIN, true)).toBe(false);
    expect(sessionOnBrain({ brain: "login:mac", inOwnFolder: true }, MAC_BRAIN, true)).toBe(true);
    expect(sessionOnBrain({ brain: "login:mac", inOwnFolder: true }, MAC_BRAIN, false)).toBe(false);
    // Another login's sessions are as they were.
    expect(sessionOnBrain({ brain: "login:abc" }, { kind: "login", loginId: "abc" })).toBe(true);
    expect(sessionOnBrain({ brain: "key" }, { kind: "company_key" })).toBe(true);
  });
});

const support = await getEmbeddedPostgresTestSupport();
const describePg = support.supported ? describe : describe.skip;
const line = (o: unknown) => JSON.stringify(o) + "\n";
const USAGE = { input_tokens: 120, cache_creation_input_tokens: 4_000, cache_read_input_tokens: 30_000, output_tokens: 600 };

describePg("switching tethr onto its own sign-in, on real turns", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let dir!: string;
  let companyId!: string;
  let runner!: ReturnType<typeof assistantRunner>;
  let mark!: typeof tethrMembers.$inferSelect;
  let alec!: typeof tethrMembers.$inferSelect;
  let bea!: typeof tethrMembers.$inferSelect;
  const calls: AdapterExecutionContext[] = [];

  const envOf = (ctx: AdapterExecutionContext) => (ctx.config as { env: Record<string, string> }).env;
  const folderOf = (ctx: AdapterExecutionContext) => envOf(ctx).CLAUDE_CONFIG_DIR ?? null;

  const fakeExecute = async (ctx: AdapterExecutionContext): Promise<AdapterExecutionResult> => {
    calls.push(ctx);
    const sessionId = (ctx.runtime.sessionId as string | null) ?? `sess-${calls.length}`;
    const base = { signal: null, timedOut: false, sessionId, model: "claude-sonnet-5", provider: "anthropic", biller: "anthropic", billingType: "subscription" } as const;
    await ctx.onLog("stdout", line({ type: "system", subtype: "init", session_id: sessionId, model: "claude-sonnet-5" }));
    await ctx.onLog("stdout", line({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Done." } } }));
    await ctx.onLog("stdout", line({ type: "result", result: "Done.", is_error: false, session_id: sessionId, usage: USAGE }));
    return { ...base, exitCode: 0, sessionParams: { sessionId, cwd: String(ctx.config.cwd) }, usage: { inputTokens: 120, cachedInputTokens: 30_000, outputTokens: 600 }, costUsd: 0, summary: "Done." };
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
  let apps!: Record<"mark" | "alec" | "agent", express.Express>;
  const api = (who: keyof typeof apps) => request(apps[who]);
  const url = (p: string) => `/api/tethr/${companyId}/logins/mac/own-folder${p}`;

  async function waitDone(runId: string) {
    for (let i = 0; i < 400; i++) {
      const [row] = await db.select().from(tethrRouteRuns).where(eq(tethrRouteRuns.id, runId));
      if (row && ["done", "failed", "stopped"].includes(row.status)) return row;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("turn never finished");
  }
  async function turn(start: () => Promise<{ routeRunId: string }>) {
    const { routeRunId } = await start();
    const row = await waitDone(routeRunId);
    const ran = calls.filter((c) => c.runId === routeRunId);
    return { row, ctx: ran[ran.length - 1], meta: row.runMeta as TethrRunMeta | null };
  }
  const say = (who: typeof tethrMembers.$inferSelect, threadId: string, text: string) => turn(() => runner.send({ companyId, threadId, text, fromMemberId: who.id }));
  const scheduled = (threadId: string) => turn(() => runner.send({ companyId, threadId, text: "Scheduled: Morning brief", kind: "system", job: "scheduled" }));
  async function savedSession(threadId: string, sessionId: string) {
    for (let i = 0; i < 100 && getSession(companyId, threadId)?.sessionId !== sessionId; i++) await new Promise((r) => setTimeout(r, 20));
    return getSession(companyId, threadId);
  }
  const thread = (name: string) => stableThreadId(`own-folder-${name}`, companyId);
  const folderDir = () => path.join(dir, "logins", "claude-tethr");

  /** The folder made, signed in to the Team account (through the fake CLI), and switched on by Mark. */
  async function switchOn() {
    await api("mark").post(url("")).expect(201);
    setAuthStatusRunnerForTests(async (configDir) => JSON.stringify(configDir ? TEAM_ACCOUNT : OWN_ACCOUNT));
    return (await api("mark").post(url("/switch")).send({ on: true }).expect(200)).body as { changed: boolean; sessionsStartedOver: number };
  }

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tethr-own-folder-pg-"));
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
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-tethr-own-folder-");
    db = createDb(tempDb.connectionString);
    companyId = (await seedTethrCore(db)).companyId;
    initTethrAdapter(db);
    [mark] = await db.insert(tethrMembers).values({ companyId, name: "Mark Karam", position: "founder", title: "Founder", role: "admin", userId: "u-mark" }).returning();
    [alec] = await db.insert(tethrMembers).values({ companyId, name: "Alec Rivera", position: "coo", title: "COO", role: "member", userId: "u-alec" }).returning();
    [bea] = await db.insert(tethrMembers).values({ companyId, name: "Bea Lind", position: "growth", title: "Growth", role: "member", userId: "u-bea" }).returning();
    const now = new Date();
    for (const m of [mark, alec, bea]) {
      await db.insert(authUsers).values({ id: m.userId!, name: m.name, email: `${m.userId}@example.test`, emailVerified: false, createdAt: now, updatedAt: now });
      await db.insert(companyMemberships).values({ companyId, principalType: "user", principalId: m.userId!, status: "active", membershipRole: "operator" });
    }
    apps = { mark: appFor(session("u-mark", "owner")), alec: appFor(session("u-alec", "operator")), agent: appFor({ type: "agent", agentId: "00000000-0000-4000-8000-000000000001", companyId }) };
  }, 60_000);

  afterAll(async () => {
    await settleBackgroundRuns(db);
    setAuthStatusRunnerForTests(null);
    setMcpListRunnerForTests(null);
    setUsageReaderForTests(null);
    setAssistantRunnerForTests(null);
    resetAssistantRunnerForTests();
    await tempDb?.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    resetAssistantRunnerForTests();
    runner = assistantRunner(db, { execute: fakeExecute });
    setAssistantRunnerForTests(runner);
    calls.length = 0;
    setAuthStatusRunnerForTests(null);
    setMcpListRunnerForTests(null);
    // Each test starts with no added login, no own folder record, no holds and no saved conversations.
    fs.rmSync(process.env.TETHR_LOGINS_FILE!, { force: true });
    fs.rmSync(process.env.TETHR_CHATS_FILE!, { force: true });
  });

  it("is an admin's or this computer's login's person's to change: never another member's or an agent's", async () => {
    expect((await api("alec").post(url("")).expect(403)).body.error).toBe("Only an admin or the person this computer's login belongs to can give tethr its own sign-in.");
    for (const p of ["/check", "/connectors", "/switch"]) await api("alec").post(url(p)).send({ on: true }).expect(403);
    expect((await api("agent").post(url("")).expect(403)).body.error).toContain("Only a person");
    for (const p of ["/check", "/connectors", "/switch"]) expect((await api("agent").post(url(p)).send({ on: true }).expect(403)).body.error).toContain("Only a person");
    expect(getOwnFolder(companyId)).toBeNull();
    // Before it is made there is nothing to check or switch.
    expect((await api("mark").post(url("/check")).expect(409)).body.error).toBe("tethr has no folder of its own yet. Make it first.");
    await api("mark").post(url("/switch")).send({ on: "yes" }).expect(400);
  });

  it("is made, checked and compared from the Integrations page, and refuses to switch while signed out", async () => {
    const made = (await api("mark").post(url("")).expect(201)).body;
    expect(made.command).toBe(`CLAUDE_CONFIG_DIR="${folderDir()}" claude auth login`);
    expect(made.note).toBe(OWN_FOLDER_SIGN_IN_NOTE);
    expect(made.ownFolder).toMatchObject({ made: true, on: false, status: null, command: made.command });
    expect(fs.statSync(folderDir()).mode & 0o777).toBe(0o700);
    // Not signed in yet: the switch is refused and nothing moves.
    setAuthStatusRunnerForTests(async (configDir) => JSON.stringify(configDir ? { loggedIn: false } : OWN_ACCOUNT));
    expect((await api("mark").post(url("/switch")).send({ on: true }).expect(409)).body.error).toBe("tethr's own folder isn't signed in yet. Run the sign-in command in Terminal, then press Check.");
    expect(getOwnFolder(companyId)).toMatchObject({ on: false, status: { signedIn: false } });
    expect(getLogin(companyId, MAC_LOGIN_ID)!.configDir).toBeNull();
    // Signed in to the Team account in the browser: Check says so.
    setAuthStatusRunnerForTests(async (configDir) => JSON.stringify(configDir ? TEAM_ACCOUNT : OWN_ACCOUNT));
    expect((await api("mark").post(url("/check")).expect(200)).body.ownFolder.status).toMatchObject({ signedIn: true, organization: "Wandr Team", plan: "team" });
    // Connectors: answered at once, read in the background.
    setMcpListRunnerForTests(async (configDir) => (configDir ? OWN_LIST : COMPUTER_LIST));
    const asked = (await api("mark").post(url("/connectors")).expect(202)).body;
    expect(asked.ownFolder.connectors.pending).toBe(true);
    await connectorsRead(companyId);
    const usage = (await api("mark").get(`/api/tethr/${companyId}/usage`).expect(200)).body;
    const mac = usage.logins.find((l: { id: string }) => l.id === "mac");
    expect(mac.ownFolder).toMatchObject({ made: true, on: false, connectors: { pending: false } });
    expect(mac.ownFolder.connectors.own.servers.map((s: { label: string }) => s.label)).toEqual(["Gmail", "Google Calendar"]);
    expect(mac.ownFolder.connectors.computer.servers).toHaveLength(6);
    // Off: this computer's login still signs in as the computer does.
    expect(mac.command).toBe("claude auth login");
    // A member who doesn't manage this computer's login never sees it (nor its folder).
    expect((await api("alec").get(`/api/tethr/${companyId}/usage`).expect(200)).body.logins.some((l: { id: string }) => l.id === "mac")).toBe(false);
  });

  it("moves every turn on this computer's login to the folder together, and starts their conversations over", async () => {
    // Before: Mark's chat, a teammate's chat and scheduled work all run on the computer's own folder.
    const main = companyId;
    const before = await say(mark, main, "Our budget is small.");
    expect(folderOf(before.ctx!)).toBeNull();
    const sessionBefore = await savedSession(main, "sess-1");
    expect(sessionBefore).toMatchObject({ brain: "login:mac" });
    expect(sessionBefore).not.toHaveProperty("inOwnFolder");
    const alecBefore = await say(alec, thread("alec"), "Hello from Alec");
    expect(folderOf(alecBefore.ctx!)).toBeNull();
    await savedSession(thread("alec"), "sess-2");
    await recordHold(companyId, MAC_BRAIN, { kind: "session", resetsAt: new Date(Date.now() + 3_600_000).toISOString() });
    // What loaded on the computer's own sign-in (PostHog wasn't there).
    await noteLoadedOnLogin(companyId, MAC_LOGIN_ID, { Gmail: "connected", PostHog: "missing" });
    expect(Object.keys(loadedOnLogin(companyId, MAC_LOGIN_ID))).toEqual(["Gmail", "PostHog"]);

    // The computer's own sign-in, as Check last saw it (the feed names the account it leaves).
    setAuthStatusRunnerForTests(async (configDir) => JSON.stringify(configDir ? TEAM_ACCOUNT : OWN_ACCOUNT));
    await checkLogin(companyId, MAC_LOGIN_ID);
    const switched = await switchOn();
    expect(switched).toMatchObject({ changed: true, sessionsStartedOver: 2 });
    // The holds were the other account's limits, and what loaded there says nothing about this one.
    expect(activeHolds(companyId)).toEqual([]);
    expect(loadedOnLogin(companyId, MAC_LOGIN_ID)).toEqual({});
    // Nothing else about brains changed: not "set up", the same person's, nothing lent moved.
    expect(brainsWereSetUp(companyId)).toBe(false);
    expect(getLogin(companyId, MAC_LOGIN_ID)).toMatchObject({ memberId: null, configDir: folderDir() });
    expect(getSession(companyId, main)).toBeNull();
    expect(getSession(companyId, thread("alec"))).toBeNull();

    // After: each runs in the folder, fresh, with the recap of what was said.
    const after = await say(mark, main, "What did I say?");
    expect(folderOf(after.ctx!)).toBe(folderDir());
    expect(envOf(after.ctx!).CLAUDE_CODE_OAUTH_TOKEN ?? "").toBe("");
    expect(after.ctx!.runtime.sessionId).toBeNull();
    expect(String(after.ctx!.context.tethrPrompt)).toContain("Earlier in this conversation");
    expect(String(after.ctx!.context.tethrPrompt)).toContain("Our budget is small.");
    // This computer's login is still what it ran on, by name: nothing for the record to say.
    expect(after.meta).not.toHaveProperty("brain");
    const made = await savedSession(main, after.ctx!.runtime.sessionId ?? `sess-${calls.length}`);
    expect(made).toMatchObject({ brain: "login:mac", inOwnFolder: true });
    const resumed = await say(mark, main, "And now?");
    expect(resumed.ctx!.runtime.sessionId).toBe(made!.sessionId);
    const alecAfter = await say(alec, thread("alec"), "Still here");
    expect(folderOf(alecAfter.ctx!)).toBe(folderDir());
    const work = await scheduled(thread("ops"));
    expect(folderOf(work.ctx!)).toBe(folderDir());

    // A conversation saved by a turn that started before the switch (in the other folder) isn't resumed.
    await setSession(companyId, thread("late"), { sessionId: "sess-old-folder", sessionParams: null, lastTurnAt: new Date().toISOString(), contextTokens: 10, model: "sonnet", brain: "login:mac" });
    const late = await say(mark, thread("late"), "Carry on");
    expect(late.ctx!.runtime.sessionId).toBeNull();

    // The change feed and the activity log say who switched and to what account: names only, never an email.
    const [change] = (await recentChanges(db, companyId, { limit: 10 })).filter((c) => c.subject === "This computer's login");
    expect(change).toMatchObject({
      actorKind: "person",
      actor: "Mark Karam",
      kind: "setting",
      how: "by_hand",
      fromValue: "the computer's own Claude Code sign-in (Wandr, max plan)",
      toValue: "tethr's own sign-in (Wandr Team, team plan)",
      summary: "moved this computer's login onto tethr's own Claude sign-in (Wandr Team, team plan): its saved conversations start over, and the computer's own Claude Code sign-in isn't touched",
    });
    const [logged] = await db.select().from(activityLog).where(and(eq(activityLog.companyId, companyId), eq(activityLog.action, "tethr_own_folder_switched")));
    expect(logged!.details).toMatchObject({ on: true, account: "Wandr Team, team plan", sessionsStartedOver: 2 });
    expect(JSON.stringify([change, logged])).not.toContain("tethr@example.test");

    // Switching again is a no-op.
    expect((await api("mark").post(url("/switch")).send({ on: true }).expect(200)).body).toMatchObject({ changed: false, sessionsStartedOver: 0 });

    // Back: the computer's own folder again, conversations start over again, and the folder stays signed in.
    const back = (await api("mark").post(url("/switch")).send({ on: false }).expect(200)).body;
    expect(back).toMatchObject({ changed: true, ownFolder: { made: true, on: false, status: { signedIn: true, organization: "Wandr Team" } } });
    expect(back.sessionsStartedOver).toBeGreaterThan(0);
    expect(fs.existsSync(folderDir())).toBe(true);
    const home = await say(mark, main, "Back home?");
    expect(folderOf(home.ctx!)).toBeNull();
    expect(home.ctx!.runtime.sessionId).toBeNull();
    const [backChange] = (await recentChanges(db, companyId, { limit: 10 })).filter((c) => c.subject === "This computer's login");
    expect(backChange!.summary).toBe("moved this computer's login back to the computer's own Claude Code sign-in (Wandr, max plan): its saved conversations start over, and tethr's own sign-in stays in its folder");
  });

  it("keeps an agent that borrows from this computer's login on it, now in the folder", async () => {
    const team = teamService(db);
    const spec = { name: "Inbox Helper", title: "Inbox", mission: "Reads the inbox.", instructions: "Read the inbox carefully and report what needs an answer.", connectors: ["Tethr tools", "Gmail"] };
    const agent = await team.create(companyId, validateTeamSpec(spec, { takenTags: await team.takenTags(companyId), connectors: teamConnectorLabels(companyId) }), { userId: "u-mark", via: "approval" }, { lead: null });
    await setLoan(companyId, { loginId: MAC_LOGIN_ID, label: "Gmail", agentTag: agent.tag, lent: true, for: { agentId: agent.agentId, memberId: mark.id } });
    expect(lenderOf(companyId, agent.tag)).toBe(MAC_LOGIN_ID);
    await switchOn();
    // The loan is still from this computer's login: the agent moves with it.
    expect(lenderOf(companyId, agent.tag)).toBe(MAC_LOGIN_ID);
    const ran = await say(mark, agent.threadId, "Anything urgent?");
    expect(ran.row.status).toBe("done");
    expect(folderOf(ran.ctx!)).toBe(folderDir());
  });

  it("keeps a teammate's own login as it was", async () => {
    const beaLogin = (await addLogin(companyId, { label: "Bea", memberId: bea.id })).login;
    await switchOn();
    const own = await say(bea, thread("bea"), "Hello from Bea");
    expect(folderOf(own.ctx!)).toBe(beaLogin.configDir);
    expect(own.meta!.brain).toEqual({ kind: "login", loginId: beaLogin.id, label: "Bea" });
  });

  it("never puts the new account on hold, or signs it out, for a turn that started on the other one", async () => {
    const choice = { model: "sonnet", effort: "auto", why: { model: "default", effort: "default" } } as never;
    const input = { companyId, threadId: thread("cross"), job: "scheduled" as const, choice, row: { sourceKey: "chat-system", requestedByMemberId: null }, agent: null };
    const picked = await pickTurnBrain(db, input);
    if (!picked.ok) throw new Error("expected a brain");
    expect(picked.ownFolder).toBe(false);
    await switchOn();
    const ended = await turnEnded(db, {
      ...input,
      picked,
      actorId: "00000000-0000-4000-8000-000000000001",
      result: null,
      crash: null,
      text: "",
      cliSaid: "You've hit your session limit · resets 3:45pm",
      events: [],
      hadSteps: false,
      stopped: false,
      failed: true,
      retried: false,
      apiUsd: null,
    });
    // The turn says what happened to it, and nothing holds the account tethr uses now.
    expect(ended.limited).toBe(true);
    expect(activeHolds(companyId)).toEqual([]);
    const signedOut = await turnEnded(db, { ...input, picked, actorId: "x", result: { exitCode: 1, signal: null, timedOut: false, errorMessage: "Please run `claude login`", errorCode: "claude_auth_required" } as AdapterExecutionResult, crash: null, text: "", cliSaid: "", events: [], hadSteps: false, stopped: false, failed: true, retried: false, apiUsd: null });
    // Its sign-in card names the folder it ran in (the computer's own), and the new one stays signed in.
    expect(signedOut.meta.signIn).toMatchObject({ reason: "needs_sign_in", command: "claude auth login" });
    expect(getLogin(companyId, MAC_LOGIN_ID)!.status).toMatchObject({ signedIn: true, organization: "Wandr Team" });
    // A turn that started in the folder holds it, as before.
    const inFolder = await pickTurnBrain(db, input);
    if (!inFolder.ok) throw new Error("expected a brain");
    expect(inFolder.ownFolder).toBe(true);
    await turnEnded(db, { ...input, picked: inFolder, actorId: "x", result: null, crash: null, text: "", cliSaid: "You've hit your session limit · resets 3:45pm", events: [], hadSteps: false, stopped: false, failed: true, retried: false, apiUsd: null });
    expect(activeHolds(companyId).map((h) => h.brain)).toEqual(["login:mac"]);
  });
});
