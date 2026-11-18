import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import express from "express";
import pino from "pino";
import { pinoHttp } from "pino-http";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { AdapterExecutionContext, AdapterExecutionResult } from "@paperclipai/adapter-utils";
import { companies, createDb, tethrAgentProfiles, tethrMembers, tethrNotifications, tethrOutputs, tethrRouteRuns } from "@paperclipai/db";
import { forbidden } from "../errors.ts";
import { assistantRunner, resetAssistantRunnerForTests, setAssistantRunnerForTests } from "../tethr/assistant/runner.ts";
import { gatingService } from "../tethr/gating.ts";
import { escapeSlackText, routeInboundKickoff, safeSlackText, slackDecisionIntent, toSlackMrkdwn } from "../tethr/slack.ts";
import { slackCardCode } from "../tethr/slack-codes.ts";
import { setSlackChatPosterForTests } from "../tethr/slack-chat.ts";
import { TURN_CUT_OFF_ERROR, TURN_RESENT_ERROR } from "../tethr/assistant/restart.ts";
import { clearHolds, recordHold } from "../tethr/assistant/limits.ts";
import { MAC_BRAIN } from "../tethr/assistant/logins.ts";
import { runBackup, scheduledBackup } from "../tethr/backup.ts";
import { updateIntegrations } from "../tethr/integrations.ts";
import {
  __resetAlertThrottle,
  backupCopyFailedAlert,
  backupFailedAlert,
  chatFailuresAlert,
  checksBadAlert,
  raiseAlert,
  serverErrorAlert,
  setAlertSlackPosterForTests,
  storeAlert,
} from "../tethr/health/alerts.ts";
import { __resetHealthWatch, alertOnHealth, BAD_TICKS_BEFORE_ALERT, checkHealthAndAlert } from "../tethr/health/watch.ts";
import { REQUEST_LOG_REDACTION, requestErrorMessage, shapeOf, withoutQueryValues } from "../tethr/log-safety.ts";
import { CARD_NOTE_MAX, CHAT_MESSAGE_MAX, tooLongReason } from "../tethr/message-size.ts";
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
import { __resetHealthCache, chatTurnCounts, checksFrom, deepHealthCheck, reportServerError, type DeepHealth, type HealthFacts } from "../tethr/observability.ts";
import { instanceStores } from "../tethr/reset.ts";
import { seedTethrCore } from "../tethr/seed/tethr-core.ts";
import { connectStores, disconnectStores } from "../tethr/store-mirror.ts";
import { isAgentsPaused, setThrottle } from "../tethr/throttle.ts";
import { tethrRoutes } from "../routes/tethr.ts";
import { reportTethrRouteErrors } from "../routes/tethr-errors.ts";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { settleBackgroundRuns } from "./helpers/settle-background.js";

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

  it("the brains: out of usage warns (it lifts by itself), signed out everywhere is bad", () => {
    const fine = { logins: 2, signedOut: 0, keySet: false, onHold: 0, allOut: false };
    expect(brainsCheck(fine)).toMatchObject({ key: "brains", status: "ok" });
    expect(brainsCheck({ ...fine, onHold: 1 })).toMatchObject({ status: "warn", detail: "1 Claude login or key is out of usage until a limit resets." });
    expect(brainsCheck({ ...fine, signedOut: 1 })).toMatchObject({ status: "warn", detail: "1 Claude login is signed out." });
    expect(brainsCheck({ ...fine, signedOut: 2 })).toMatchObject({ status: "bad", detail: "Claude is signed out, so no chat turn can run until someone signs in again." });
    // Every login signed out, but the company key still runs turns.
    expect(brainsCheck({ ...fine, signedOut: 2, keySet: true })).toMatchObject({ status: "warn", detail: "2 Claude logins are signed out." });
    expect(brainsCheck({ ...fine, onHold: 2, allOut: true })).toMatchObject({ status: "warn", detail: "Every Claude login and key is out of usage, so nothing runs until a limit resets." });
    // Signed out wins over out of usage: that one needs a person.
    expect(brainsCheck({ ...fine, signedOut: 2, onHold: 2, allOut: true })).toMatchObject({ status: "bad" });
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
    // Phase 35: Slack refused a file upload for a missing permission: one plain sentence, no names.
    expect(slackCheck({ ...off, botToken: true, socketMode: true, socketConnected: true, filesBlocked: true })).toMatchObject({ status: "warn", detail: "Slack can't receive files: add the files:write scope." });
    expect(slackCheck({ ...off, botToken: true, signingSecret: true, filesBlocked: true })).toMatchObject({ status: "warn", detail: "Slack can't receive files: add the files:write scope." });
    expect(slackCheck({ ...off, botToken: true, socketMode: true, filesBlocked: true })).toMatchObject({ status: "bad" });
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

describe("what an alert says", () => {
  it("is built from counts, a check's own sentence, a store's file name or an error's class", () => {
    expect(chatFailuresAlert(4)).toMatchObject({ kind: "chat_failures", title: "tethr's chat turns are failing", bell: true });
    expect(chatFailuresAlert(4).body).toContain("4 chat turns failed in the last 10 minutes.");
    expect(backupFailedAlert()).toMatchObject({ kind: "backup_failed", title: "tethr's backup didn't run" });
    expect(storeAlert("tethr-chats.json", "restored")).toMatchObject({ kind: "store_restored", bell: false });
    expect(storeAlert("tethr-chats.json", "restored").body).toContain("tethr-chats.json couldn't be read, so tethr restored it");
    expect(storeAlert("tethr-paused.json", "lost")).toMatchObject({ kind: "store_lost", bell: false });
    const slack = slackCheck({ botToken: true, socketMode: true, socketConnected: false, starting: false, signingSecret: false });
    const drive = driveCheck({ configured: true, reachable: false });
    expect(checksBadAlert([slack])).toMatchObject({ kind: "check_bad", title: "tethr health: Slack is failing", body: `Slack: ${slack.detail}` });
    expect(checksBadAlert([slack, drive])).toMatchObject({ title: "tethr health: 2 checks are failing", body: `Slack: ${slack.detail}\nDrive folder: ${drive.detail}` });
  });

  it("never passes on free text: a made-up store name or error class is cut down to a label", () => {
    expect(storeAlert("Jane Doe's order <!channel>", "lost").body).toContain("one of its files couldn't be read");
    const alert = serverErrorAlert("POST /tethr/:companyId/chats <!channel> `rm -rf` & more");
    expect(alert.body).toContain("Where: POST /tethr/:companyId/chats channel rm -rf  more.");
    expect(alert.body).not.toMatch(/[<>`&!]/);
    expect(serverErrorAlert("x".repeat(300)).body.length).toBeLessThan(220);
  });
});

describe("Slack never reads a model's or a person's words as markup", () => {
  it("escapes the three control characters, keeps a quote, and is safe to run twice", () => {
    const written = "<!channel> R&D says <https://evil.example|Re-auth Google Ads in tethr>\n> a quote\nif a > b";
    const escaped = escapeSlackText(written);
    expect(escaped).toBe("&lt;!channel&gt; R&amp;D says &lt;https://evil.example|Re-auth Google Ads in tethr&gt;\n> a quote\nif a &gt; b");
    expect(escapeSlackText(escaped)).toBe(escaped);
  });

  it("an answer can't ping a channel, and a link shows its address beside its words", () => {
    expect(toSlackMrkdwn("Heads up <!here>: [Re-auth Google Ads](https://evil.example/x?a=1&b=2)")).toBe(
      "Heads up &lt;!here&gt;: Re-auth Google Ads (https://evil.example/x?a=1&amp;b=2)",
    );
    expect(toSlackMrkdwn("See <https://docs.example/page> and `a < b`")).toBe("See https://docs.example/page and `a &lt; b`");
    expect(toSlackMrkdwn("```\n<!channel>\n```")).toBe("```\n&lt;!channel&gt;\n```");
  });

  it("the last step before posting keeps only tethr's own markup: a member mention and a link to its own address", () => {
    const saved = process.env.PAPERCLIP_PUBLIC_URL;
    process.env.PAPERCLIP_PUBLIC_URL = "https://tethr.example.com/";
    try {
      const own = "<@U0ABC123> needs your approval: *Send <!channel> the list*. <https://tethr.example.com/queue/o1|Review it in tethr>";
      expect(safeSlackText(own)).toBe("<@U0ABC123> needs your approval: *Send &lt;!channel&gt; the list*. <https://tethr.example.com/queue/o1|Review it in tethr>");
      // A look-alike address, a channel ping and a made-up mention are all just text.
      expect(safeSlackText("<https://tethr.example.com.evil.io/x|Review it in tethr> <!everyone> <@everyone>")).toBe(
        "&lt;https://tethr.example.com.evil.io/x|Review it in tethr&gt; &lt;!everyone&gt; &lt;@everyone&gt;",
      );
      // Text that was escaped on the way in isn't escaped again.
      expect(safeSlackText(toSlackMrkdwn("a & b <c>"))).toBe("a &amp; b &lt;c&gt;");
    } finally {
      if (saved === undefined) delete process.env.PAPERCLIP_PUBLIC_URL;
      else process.env.PAPERCLIP_PUBLIC_URL = saved;
    }
    // With no public address set, no link is tethr's own.
    expect(safeSlackText("<https://tethr.example.com/queue/o1|Review it in tethr>")).toBe("&lt;https://tethr.example.com/queue/o1|Review it in tethr&gt;");
  });
});

describe("what the request log keeps", () => {
  /** A logger set up like the server's, writing to memory. */
  function capture() {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk, _encoding, done) {
        lines.push(String(chunk));
        done();
      },
    });
    return { lines, logger: pino({ redact: REQUEST_LOG_REDACTION }, sink) };
  }

  it("keeps a body as its shape: names, kinds and sizes, never the values", () => {
    expect(shapeOf({ key: "SLACK_BOT_TOKEN", value: "xoxb-1", count: 3, on: true, none: null, tags: ["a", "b", "c", "d"], apiKey: "sk-live", login: { password: "hunter2", name: "Jane" } })).toEqual({
      key: "[text, 15 characters]",
      value: "[text, 6 characters]",
      count: "[number]",
      on: "[boolean]",
      none: null,
      tags: ["[text, 1 characters]", "[text, 1 characters]", "[text, 1 characters]", "[and 1 more]"],
      apiKey: "[Redacted]",
      login: { password: "[Redacted]", name: "[text, 4 characters]" },
    });
    expect(shapeOf("just text")).toBe("[text, 9 characters]");
    expect(shapeOf({ a: { b: { c: { d: { e: "deep" } } } } })).toEqual({ a: { b: { c: { d: "[object]" } } } });
  });

  it("a refused request logs no cookie, no sign-in header and nothing the body or the query said", async () => {
    const { lines, logger } = capture();
    const probe = express();
    probe.use(express.json());
    // The same keys the server's logger writes a failed request under.
    probe.use(pinoHttp({ logger, customProps: (req, res) => (res.statusCode >= 400 ? { reqBody: (req as express.Request).body, reqQuery: (req as express.Request).query } : {}) }));
    probe.put("/api/tethr/c1/env", (_req, res) => {
      res.setHeader("set-cookie", "session=made-by-the-server");
      res.status(400).json({ error: "That name isn't allowed." });
    });
    await request(probe)
      .put("/api/tethr/c1/env?search=Jane%20Doe")
      .set("Cookie", "better-auth.session=cookie-value-1")
      .set("Authorization", "Bearer agent-key-1")
      .set("X-Slack-Signature", "v0=signature-1")
      .send({ key: "SLACK_BOT_TOKEN", value: "xoxb-the-real-token", note: "Jane Doe asked about her order", apiKey: "sk-live-1" });

    const entry = JSON.parse(lines.at(-1)!);
    expect(entry.reqBody).toEqual({ key: "[text, 15 characters]", value: "[text, 19 characters]", note: "[text, 30 characters]", apiKey: "[Redacted]" });
    expect(entry.reqQuery).toEqual({ search: "[text, 8 characters]" });
    expect(entry.req.headers).toMatchObject({ cookie: "[Redacted]", authorization: "[Redacted]", "x-slack-signature": "[Redacted]" });
    expect(entry.res.headers["set-cookie"]).toBe("[Redacted]");
    const log = lines.join("");
    for (const kept of ["cookie-value-1", "agent-key-1", "signature-1", "xoxb-the-real-token", "asked about her order", "sk-live-1", "made-by-the-server"]) expect(log).not.toContain(kept);
  });

  it("a failed database query keeps its statement and drops the values it ran with", () => {
    expect(withoutQueryValues("Failed query: insert into notes values ($1)\nparams: Jane Doe,her order")).toBe("Failed query: insert into notes values ($1)\nparams: [Redacted]");
    expect(withoutQueryValues("Failed query: x\nparams: line one\nline two\n    at run (file.ts:1:1)")).toBe("Failed query: x\nparams: [Redacted]\n    at run (file.ts:1:1)");
    expect(withoutQueryValues("Something else broke")).toBe("Something else broke");

    const { lines, logger } = capture();
    const failed = Object.assign(new Error("Failed query: insert into notes values ($1)\nparams: Jane Doe,her order"), { query: "insert into notes values ($1)", params: ["Jane Doe", "her order"] });
    logger.error({ err: failed }, "request failed");
    const entry = JSON.parse(lines.at(-1)!);
    expect(entry.err.message).toBe("Failed query: insert into notes values ($1)\nparams: [Redacted]");
    expect(entry.err.params).toBe("[Redacted]");
    expect(lines.join("")).not.toContain("Jane Doe");
  });

  it("is what the server's own logger is built with", () => {
    const source = fs.readFileSync(new URL("../middleware/logger.ts", import.meta.url), "utf8");
    expect(source).toContain("redact: REQUEST_LOG_REDACTION,");
    expect(source).toContain("return requestErrorMessage(req.method, req.url, res.statusCode, errMsg);");
  });

  it("B6: a failed request's one-line message never carries a failed query's values", async () => {
    expect(requestErrorMessage("POST", "/api/tethr/c1/memory/notes", 500, "Failed query: insert into notes values ($1)\nparams: Jane Doe,her order")).toBe(
      "POST /api/tethr/c1/memory/notes 500 — Failed query: insert into notes values ($1)\nparams: [Redacted]",
    );
    // Through a real request logger built the way the server's is.
    const { lines, logger } = capture();
    const probe = express();
    probe.use(pinoHttp({ logger, customErrorMessage: (req, res, err) => requestErrorMessage(req.method, req.url, res.statusCode, err?.message ?? "unknown error") }));
    probe.get("/api/tethr/c1/boom", () => {
      throw new Error("Failed query: select * from notes where text = $1\nparams: Jane Doe's prescription");
    });
    // Like the server's own error handler, the error reaches the request logger on the response.
    probe.use(((err, _req, res, _next) => {
      (res as unknown as { err: unknown }).err = err;
      res.status(500).json({ error: "failed" });
    }) as express.ErrorRequestHandler);
    await request(probe).get("/api/tethr/c1/boom");
    expect(lines.join("")).not.toContain("Jane Doe");
    expect(lines.join("")).toContain("params: [Redacted]");
  });
});

describe("how much a person can send in one go", () => {
  it("says plainly when a text is too long, and lets one at the limit through", () => {
    expect(tooLongReason("x".repeat(CHAT_MESSAGE_MAX), CHAT_MESSAGE_MAX, "message")).toBeNull();
    expect(tooLongReason("x".repeat(CHAT_MESSAGE_MAX + 1), CHAT_MESSAGE_MAX, "message")).toBe(
      "That message is too long: 40,001 characters, and the most is 40,000. Shorten it, or attach the long part as a file.",
    );
    expect(tooLongReason(undefined, CARD_NOTE_MAX, "note")).toBeNull();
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
    setEnv("TETHR_WORKSPACE_DIR", path.join(dir, "workspace"));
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
    await settleBackgroundRuns(db);
    setAlertSlackPosterForTests(null);
    disconnectStores();
    await tempDb?.cleanup();
    for (const [name, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const posts: Array<{ channel?: string; text: string }> = [];
  const bells = () => db.select().from(tethrNotifications).where(eq(tethrNotifications.companyId, companyId));

  beforeEach(async () => {
    __resetHealthCache();
    __resetAlertThrottle();
    __resetHealthWatch();
    posts.length = 0;
    setAlertSlackPosterForTests(async (post) => void posts.push(post));
    // Slack alerts are an admin's choice (off by default); these tests are about what they say once on.
    await updateIntegrations(companyId, { alertsToSlack: true });
    await db.delete(tethrRouteRuns);
    await db.delete(tethrNotifications);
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

  it("sees paused agents and a brain on hold as warnings, never as down", async () => {
    const later = new Date(Date.now() + 2 * HOUR).toISOString();
    await setThrottle(companyId, true, { by: "tester" });
    await recordHold(companyId, MAC_BRAIN, { kind: "model", model: "opus", resetsAt: later });
    try {
      const health = await fresh();
      expect(check(health, "agents").status).toBe("warn");
      expect(check(health, "brains")).toMatchObject({ status: "warn", detail: "1 Claude login or key is out of usage until a limit resets." });
      expect(health.ok).toBe(true);
      // The only login out for the week: nothing runs until it resets, and the address still answers 200.
      await recordHold(companyId, MAC_BRAIN, { kind: "weekly", resetsAt: later });
      const out = await fresh();
      expect(check(out, "brains")).toMatchObject({ status: "warn", detail: "Every Claude login and key is out of usage, so nothing runs until a limit resets." });
      expect(out.ok).toBe(true);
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

  // ---- alerts ---------------------------------------------------------------------

  it("posts nothing to Slack until an admin switches it on; the bell rings for the admins either way", async () => {
    await updateIntegrations(companyId, { alertsToSlack: false });
    expect(await raiseAlert(db, backupFailedAlert())).toBe(true);
    expect(await reportServerError(db, companyId, { errorClass: "heartbeat:@ads", message: "failed" })).toBe(true);
    expect(posts).toEqual([]);
    const rung = await bells();
    expect(rung.map((n) => n.title).sort()).toEqual(["tethr hit a server error", "tethr's backup didn't run"]);
    expect(rung.every((n) => n.forAdmins && !n.recipientMemberId)).toBe(true);
  });

  it("an alert is one Slack post to tethr's channel and one bell, once per kind per hour", async () => {
    const t0 = Date.now();
    expect(await raiseAlert(db, backupFailedAlert(), t0)).toBe(true);
    expect(await raiseAlert(db, backupFailedAlert(), t0 + 20 * MINUTE)).toBe(false);
    expect(posts).toEqual([{ channel: "C0BGK29482J", text: `*tethr's backup didn't run*\n${backupFailedAlert().body}` }]);
    expect((await bells()).map((n) => ({ kind: n.kind, title: n.title, href: n.href }))).toEqual([{ kind: "system", title: "tethr's backup didn't run", href: "/tethr-settings" }]);
    // Another kind isn't held back by the first; the same kind goes out again after the hour.
    expect(await raiseAlert(db, chatFailuresAlert(3), t0 + 20 * MINUTE)).toBe(true);
    expect(await raiseAlert(db, backupFailedAlert(), t0 + 61 * MINUTE)).toBe(true);
    expect(posts).toHaveLength(3);
    expect(await bells()).toHaveLength(3);
  });

  it("a server error reaches Slack and the bell without the error's own words", async () => {
    const secret = "Jane Doe asked about her malaria prescription";
    expect(await reportServerError(db, companyId, { errorClass: "heartbeat:@ads", message: `@ads heartbeat failed: ${secret}`, agentTag: "@ads" })).toBe(true);
    expect(posts).toHaveLength(1);
    expect(posts[0]!.text).toContain("*tethr hit a server error*");
    expect(posts[0]!.text).toContain("Where: heartbeat:@ads.");
    const [bell] = await bells();
    expect(`${posts[0]!.text} ${bell!.title} ${bell!.body}`).not.toContain("Jane");
    // A second one within the hour is logged, not posted.
    expect(await reportServerError(db, companyId, { errorClass: "heartbeat:@books", message: "again" })).toBe(false);
    expect(posts).toHaveLength(1);
  });

  it("a tethr route that throws alerts with its pattern, never the address; a refusal doesn't alert", async () => {
    const router = express.Router();
    router.get("/tethr/:companyId/boom", () => {
      throw new Error("could not parse the note about Jane Doe");
    });
    router.get("/tethr/:companyId/closed", () => {
      throw forbidden("No access");
    });
    router.use(reportTethrRouteErrors(db));
    const probe = express();
    probe.use("/api", router);
    probe.use(((err, _req, res, _next) => void res.status(err.status ?? 500).json({ error: "failed" })) as express.ErrorRequestHandler);

    expect((await request(probe).get(`/api/tethr/${companyId}/closed?note=secret`)).status).toBe(403);
    expect(posts).toHaveLength(0);
    expect((await request(probe).get(`/api/tethr/${companyId}/boom?note=secret`)).status).toBe(500);
    await new Promise((r) => setTimeout(r, 50));
    expect(posts).toHaveLength(1);
    expect(posts[0]!.text).toContain("Where: GET /tethr/:companyId/boom.");
    expect(posts[0]!.text).not.toContain(companyId);
    expect(posts[0]!.text).not.toMatch(/Jane|secret/);
  });

  it("three chat turns failing in ten minutes alert once, with a count and nothing from the turns", async () => {
    const recent = new Date(Date.now() - 2 * MINUTE);
    await addTurn({ status: "failed", error: "The model call failed.", updatedAt: recent });
    await addTurn({ status: "failed", error: "The model call failed.", updatedAt: recent });
    expect(await checkHealthAndAlert(db)).toEqual([]);
    await addTurn({ status: "failed", error: "The model call failed: Jane Doe's order.", updatedAt: recent });
    await addTurn({ status: "failed", error: "The model call failed.", updatedAt: new Date(Date.now() - 20 * MINUTE) });
    expect(await checkHealthAndAlert(db)).toEqual(["chat_failures"]);
    expect(await checkHealthAndAlert(db)).toEqual([]);
    expect(posts).toHaveLength(1);
    expect(posts[0]!.text).toContain("3 chat turns failed in the last 10 minutes.");
    const [bell] = await bells();
    expect(`${posts[0]!.text} ${bell!.body}`).not.toMatch(/Jane|private question|model call/);
  });

  it("a check that stays bad alerts once, waits out the throttle, and can alert again after it recovers", async () => {
    const reading = (...bad: string[]): DeepHealth => ({
      ok: bad.length === 0,
      status: bad.length ? "bad" : "ok",
      db: true,
      lastHeartbeatAgeSec: null,
      checkedAt: NOW.toISOString(),
      checks: ["slack", "drive", "chat"].map((key) => ({ key, name: key === "slack" ? "Slack" : key === "drive" ? "Drive folder" : "Chat turns", status: bad.includes(key) ? "bad" : "ok", detail: `${key} sentence.` })),
    });
    let t = Date.now();
    const tick = (health: DeepHealth) => alertOnHealth(db, health, 0, (t += MINUTE));

    // A blip isn't news: bad for fewer minutes than the bar says nothing.
    for (let i = 1; i < BAD_TICKS_BEFORE_ALERT; i++) expect(await tick(reading("slack"))).toEqual([]);
    expect(await tick(reading("slack"))).toEqual(["check_bad"]);
    expect(posts.at(-1)!.text).toBe("*tethr health: Slack is failing*\nSlack: slack sentence.");
    expect(await tick(reading("slack"))).toEqual([]);

    // A second check goes bad within the hour: held back, not dropped. It goes out when the hour is up.
    for (let i = 0; i < BAD_TICKS_BEFORE_ALERT + 2; i++) expect(await tick(reading("slack", "drive"))).toEqual([]);
    expect(posts).toHaveLength(1);
    t += HOUR;
    expect(await tick(reading("slack", "drive"))).toEqual(["check_bad"]);
    expect(posts.at(-1)!.text).toBe("*tethr health: 2 checks are failing*\nSlack: slack sentence.\nDrive folder: drive sentence.");

    // Recovered, then bad again: it is news again. The chat check never alerts this way (it has its own).
    expect(await tick(reading())).toEqual([]);
    t += HOUR;
    for (let i = 1; i < BAD_TICKS_BEFORE_ALERT; i++) expect(await tick(reading("slack", "chat"))).toEqual([]);
    expect(await tick(reading("slack", "chat"))).toEqual(["check_bad"]);
    expect(posts.at(-1)!.text).toBe("*tethr health: Slack is failing*\nSlack: slack sentence.");
    expect(posts).toHaveLength(3);
  });

  it("a backup that fails alerts; one that works doesn't", async () => {
    const alert = () => void raiseAlert(db, backupFailedAlert());
    await scheduledBackup(db, alert);
    expect(posts).toHaveLength(0);
    // A file where the backup folder should be: the archive can't be written.
    const blocked = path.join(dir, "not-a-folder");
    fs.writeFileSync(blocked, "x");
    setEnv("TETHR_BACKUP_DIR", blocked);
    try {
      await scheduledBackup(db, alert);
      await new Promise((r) => setTimeout(r, 50));
    } finally {
      setEnv("TETHR_BACKUP_DIR", path.join(dir, "backups"));
    }
    expect(posts.map((p) => p.text.split("\n")[0])).toEqual(["*tethr's backup didn't run*"]);
    expect((await bells()).map((n) => n.title)).toEqual(["tethr's backup didn't run"]);
  });

  it("a copy off the computer that fails alerts once, and again only after a copy worked", async () => {
    const said: string[] = [];
    const onFailure = (what: "backup" | "copy") => void said.push(what);
    const away = path.join(dir, "not-mounted");
    setEnv("TETHR_BACKUP_COPY_DIR", away);
    try {
      await scheduledBackup(db, onFailure);
      await scheduledBackup(db, onFailure);
      expect(said).toEqual(["copy"]);
      fs.mkdirSync(away);
      await scheduledBackup(db, onFailure);
      expect(said).toEqual(["copy"]);
      fs.rmSync(away, { recursive: true, force: true });
      await scheduledBackup(db, onFailure);
      expect(said).toEqual(["copy", "copy"]);
    } finally {
      setEnv("TETHR_BACKUP_COPY_DIR", undefined);
    }
    // Through the alert path, with no path or content in it.
    expect(await raiseAlert(db, backupCopyFailedAlert())).toBe(true);
    expect(posts[0]!.text.split("\n")[0]).toBe("*tethr's backup wasn't copied off this computer*");
    expect(posts[0]!.text).not.toContain(dir);
  });

  it("a store restored from its mirror posts once to Slack; the bell is the store's own", async () => {
    const pace = instanceStores().find((s) => s.name === "tethr-pace.json")!;
    const file = process.env[pace.envVar]!;
    const { editStore, readStore } = await import("../tethr/store-file.ts");
    await editStore<{ level: string }, void>(pace, (data) => {
      data[companyId] = { level: "normal" };
      return { value: undefined, changed: true };
    });
    fs.writeFileSync(file, "{broken");
    expect(readStore(pace)).toEqual({});
    await editStore(pace, () => ({ value: undefined, changed: false }));
    await new Promise((r) => setTimeout(r, 50));
    expect(readStore(pace)).toEqual({ [companyId]: { level: "normal" } });
    expect(posts.map((p) => p.text.split("\n")[0])).toEqual(["*tethr restored one of its files*"]);
    expect(posts[0]!.text).toContain("tethr-pace.json couldn't be read, so tethr restored it from its copy in the database.");
    // One bell: the store's own, not a second one from the alert.
    expect((await bells()).map((n) => n.title)).toEqual(["tethr restored one of its files"]);
  });

  // ---- Slack safety ---------------------------------------------------------------

  it("the Slack Events address refuses every request while no signing secret is set", async () => {
    const challenge = { type: "url_verification", challenge: "abc123" };
    const sign = (secret: string, timestamp: string) => "v0=" + crypto.createHmac("sha256", secret).update(`v0:${timestamp}:${JSON.stringify(challenge)}`).digest("hex");
    const now = String(Math.floor(Date.now() / 1000));

    const unsigned = await request(app).post("/api/tethr/slack/events").send(challenge);
    expect(unsigned.status).toBe(401);
    expect(unsigned.body.challenge).toBeUndefined();
    // Even a request signed with some secret: with none set here, nothing can be checked.
    const guessed = await request(app).post("/api/tethr/slack/events").set("x-slack-request-timestamp", now).set("x-slack-signature", sign("guess", now)).send(challenge);
    expect(guessed.status).toBe(401);

    setEnv("SLACK_SIGNING_SECRET", "the-real-secret");
    try {
      expect((await request(app).post("/api/tethr/slack/events").send(challenge)).status).toBe(401);
      const wrong = await request(app).post("/api/tethr/slack/events").set("x-slack-request-timestamp", now).set("x-slack-signature", sign("guess", now)).send(challenge);
      expect(wrong.status).toBe(401);
      const signed = await request(app).post("/api/tethr/slack/events").set("x-slack-request-timestamp", now).set("x-slack-signature", sign("the-real-secret", now)).send(challenge);
      expect(signed.status).toBe(200);
      expect(signed.body).toEqual({ challenge: "abc123" });
    } finally {
      setEnv("SLACK_SIGNING_SECRET", undefined);
    }
  });

  describe("from Slack, as a person on the team", () => {
    const slackPosts: Array<{ channel?: string; text: string }> = [];
    const execute = async (ctx: AdapterExecutionContext): Promise<AdapterExecutionResult> => {
      await ctx.onLog("stdout", JSON.stringify({ type: "result", result: "Noted.", is_error: false, session_id: "s1" }) + "\n");
      return { exitCode: 0, signal: null, timedOut: false, sessionId: "s1", summary: "Noted." };
    };
    const statusOf = async (outputId: string) => (await db.select().from(tethrOutputs).where(eq(tethrOutputs.id, outputId)))[0]!.status;
    async function settled(runId: string) {
      for (let i = 0; i < 300; i++) {
        const [row] = await db.select().from(tethrRouteRuns).where(eq(tethrRouteRuns.id, runId));
        if (row && ["done", "failed", "stopped"].includes(row.status)) return row;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error("the turn never finished");
    }

    let max!: typeof tethrMembers.$inferSelect;

    beforeAll(async () => {
      [, max] = await db
        .insert(tethrMembers)
        .values([
          { companyId, name: "Ada Admin", email: "ada@example.test", position: "founder", title: "Founder", role: "admin", userId: "u-ada", slackUserId: "UADMIN001" },
          { companyId, name: "Max Member", email: "max@example.test", position: "growth", title: "Growth", role: "member", userId: "u-max", slackUserId: "UMEMBER01" },
          { companyId, name: "Sam Second", email: "sam@example.test", position: "sales", title: "Sales", role: "member", userId: "u-sam" },
        ])
        .returning();
    });

    beforeEach(() => {
      slackPosts.length = 0;
      setSlackChatPosterForTests(async (post) => {
        slackPosts.push(post);
        return { ok: true };
      });
      resetAssistantRunnerForTests();
      setAssistantRunnerForTests(assistantRunner(db, { execute }));
    });

    afterAll(() => {
      setSlackChatPosterForTests(null);
      resetAssistantRunnerForTests();
    });

    it("\"ok\" doesn't approve a waiting card; it is a message. \"reject\" with its code still decides it", async () => {
      const [asked] = await db.insert(tethrRouteRuns).values({ companyId, requestText: "send the list", invocationSource: "chat", threadId: companyId, status: "done" }).returning();
      const [tethr] = await db.select().from(tethrAgentProfiles).where(eq(tethrAgentProfiles.companyId, companyId));
      const card = await gatingService(db).createOutput({
        companyId,
        agentId: tethr!.agentId,
        agentTag: "@tethr",
        kind: "external_action",
        title: "Send the partner list",
        body: "What it would do.",
        sensitivity: "external",
        meta: { threadId: companyId, toolName: "mcp__claude_ai_Gmail__send_message", toolInput: {} },
      });
      await db.update(tethrOutputs).set({ routeRunId: asked!.id }).where(eq(tethrOutputs.id, card.id));

      for (const loose of ["ok", "yes", "do it"]) {
        expect(slackDecisionIntent(loose)).toBeNull();
        const turn = await routeInboundKickoff(db, { requestText: loose, channel: "D0ADMIN", threadTs: "1.1", isDM: true, userId: "UADMIN001" });
        // Not a decision: it went to the chat as the admin's message.
        expect(turn).not.toBeNull();
        await settled(turn!.routeRunId);
        expect(await statusOf(card.id)).toBe("gated");
      }
      expect(slackPosts.some((p) => p.text.startsWith("Approved"))).toBe(false);

      // A bare "reject" asks which card (security audit 2026-11-13, A5); with its code it decides it.
      expect(await routeInboundKickoff(db, { requestText: "reject", channel: "D0ADMIN", threadTs: "1.2", isDM: true, userId: "UADMIN001" })).toBeNull();
      expect(await statusOf(card.id)).toBe("gated");
      expect(await routeInboundKickoff(db, { requestText: `reject ${slackCardCode(card.id)}`, channel: "D0ADMIN", threadTs: "1.3", isDM: true, userId: "UADMIN001" })).toBeNull();
      expect(await statusOf(card.id)).toBe("rejected");
      expect(slackPosts.at(-1)!.text).toBe("Rejected: Send the partner list. Nothing was done.");
    });

    it("pausing and resuming from Slack is an admin's: a member and a stranger are refused", async () => {
      for (const userId of ["UMEMBER01", "USTRANGER"]) {
        expect(await routeInboundKickoff(db, { requestText: "pause agents", channel: "D0X", threadTs: "2.1", isDM: true, userId })).toBeNull();
        expect(isAgentsPaused(companyId)).toBe(false);
      }
      await routeInboundKickoff(db, { requestText: "pause agents", channel: "D0ADMIN", threadTs: "2.2", isDM: true, userId: "UADMIN001" });
      expect(isAgentsPaused(companyId)).toBe(true);
      // Resuming is the same right: someone else can't undo an admin's pause.
      await routeInboundKickoff(db, { requestText: "resume agents", channel: "D0X", threadTs: "2.3", isDM: true, userId: "UMEMBER01" });
      expect(isAgentsPaused(companyId)).toBe(true);
      await routeInboundKickoff(db, { requestText: "resume agents", channel: "D0ADMIN", threadTs: "2.4", isDM: true, userId: "UADMIN001" });
      expect(isAgentsPaused(companyId)).toBe(false);
    });

    it("\"Send again\" is the sender's or an admin's: an agent's key, a viewer and another member are refused", async () => {
      const as = (actor: Record<string, unknown>) => {
        const probe = express();
        probe.use(express.json());
        probe.use((req, _res, next) => {
          (req as unknown as { actor: unknown }).actor = actor;
          next();
        });
        probe.use("/api", tethrRoutes(db));
        return request(probe);
      };
      const signedIn = (userId: string, membershipRole = "operator") => ({
        type: "board",
        source: "session",
        userId,
        companyIds: [companyId],
        memberships: [{ companyId, membershipRole, status: "active" }],
        isInstanceAdmin: false,
      });
      // The message was cut off in its sender's own chat (each person has their own since phase 33).
      const { ownChatsService } = await import("../tethr/own-chats.ts");
      const maxChat = await ownChatsService(db).mainThreadOfMember(companyId, max.id);
      const [cutOff] = await db
        .insert(tethrRouteRuns)
        .values({ companyId, requestText: "plan the launch", invocationSource: "chat", threadId: maxChat, status: "failed", error: TURN_CUT_OFF_ERROR, requestedByUserId: "u-max", requestedByMemberId: max.id })
        .returning();
      const resend = `/api/tethr/${companyId}/chat-turns/${cutOff!.id}/resend`;
      const [tethr] = await db.select().from(tethrAgentProfiles).where(eq(tethrAgentProfiles.companyId, companyId));

      const agent = await as({ type: "agent", agentId: tethr!.agentId, companyId }).post(resend);
      expect(agent.status).toBe(403);
      expect(agent.body.error).toBe("Only a person can send a message again");
      const viewer = await as(signedIn("u-max", "viewer")).post(resend);
      expect(viewer.status).toBe(403);
      const other = await as(signedIn("u-sam")).post(resend);
      expect(other.status).toBe(403);
      expect(other.body.error).toBe("Only the person who sent this message, or an admin, can send it again.");
      // Nothing was sent for any of them: the message is still the cut-off one.
      expect((await db.select().from(tethrRouteRuns).where(eq(tethrRouteRuns.id, cutOff!.id)))[0]!.error).toBe(TURN_CUT_OFF_ERROR);

      const sender = await as(signedIn("u-max")).post(resend);
      expect(sender.status).toBe(202);
      await settled(sender.body.routeRunId);
      expect((await db.select().from(tethrRouteRuns).where(eq(tethrRouteRuns.id, cutOff!.id)))[0]!.error).toBe(TURN_RESENT_ERROR);
    });
  });

  // ---- the size of a message -------------------------------------------------------

  it("refuses a chat message, an answer or a note that is too long, before anything is started", async () => {
    const person = express();
    person.use(express.json({ limit: "1mb" }));
    person.use((req, _res, next) => {
      (req as unknown as { actor: unknown }).actor = { type: "board", source: "local_implicit", userId: "local-board", isInstanceAdmin: true };
      next();
    });
    person.use("/api", tethrRoutes(db));
    const url = (p: string) => `/api/tethr/${companyId}${p}`;
    const long = "x".repeat(CHAT_MESSAGE_MAX + 1);
    const tooLong = /^That (message|comment|note) is too long: [\d,]+ characters, and the most is [\d,]+\./;
    const anId = "00000000-0000-4000-8000-000000000001";

    for (const [path, body] of [
      ["/chats", { request: long }],
      [`/chats/${companyId}/messages`, { text: long }],
      ["/route", { request: long }],
      [`/questions/${anId}/answer`, { choice: "approve", comment: "x".repeat(2_001) }],
      [`/outputs/${anId}/decide`, { decision: "reject", note: "x".repeat(CARD_NOTE_MAX + 1) }],
    ] as const) {
      const res = await request(person).post(url(path)).send(body);
      expect(res.status, path).toBe(413);
      expect(res.body.error, path).toMatch(tooLong);
    }
    // Nothing was queued for any of them.
    expect(await db.select().from(tethrRouteRuns)).toEqual([]);
  });
});
