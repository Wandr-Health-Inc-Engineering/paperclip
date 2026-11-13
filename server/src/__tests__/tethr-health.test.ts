import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { companies, createDb, tethrRouteRuns } from "@paperclipai/db";
import { TURN_CUT_OFF_ERROR } from "../tethr/assistant/restart.ts";
import { clearHolds, recordHold } from "../tethr/assistant/limits.ts";
import { MAC_BRAIN } from "../tethr/assistant/logins.ts";
import { runBackup } from "../tethr/backup.ts";
import {
  agentsCheck,
  backupCheck,
  brainsCheck,
  chatCheck,
  claudeCliCheck,
  databaseCheck,
  driveCheck,
  durationWords,
  overallStatus,
  slackCheck,
  storesCheck,
  type HealthCheck,
} from "../tethr/health/checks.ts";
import { __resetHealthCache, chatTurnCounts, checksFrom, deepHealthCheck, type DeepHealth, type HealthFacts } from "../tethr/observability.ts";
import { instanceStores } from "../tethr/reset.ts";
import { seedTethrCore } from "../tethr/seed/tethr-core.ts";
import { connectStores, disconnectStores } from "../tethr/store-mirror.ts";
import { setThrottle } from "../tethr/throttle.ts";
import { tethrRoutes } from "../routes/tethr.ts";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";

// Phase 34, second half: health that sees the chat, alerts that reach people,
// the Slack safety items, what the logs keep, and the size of a message.

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const NOW = new Date("2026-11-12T18:00:00.000Z");

describe("each health check: ok, warn and bad", () => {
  it("the database and the Claude CLI are there or they aren't", () => {
    expect(databaseCheck(true)).toMatchObject({ key: "database", status: "ok" });
    expect(databaseCheck(false)).toMatchObject({ status: "bad", detail: "The database isn't answering, so nothing can be read or saved." });
    expect(claudeCliCheck(true)).toMatchObject({ key: "claude_cli", status: "ok" });
    expect(claudeCliCheck(false)).toMatchObject({ status: "bad", detail: "The Claude CLI can't be found, so no chat turn can run." });
  });

  it("the brains: signed out or out of usage warns, nothing left to run on is bad", () => {
    const fine = { logins: 2, signedOut: 0, keySet: false, onHold: 0, allOut: false };
    expect(brainsCheck(fine)).toMatchObject({ key: "brains", status: "ok" });
    expect(brainsCheck({ ...fine, onHold: 1 })).toMatchObject({ status: "warn", detail: "1 Claude login or key is out of usage until a limit resets." });
    expect(brainsCheck({ ...fine, signedOut: 1 })).toMatchObject({ status: "warn", detail: "1 Claude login is signed out." });
    expect(brainsCheck({ ...fine, signedOut: 2 })).toMatchObject({ status: "bad", detail: "Claude is signed out, so no chat turn can run until someone signs in again." });
    // Every login signed out, but the company key still runs turns.
    expect(brainsCheck({ ...fine, signedOut: 2, keySet: true })).toMatchObject({ status: "warn", detail: "2 Claude logins are signed out." });
    expect(brainsCheck({ ...fine, onHold: 2, allOut: true })).toMatchObject({ status: "bad" });
  });

  it("chat turns: failures against the total in the last 30 minutes", () => {
    expect(chatCheck({ total: 0, failed: 0 })).toMatchObject({ key: "chat", status: "ok", detail: "No chat turn finished in the last 30 minutes." });
    expect(chatCheck({ total: 12, failed: 0 })).toMatchObject({ status: "ok", detail: "12 chat turns finished in the last 30 minutes and none failed." });
    expect(chatCheck({ total: 14, failed: 2 })).toMatchObject({ status: "warn", detail: "2 of 14 chat turns failed in the last 30 minutes." });
    // Three failures out of many is a warning; three or more that are at least half is bad.
    expect(chatCheck({ total: 20, failed: 3 })).toMatchObject({ status: "warn" });
    expect(chatCheck({ total: 5, failed: 3 })).toMatchObject({ status: "bad", detail: "3 of 5 chat turns failed in the last 30 minutes." });
    expect(chatCheck({ total: 2, failed: 2 })).toMatchObject({ status: "warn" });
  });

  it("Slack: Socket Mode connected, or Events set up", () => {
    const off = { botToken: false, socketMode: false, socketConnected: false, starting: false, signingSecret: false };
    expect(slackCheck(off)).toMatchObject({ key: "slack", status: "warn" });
    expect(slackCheck({ ...off, botToken: true })).toMatchObject({ status: "warn", detail: "tethr can post to Slack but can't hear it: no app token or signing secret is set." });
    expect(slackCheck({ ...off, botToken: true, signingSecret: true })).toMatchObject({ status: "ok" });
    expect(slackCheck({ ...off, botToken: true, socketMode: true, socketConnected: true })).toMatchObject({ status: "ok" });
    expect(slackCheck({ ...off, botToken: true, socketMode: true, starting: true })).toMatchObject({ status: "warn", detail: "Slack is still connecting after a restart." });
    expect(slackCheck({ ...off, botToken: true, socketMode: true })).toMatchObject({ status: "bad", detail: "The connection to Slack is down, so tethr can't hear messages sent there." });
  });

  it("the Drive folder counts only when one is set", () => {
    expect(driveCheck({ configured: false, reachable: false })).toMatchObject({ key: "drive", status: "ok" });
    expect(driveCheck({ configured: true, reachable: true })).toMatchObject({ status: "ok", detail: "The shared Drive folder is reachable." });
    expect(driveCheck({ configured: true, reachable: false })).toMatchObject({ status: "bad" });
  });

  it("tethr's own files: lost is bad, no mirror warns", () => {
    expect(storesCheck({ lost: 0, mirrored: true })).toMatchObject({ key: "stores", status: "ok" });
    expect(storesCheck({ lost: 0, mirrored: false })).toMatchObject({ status: "warn" });
    expect(storesCheck({ lost: 1, mirrored: true })).toMatchObject({
      status: "bad",
      detail: "1 of tethr's own files couldn't be read and is failing safe until an admin clears it on the Integrations page.",
    });
    expect(storesCheck({ lost: 2, mirrored: true }).detail).toContain("are failing safe until an admin clears them");
  });

  it("backups: how old the last one is, and whether a copy leaves the computer", () => {
    const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
    expect(backupCheck({ lastAt: null, copy: "none" }, NOW)).toMatchObject({ key: "backup", status: "warn", detail: "No backup has been made yet. One is made every hour." });
    expect(backupCheck({ lastAt: ago(12 * MINUTE), copy: "ok" }, NOW)).toMatchObject({ status: "ok", detail: "The last backup was 12 minutes ago, and a copy leaves this computer." });
    expect(backupCheck({ lastAt: ago(12 * MINUTE), copy: "none" }, NOW)).toMatchObject({ status: "warn", detail: "The last backup was 12 minutes ago, but backups stay on this computer." });
    expect(backupCheck({ lastAt: ago(12 * MINUTE), copy: "failing" }, NOW)).toMatchObject({ status: "warn" });
    expect(backupCheck({ lastAt: ago(2 * HOUR), copy: "ok" }, NOW)).toMatchObject({ status: "warn", detail: "The last backup is 2 hours old; one should be made every hour." });
    expect(backupCheck({ lastAt: ago(5 * HOUR), copy: "ok" }, NOW)).toMatchObject({ status: "bad", detail: "The last backup is 5 hours old; one should be made every hour." });
  });

  it("paused agents warn", () => {
    expect(agentsCheck({ companies: 1, paused: 0 })).toMatchObject({ key: "agents", status: "ok" });
    expect(agentsCheck({ companies: 1, paused: 1 })).toMatchObject({ status: "warn", detail: "The agents are paused: no scheduled work or chat turn runs until someone resumes them." });
    expect(agentsCheck({ companies: 3, paused: 1 }).detail).toContain("at 1 of 3 companies");
  });

  it("says durations in plain words and takes the worst check as the whole", () => {
    expect([durationWords(20 * 1000), durationWords(12 * MINUTE), durationWords(2 * HOUR), durationWords(72 * HOUR)]).toEqual(["1 minute", "12 minutes", "2 hours", "3 days"]);
    const of = (...statuses: HealthCheck["status"][]) => overallStatus(statuses.map((status, i) => ({ key: `c${i}`, name: "c", status, detail: "" })));
    expect([of("ok", "ok"), of("ok", "warn"), of("warn", "bad", "ok")]).toEqual(["ok", "warn", "bad"]);
  });

  it("leaves out what needs the database while the database is down", () => {
    const facts: HealthFacts = {
      database: false,
      claudeCli: true,
      chat: null,
      slack: { botToken: false, socketMode: false, socketConnected: false, starting: false, signingSecret: false },
      drive: { configured: false, reachable: false },
      stores: { lost: 0, mirrored: false },
      backup: { lastAt: null, copy: "none" },
      agents: null,
      brains: null,
    };
    expect(checksFrom(facts, NOW).map((c) => c.key)).toEqual(["database", "claude_cli", "slack", "drive", "stores", "backup"]);
  });
});

const support = await getEmbeddedPostgresTestSupport();
const describePg = support.supported ? describe : describe.skip;

describePg("health on a real database", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let dir!: string;
  let companyId!: string;
  let app!: express.Express;
  const savedEnv: Record<string, string | undefined> = {};
  const setEnv = (name: string, value: string | undefined) => {
    if (!(name in savedEnv)) savedEnv[name] = process.env[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };

  const check = (health: DeepHealth, key: string) => health.checks.find((c) => c.key === key)!;
  const fresh = () => deepHealthCheck(db, { fresh: true });

  async function addTurn(values: Partial<typeof tethrRouteRuns.$inferInsert>) {
    await db.insert(tethrRouteRuns).values({ companyId, requestText: "a private question about a customer", invocationSource: "chat", status: "done", ...values });
  }

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tethr-health-"));
    for (const ref of instanceStores()) setEnv(ref.envVar, path.join(dir, ref.name));
    setEnv("TETHR_ASSISTANT_HOME", path.join(dir, "home"));
    setEnv("TETHR_BACKUP_DIR", path.join(dir, "backups"));
    setEnv("TETHR_BACKUP_COPY_DIR", undefined);
    for (const name of ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "SLACK_SIGNING_SECRET", "TETHR_MIRROR_DIR", "TETHR_MIRROR_ALLOW_TEST", "TETHR_COMPANY_API_KEY"]) setEnv(name, undefined);
    // A stand-in for the Claude CLI: the check looks for the file and never runs it.
    const cli = path.join(dir, "claude");
    fs.writeFileSync(cli, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    setEnv("TETHR_CLAUDE_CODE_BIN", cli);

    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-tethr-health-");
    db = createDb(tempDb.connectionString);
    companyId = (await seedTethrCore(db)).companyId;
    connectStores(db);
    app = express();
    app.use(express.json());
    app.use("/api", tethrRoutes(db));
  }, 120_000);

  afterAll(async () => {
    disconnectStores();
    await tempDb?.cleanup();
    for (const [name, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    __resetHealthCache();
    await db.delete(tethrRouteRuns);
  });

  it("answers 200 with every check when nothing is bad, to anyone who asks", async () => {
    await runBackup();
    const res = await request(app).get("/api/tethr/health/deep");
    expect(res.status).toBe(200);
    const health = res.body as DeepHealth;
    expect(health).toMatchObject({ ok: true, db: true, status: "warn" });
    expect(health.checks.map((c) => c.key)).toEqual(["database", "claude_cli", "brains", "chat", "slack", "drive", "stores", "backup", "agents"]);
    expect(health.checks.filter((c) => c.status === "warn").map((c) => c.key)).toEqual(["slack", "backup"]);
    expect(check(health, "backup").detail).toBe("The last backup was 1 minute ago, but backups stay on this computer.");
    // Counts and states only: no folder, no file name, nothing from a message.
    const body = JSON.stringify(res.body);
    expect(body).not.toContain(dir);
    expect(body).not.toContain(os.homedir());
    for (const c of health.checks) expect(c.detail.endsWith(".")).toBe(true);
  });

  it("answers 503 when the Claude CLI can't be found", async () => {
    setEnv("TETHR_CLAUDE_CODE_BIN", path.join(dir, "no-such-claude"));
    try {
      const res = await request(app).get("/api/tethr/health/deep");
      expect(res.status).toBe(503);
      expect(res.body).toMatchObject({ ok: false, status: "bad", db: true });
      expect(check(res.body as DeepHealth, "claude_cli").status).toBe("bad");
    } finally {
      setEnv("TETHR_CLAUDE_CODE_BIN", path.join(dir, "claude"));
    }
  });

  it("keeps an answer for a few seconds, so the public address can't be made to work hard", async () => {
    const first = await deepHealthCheck(db);
    await setThrottle(companyId, true, { by: "tester" });
    try {
      expect(await deepHealthCheck(db)).toBe(first);
      expect(check(await fresh(), "agents").status).toBe("warn");
    } finally {
      await setThrottle(companyId, false, { by: "tester" });
    }
  });

  it("counts recent chat turns: a failure counts, a usage limit, a restart and a card don't", async () => {
    const recent = new Date(Date.now() - 5 * MINUTE);
    await addTurn({ status: "done", updatedAt: recent });
    await addTurn({ status: "failed", error: "The model call failed.", updatedAt: recent });
    await addTurn({ status: "failed", error: "The model call failed.", sourceKey: "chat-system", updatedAt: recent });
    await addTurn({ status: "failed", error: "The model call failed.", sourceKey: "tethr-study", updatedAt: recent });
    // Not failures of the chat: a usage limit (its own check), a turn a restart cut off.
    await addTurn({ status: "failed", error: "Claude's limit is used up.", runMeta: { limit: { kind: "session", brain: "login:mac", until: new Date().toISOString() } } as never, updatedAt: recent });
    await addTurn({ status: "failed", error: TURN_CUT_OFF_ERROR, updatedAt: recent });
    // Not turns at all: a card in a chat, the classic engine, a turn still running, one from an hour ago.
    await addTurn({ status: "failed", sourceKey: "tethr-agent-report", updatedAt: recent });
    await addTurn({ status: "failed", invocationSource: "console", updatedAt: recent });
    await addTurn({ status: "running", updatedAt: recent });
    await addTurn({ status: "failed", error: "The model call failed.", updatedAt: new Date(Date.now() - HOUR) });

    expect(await chatTurnCounts(db, 30)).toEqual({ total: 6, failed: 3 });
    expect(await chatTurnCounts(db, 90)).toEqual({ total: 7, failed: 4 });
    const health = await fresh();
    expect(check(health, "chat")).toMatchObject({ status: "bad", detail: "3 of 6 chat turns failed in the last 30 minutes." });
    expect(health.ok).toBe(false);
    expect(JSON.stringify(health)).not.toContain("private question");
  });

  it("sees paused agents and a brain on hold: one model out warns, nothing left to run on is bad", async () => {
    const later = new Date(Date.now() + 2 * HOUR).toISOString();
    await setThrottle(companyId, true, { by: "tester" });
    await recordHold(companyId, MAC_BRAIN, { kind: "model", model: "opus", resetsAt: later });
    try {
      const health = await fresh();
      expect(check(health, "agents").status).toBe("warn");
      expect(check(health, "brains")).toMatchObject({ status: "warn", detail: "1 Claude login or key is out of usage until a limit resets." });
      expect(health.ok).toBe(true);
      // The only login out for the week: nothing can run.
      await recordHold(companyId, MAC_BRAIN, { kind: "weekly", resetsAt: later });
      expect(check(await fresh(), "brains")).toMatchObject({ status: "bad", detail: "Every Claude login and key is out of usage, so nothing runs until a limit resets." });
    } finally {
      await setThrottle(companyId, false, { by: "tester" });
      await clearHolds(companyId, MAC_BRAIN);
    }
    expect(check(await fresh(), "brains").status).toBe("ok");
  });

  it("a Drive folder that is set and gone is bad; one that is there is fine", async () => {
    setEnv("TETHR_MIRROR_ALLOW_TEST", "1");
    setEnv("TETHR_MIRROR_DIR", path.join(dir, "drive"));
    try {
      expect(check(await fresh(), "drive")).toMatchObject({ status: "bad" });
      fs.mkdirSync(path.join(dir, "drive"));
      expect(check(await fresh(), "drive")).toMatchObject({ status: "ok", detail: "The shared Drive folder is reachable." });
    } finally {
      setEnv("TETHR_MIRROR_DIR", undefined);
      setEnv("TETHR_MIRROR_ALLOW_TEST", undefined);
    }
  });

  it("a store that couldn't be read is bad until it is cleared at every company", async () => {
    const [other] = await db.insert(companies).values({ name: "Second company", issuePrefix: "SEC" }).returning();
    const pace = instanceStores().find((s) => s.name === "tethr-pace.json")!;
    fs.writeFileSync(process.env[pace.envVar]!, "{not json");
    try {
      const health = await fresh();
      expect(check(health, "stores")).toMatchObject({ status: "bad" });
      expect(health.ok).toBe(false);
      const { clearStoreLoss } = await import("../tethr/store-file.ts");
      clearStoreLoss(pace, companyId);
      expect(check(await fresh(), "stores").status).toBe("bad");
      clearStoreLoss(pace, other!.id);
      expect(check(await fresh(), "stores").status).toBe("ok");
    } finally {
      await db.delete(companies).where(eq(companies.id, other!.id));
    }
  });
});
