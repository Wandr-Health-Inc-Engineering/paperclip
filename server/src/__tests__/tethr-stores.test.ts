import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { AdapterExecutionContext, AdapterExecutionResult } from "@paperclipai/adapter-utils";
import { agents, companies, createDb, issues, routineRuns, routines, routineTriggers, tethrNotifications, tethrRouteRuns, tethrStoreMirror, tethrTurnSlackTargets } from "@paperclipai/db";
import { routineService } from "../services/routines.ts";
import { seedTethrCore } from "../tethr/seed/tethr-core.ts";
import { initTethrAdapter } from "../tethr/adapter.ts";
import { recoverTurnsAfterRestart, TURN_CUT_OFF_ERROR, TURN_CUT_OFF_SYSTEM_ERROR, TURN_RESENT_ERROR } from "../tethr/assistant/restart.ts";
import { assistantRunner, resetAssistantRunnerForTests, setAssistantRunnerForTests } from "../tethr/assistant/runner.ts";
import { ARCHIVE_PREFIX, backupStatus, runBackup } from "../tethr/backup.ts";
import { restoreAndMirrorStores } from "../tethr/boot.ts";
import { addSideChat, CHATS_STORE, isTainted, listSideChats, markTainted, startOver } from "../tethr/chats.ts";
import { companyStore } from "../tethr/company-store.ts";
import { changeMemory, deleteSkill, saveSkill, builtinMemoryRoot } from "../tethr/hermes/memory-layer.ts";
import { restoreMemoryFiles } from "../tethr/hermes/memory-mirror.ts";
import { DEFAULT_CONNECTOR_AUTONOMY, getIntegrations, updateIntegrations } from "../tethr/integrations.ts";
import type { Classified } from "../tethr/assistant/policy.ts";
import { lastTickWithin, nextTickAfter, sortMissedSchedules } from "../tethr/missed-schedules.ts";
import { instanceStores, runReset } from "../tethr/reset.ts";
import { applyRhythm } from "../tethr/rhythm.ts";
import { updateSetup } from "../tethr/setup.ts";
import { checkSpend, SPEND_COUNT_UNKNOWN_NOTE } from "../tethr/spend/guard.ts";
import { changeStore, recordChange, spendCountUnknown } from "../tethr/spend/log.ts";
import { connectStores, disconnectStores, lostStoreText } from "../tethr/store-mirror.ts";
import { clearStoreLoss, definedStores, lostFor, readStore, recoverStore, storeLoss, storePath, storeRef } from "../tethr/store-file.ts";
import { getThrottleState, isAgentsPaused, PAUSE_UNKNOWN_REASON, setThrottle, THROTTLE_STORE } from "../tethr/throttle.ts";
import { readZip } from "../tethr/zip.ts";
import { setSlackChatPosterForTests } from "../tethr/slack-chat.ts";
import { tethrRoutes } from "../routes/tethr.ts";
import { tethrStoresRoutes } from "../routes/tethr-stores.ts";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { settleBackgroundRuns } from "./helpers/settle-background.js";

// Phase 34: stores that survive. One shared reader (a file that can't be read is
// kept aside and never read as empty), fail-safe values for the stores whose loss
// would remove a safety, and a mirror in Postgres that brings them back.

const A = "7c92c0f9-8ab4-4cb5-aa88-f01ef5dd0705";
const B = "11111111-2222-3333-4444-555555555555";
let dir: string;

/** Point every instance store (and the assistant home) at a fresh temp folder. */
function useTempStores(): void {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tethr-stores-"));
  for (const ref of instanceStores()) process.env[ref.envVar] = path.join(dir, ref.name);
  process.env.TETHR_ASSISTANT_HOME = path.join(dir, "home");
  process.env.TETHR_WORKSPACE_DIR = path.join(dir, "workspace");
}

function dropTempStores(): void {
  for (const ref of instanceStores()) delete process.env[ref.envVar];
  delete process.env.TETHR_ASSISTANT_HOME;
  delete process.env.TETHR_WORKSPACE_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
}

const keptCopies = (file: string, label = "corrupt") => fs.readdirSync(path.dirname(file)).filter((n) => n.startsWith(`${path.basename(file)}.${label}-`));

describe("tethr stores: the shared reader", () => {
  beforeEach(useTempStores);
  afterEach(dropTempStores);

  it("reads a missing or empty file as empty, and a good file as it is", () => {
    const ref = storeRef("TETHR_CHATS_FILE", "tethr-chats.json");
    expect(readStore(ref)).toEqual({});
    fs.writeFileSync(storePath(ref), "");
    expect(readStore(ref)).toEqual({});
    expect(fs.readFileSync(storePath(ref), "utf8")).toBe("");
    fs.writeFileSync(storePath(ref), JSON.stringify({ [A]: { sideChats: [] } }));
    expect(readStore(ref)).toEqual({ [A]: { sideChats: [] } });
    expect(storeLoss(ref)).toBeNull();
  });

  it("never reads an unreadable file as empty: the file is kept aside and the store counts as lost", async () => {
    const file = process.env.TETHR_CHATS_FILE!;
    fs.writeFileSync(file, "{not json");
    expect(listSideChats(A)).toEqual([]);
    const copies = keptCopies(file);
    expect(copies).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir, copies[0]!), "utf8")).toBe("{not json");
    expect(fs.existsSync(file)).toBe(false);
    expect(lostFor(CHATS_STORE, A)).toMatchObject({ copy: copies[0], reason: "it isn't a JSON object" });
    // With no mirror connected the loss waits; reading again doesn't make a second copy.
    expect(await recoverStore(CHATS_STORE)).toBe("waiting");
    expect(listSideChats(A)).toEqual([]);
    expect(keptCopies(file)).toHaveLength(1);
  });

  it("treats JSON that isn't an object (a list, a number) as unreadable too", () => {
    const file = process.env.TETHR_PACE_FILE!;
    fs.writeFileSync(file, "[1, 2]");
    const ref = storeRef("TETHR_PACE_FILE", "tethr-pace.json");
    expect(readStore(ref)).toEqual({});
    expect(keptCopies(file)).toHaveLength(1);
    expect(storeLoss(ref)).not.toBeNull();
  });

  it("keeps writing after a loss: the new content lands, the kept copy stays", async () => {
    const file = process.env.TETHR_CHATS_FILE!;
    fs.writeFileSync(file, "garbage");
    await addSideChat(A, "t1", "Plan the launch");
    expect(listSideChats(A).map((c) => c.threadId)).toEqual(["t1"]);
    expect(keptCopies(file)).toHaveLength(1);
    expect(lostFor(CHATS_STORE, A)).not.toBeNull();
  });

  it("the pause switch fails safe: lost means paused until someone resumes", async () => {
    await setThrottle(A, false, { by: "tester" });
    expect(isAgentsPaused(A)).toBe(false);
    fs.writeFileSync(process.env.TETHR_PAUSED_FILE!, "{\"" + A);
    expect(isAgentsPaused(A)).toBe(true);
    expect(isAgentsPaused(B)).toBe(true);
    expect(getThrottleState(A)).toMatchObject({ paused: true, reason: PAUSE_UNKNOWN_REASON });
    // A person resumes at one company: that company carries on, the other stays paused.
    await setThrottle(A, false, { by: "tester" });
    expect(isAgentsPaused(A)).toBe(false);
    expect(getThrottleState(A)).toMatchObject({ paused: false, by: "tester" });
    expect(isAgentsPaused(B)).toBe(true);
    expect(lostFor(THROTTLE_STORE, B)).not.toBeNull();
  });

  it("the taint record fails safe: lost means every thread is tainted until started over or cleared", async () => {
    await markTainted(A, "t-read-mail");
    expect(isTainted(A, "t-clean")).toBe(false);
    fs.writeFileSync(process.env.TETHR_CHATS_FILE!, "{{{{");
    expect(isTainted(A, "t-clean")).toBe(true);
    expect(isTainted(A, "t-read-mail")).toBe(true);
    // Starting a thread over gives it a session that has seen nothing: it is clean again.
    await startOver(A, "t-clean", new Date(Date.now() + 1000));
    expect(isTainted(A, "t-clean")).toBe(false);
    expect(isTainted(A, "t-other")).toBe(true);
    // A connector read during the loss is still recorded for real.
    await markTainted(A, "t-other");
    expect(clearStoreLoss(CHATS_STORE, A)).toBe(true);
    expect(isTainted(A, "t-other")).toBe(true);
    expect(isTainted(A, "t-never-read")).toBe(false);
    expect(isTainted(B, "t-anything")).toBe(true);
  });

  it("the month's spend count fails safe: lost means spending asks until a person clears it", async () => {
    const c: Classified = { tool: "mcp__claude_ai_Shop__purchase", connector: "Shop", server: "claude_ai_Shop", cls: "money", summary: "Buy" };
    const autonomy = { ...DEFAULT_CONNECTOR_AUTONOMY, spend: { mode: "auto" as const, monthlyCapUsd: 100 } };
    await recordChange(A, { connector: "Shop", tool: "purchase", summary: "Buy", cls: "money", how: "auto", by: "@tethr", amount: 10, hash: "h1", ok: true });
    expect(await checkSpend(A, c, { amount: 40 }, autonomy)).toMatchObject({ withinCap: true });
    fs.writeFileSync(changeStore.file(), "not a store");
    expect(spendCountUnknown(A)).toBe(true);
    expect(await checkSpend(A, c, { amount: 40 }, autonomy)).toMatchObject({ withinCap: false, spendNote: SPEND_COUNT_UNKNOWN_NOTE });
    // Something that doesn't spend is not held up.
    expect((await checkSpend(A, { ...c, cls: "write" }, {}, autonomy)).spendNote).toBeNull();
    clearStoreLoss(changeStore.ref, A);
    expect(spendCountUnknown(A)).toBe(false);
    expect(await checkSpend(A, c, { amount: 40 }, autonomy)).toMatchObject({ withinCap: true });
  });

  it("still fails safe when the file can't even be moved aside (a folder that can't be written to)", () => {
    const locked = path.join(dir, "locked");
    fs.mkdirSync(locked);
    const file = path.join(locked, "paused.json");
    process.env.TETHR_PAUSED_FILE = file;
    fs.writeFileSync(file, "{broken");
    fs.chmodSync(locked, 0o555);
    try {
      expect(isAgentsPaused(A)).toBe(true);
      expect(isAgentsPaused(A)).toBe(true);
      expect(getThrottleState(A).reason).toBe(PAUSE_UNKNOWN_REASON);
      // Nothing could be written there (root ignores the lock, so it isn't checked then): the file is as it was.
      if (process.getuid?.() !== 0) {
        expect(fs.readdirSync(locked)).toEqual(["paused.json"]);
        expect(fs.readFileSync(file, "utf8")).toBe("{broken");
      }
    } finally {
      fs.chmodSync(locked, 0o755);
    }
  });

  it("a store without a safety just starts empty, with its copy kept", async () => {
    await updateIntegrations(A, { shell: "ask" });
    const file = process.env.TETHR_INTEGRATIONS_FILE!;
    const before = fs.readFileSync(file, "utf8");
    fs.writeFileSync(file, before.slice(0, 20));
    expect(getIntegrations(A).shell).toBe("off");
    expect(fs.readFileSync(path.join(dir, keptCopies(file)[0]!), "utf8")).toBe(before.slice(0, 20));
  });

  it("every store a module defines is in the one list the reset, the boot restore and the backup use", async () => {
    await import("../tethr/fsdrive.ts");
    await import("../tethr/overseers.ts");
    await import("../tethr/setup.ts");
    await import("../tethr/pace.ts");
    await import("../tethr/team-brain.ts");
    await import("../tethr/seed/fresh-start.ts");
    await import("../tethr/hermes/state.ts");
    await import("../tethr/growth-map/store.ts");
    await import("../tethr/decide/decide.ts");
    await import("../tethr/inbox/store.ts");
    await import("../tethr/learn/store.ts");
    await import("../tethr/learn/studies.ts");
    await import("../tethr/learn/skill-use.ts");
    await import("../tethr/assistant/questions.ts");
    await import("../tethr/assistant/checklists.ts");
    const listed = new Set(instanceStores().map((s) => `${s.envVar}=${s.name}`));
    const missing = definedStores().filter((s) => !listed.has(`${s.envVar}=${s.name}`));
    expect(missing).toEqual([]);
    expect(definedStores().length).toBeGreaterThanOrEqual(19);
  });
});

describe("tethr stores: backups that leave the machine", () => {
  const DAY = 24 * 60 * 60 * 1000;
  /** When these backups run: files are aged from it, so the tests don't depend on today's date. */
  const BACKUP_AT = new Date(2026, 10, 12, 15, 30, 0);
  let backups: string;
  let offsite: string;

  beforeEach(() => {
    useTempStores();
    backups = path.join(dir, "backups");
    offsite = path.join(dir, "offsite");
    process.env.TETHR_BACKUP_DIR = backups;
    fs.mkdirSync(backups, { recursive: true });
  });
  afterEach(() => {
    delete process.env.TETHR_BACKUP_DIR;
    delete process.env.TETHR_BACKUP_COPY_DIR;
    dropTempStores();
  });

  const aged = (file: string, daysOld: number, text = "old") => {
    fs.writeFileSync(file, text);
    const when = new Date(BACKUP_AT.getTime() - daysOld * DAY);
    fs.utimesSync(file, when, when);
  };

  it("writes one archive of the stores, the memory files and skills, and a manifest", async () => {
    await addSideChat(A, "t1", "Plan the launch");
    await setThrottle(A, true, { by: "tester" });
    const memory = path.join(builtinMemoryRoot(), A);
    fs.mkdirSync(path.join(memory, "skills", "weekly-report"), { recursive: true });
    fs.writeFileSync(path.join(memory, "MEMORY.md"), "A note the team saved.\n");
    fs.writeFileSync(path.join(memory, "skills", "weekly-report", "SKILL.md"), "---\nname: weekly-report\n---\nBody\n");

    const status = await runBackup(BACKUP_AT);
    expect(status.last?.file).toBe(`${ARCHIVE_PREFIX}20261112-153000.zip`);
    expect(status.dir).toBe(backups);
    expect(status.copyDir).toBeNull();
    expect(status.warning).toMatch(/stay on this computer.*TETHR_BACKUP_COPY_DIR/);

    const archive = readZip(fs.readFileSync(path.join(backups, status.last!.file)));
    expect([...archive.keys()].sort()).toEqual(
      ["manifest.json", `memory/${A}/MEMORY.md`, `memory/${A}/skills/weekly-report/SKILL.md`, "stores/tethr-chats.json", "stores/tethr-paused.json"].sort(),
    );
    expect(archive.get("stores/tethr-chats.json")!().toString()).toBe(fs.readFileSync(process.env.TETHR_CHATS_FILE!, "utf8"));
    expect(archive.get(`memory/${A}/MEMORY.md`)!().toString()).toBe("A note the team saved.\n");
    const manifest = JSON.parse(archive.get("manifest.json")!().toString()) as { files: Array<{ path: string; bytes: number; sha256: string }> };
    expect(manifest.files.map((f) => f.path)).toContain("stores/tethr-paused.json");
    expect(manifest.files.every((f) => /^[0-9a-f]{64}$/.test(f.sha256) && f.bytes > 0)).toBe(true);
  });

  it("keeps seven days of archives and never deletes the newest", async () => {
    aged(path.join(backups, `${ARCHIVE_PREFIX}20261101-000000.zip`), 9);
    aged(path.join(backups, `${ARCHIVE_PREFIX}20261106-000000.zip`), 6);
    aged(path.join(backups, "paperclip-20261101-000000.sql.gz"), 9);
    aged(path.join(backups, "someone-elses-file.zip"), 30);
    await runBackup(BACKUP_AT);
    expect(fs.readdirSync(backups).sort()).toEqual(
      [`${ARCHIVE_PREFIX}20261106-000000.zip`, `${ARCHIVE_PREFIX}20261112-153000.zip`, "paperclip-20261101-000000.sql.gz", "someone-elses-file.zip"].sort(),
    );
  });

  it("copies the newest archive and the newest database backup to the copy folder, and prunes only its own old copies", async () => {
    fs.mkdirSync(offsite);
    process.env.TETHR_BACKUP_COPY_DIR = offsite;
    aged(path.join(backups, "paperclip-20261111-090000.sql.gz"), 1, "older database backup");
    aged(path.join(backups, "paperclip-20261112-100000.sql.gz"), 0, "newest database backup");
    aged(path.join(offsite, `${ARCHIVE_PREFIX}20261101-000000.zip`), 9);
    aged(path.join(offsite, "paperclip-20261101-000000.sql.gz"), 9);
    aged(path.join(offsite, "family-photos.zip"), 400);

    const status = await runBackup(BACKUP_AT);
    expect(fs.readdirSync(offsite).sort()).toEqual(["family-photos.zip", "paperclip-20261112-100000.sql.gz", `${ARCHIVE_PREFIX}20261112-153000.zip`].sort());
    expect(fs.readFileSync(path.join(offsite, "paperclip-20261112-100000.sql.gz"), "utf8")).toBe("newest database backup");
    expect(fs.readFileSync(path.join(offsite, status.last!.file))).toEqual(fs.readFileSync(path.join(backups, status.last!.file)));
    expect(status).toMatchObject({ copyDir: offsite, copyError: null, warning: null });
    expect(status.lastCopy?.file).toBe(status.last!.file);
    expect(backupStatus().lastCopy?.file).toBe(status.last!.file);
  });

  it("refuses a copy folder inside tethr's shared folder or the chat's workspace, which every chat can read", async () => {
    const shared = path.join(dir, "drive", "00 Tethr");
    for (const inside of [path.join(shared, "backups"), path.join(dir, "workspace", "files", "backups")]) {
      fs.mkdirSync(inside, { recursive: true });
      process.env.TETHR_MIRROR_ALLOW_TEST = "1";
      process.env.TETHR_MIRROR_DIR = shared;
      process.env.TETHR_BACKUP_COPY_DIR = inside;
      try {
        const status = await runBackup(BACKUP_AT);
        expect(status.copyError, inside).toBe(`The folder ${inside} is inside tethr's shared folder, which every chat can read, so nothing is copied there. Pick a folder outside it.`);
        expect(fs.readdirSync(inside), inside).toEqual([]);
      } finally {
        delete process.env.TETHR_MIRROR_ALLOW_TEST;
        delete process.env.TETHR_MIRROR_DIR;
      }
    }
  });

  it("says so plainly when the copy folder isn't there, and makes nothing in its place", async () => {
    process.env.TETHR_BACKUP_COPY_DIR = offsite;
    const status = await runBackup();
    expect(fs.existsSync(offsite)).toBe(false);
    expect(status.last).not.toBeNull();
    expect(status.copyError).toBe(`The folder ${offsite} isn't there.`);
    expect(status.warning).toMatch(/Nothing new was copied off this computer/);
  });

  it("is for instance admins only: the backup, the lost stores, and clearing one", async () => {
    const appFor = (actor: Record<string, unknown>) => {
      const app = express();
      app.use(express.json());
      app.use((req, _res, next) => {
        (req as unknown as { actor: unknown }).actor = actor;
        next();
      });
      // The routes touch the files only (the activity log is best effort).
      app.use("/api", tethrStoresRoutes({} as never));
      return app;
    };
    const admin = appFor({ type: "board", source: "local_implicit", userId: "owner", isInstanceAdmin: true });
    const member = appFor({ type: "board", source: "session", userId: "teammate", isInstanceAdmin: false, companyIds: [A] });
    const agent = appFor({ type: "agent", agentId: "agent-1", companyId: A });

    fs.writeFileSync(process.env.TETHR_PAUSED_FILE!, "{broken");
    for (const who of [member, agent]) {
      expect((await request(who).get("/api/tethr/admin/backup")).status).toBe(403);
      expect((await request(who).post("/api/tethr/admin/backup")).status).toBe(403);
      expect((await request(who).get(`/api/tethr/${A}/stores/lost`)).status).toBe(403);
      expect((await request(who).post(`/api/tethr/${A}/stores/tethr-paused.json/clear`)).status).toBe(403);
    }
    expect(isAgentsPaused(A)).toBe(true);

    const ran = await request(admin).post("/api/tethr/admin/backup");
    expect(ran.status).toBe(200);
    expect(ran.body.last.file).toMatch(/^tethr-stores-\d{8}-\d{6}\.zip$/);
    expect((await request(admin).get("/api/tethr/admin/backup")).body.last.file).toBe(ran.body.last.file);

    const lost = await request(admin).get(`/api/tethr/${A}/stores/lost`);
    expect(lost.body.lost).toMatchObject([{ name: "tethr-paused.json", meaning: expect.stringContaining("agents stay paused") }]);
    expect((await request(admin).post(`/api/tethr/${A}/stores/nope.json/clear`)).status).toBe(404);
    expect((await request(admin).post(`/api/tethr/${A}/stores/tethr-paused.json/clear`)).body).toEqual({ cleared: true });
    expect(isAgentsPaused(A)).toBe(false);
    expect((await request(admin).get(`/api/tethr/${A}/stores/lost`)).body.lost).toEqual([]);
  });
});

describe("tethr: the times a schedule names", () => {
  // Friday, November 13, 2026, 5:00 pm in New York.
  const fridayEvening = new Date("2026-11-13T22:00:00.000Z");

  it("finds the latest time within six hours, or none", () => {
    expect(lastTickWithin("0 15 * * 5", "America/New_York", fridayEvening)?.toISOString()).toBe("2026-11-13T20:00:00.000Z");
    expect(lastTickWithin("30 8 * * *", "America/New_York", fridayEvening)).toBeNull();
    expect(lastTickWithin("0 9 * * 1", "America/New_York", fridayEvening)).toBeNull();
    expect(lastTickWithin("0 */2 * * *", "America/New_York", fridayEvening)?.toISOString()).toBe("2026-11-13T21:00:00.000Z");
    expect(lastTickWithin("0 17 * * *", "America/New_York", fridayEvening)?.toISOString()).toBe("2026-11-13T22:00:00.000Z");
  });

  it("finds the next time, in the schedule's own time zone and across a clock change", () => {
    expect(nextTickAfter("0 9 * * 1", "America/New_York", fridayEvening)?.toISOString()).toBe("2026-11-16T14:00:00.000Z");
    expect(nextTickAfter("30 8 * * *", "America/New_York", fridayEvening)?.toISOString()).toBe("2026-11-14T13:30:00.000Z");
    expect(nextTickAfter("0 17 * * *", "America/New_York", fridayEvening)?.toISOString()).toBe("2026-11-14T22:00:00.000Z");
    expect(nextTickAfter("0 9 1 * *", "Asia/Kolkata", fridayEvening)?.toISOString()).toBe("2026-12-01T03:30:00.000Z");
    // Clocks went back on November 1: 9 am is an hour later in UTC than the week before.
    expect(nextTickAfter("0 9 * * *", "America/New_York", new Date("2026-10-31T20:00:00.000Z"))?.toISOString()).toBe("2026-11-01T14:00:00.000Z");
    expect(nextTickAfter("0 9 31 2 *", "UTC", fridayEvening)).toBeNull();
  });
});

const support = await getEmbeddedPostgresTestSupport();
const describePg = support.supported ? describe : describe.skip;

describePg("tethr stores: the mirror in Postgres", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let companyId!: string;

  const mirrored = async (key: string) => (await db.select().from(tethrStoreMirror).where(eq(tethrStoreMirror.key, key)))[0]?.value;
  const bells = async () => (await db.select().from(tethrNotifications).where(eq(tethrNotifications.companyId, companyId))).filter((n) => /one of its files/.test(n.title));

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-tethr-stores-");
    db = createDb(tempDb.connectionString);
    useTempStores();
    companyId = (await seedTethrCore(db)).companyId;
    dropTempStores();
  }, 60_000);

  afterAll(async () => {
    await settleBackgroundRuns(db);
    await tempDb?.cleanup();
  });

  beforeEach(async () => {
    useTempStores();
    await db.delete(tethrStoreMirror);
    await db.delete(tethrNotifications);
    connectStores(db);
  });

  afterEach(() => {
    disconnectStores();
    dropTempStores();
  });

  it("mirrors every write of a store, whole", async () => {
    await addSideChat(companyId, "t1", "Plan the launch");
    expect(await mirrored("tethr-chats.json")).toEqual(JSON.parse(fs.readFileSync(process.env.TETHR_CHATS_FILE!, "utf8")));
    await markTainted(companyId, "t1");
    expect(((await mirrored("tethr-chats.json")) as Record<string, { tainted: Record<string, string> }>)[companyId]!.tainted.t1).toBeTruthy();
    const notes = companyStore<{ n?: number }>("TETHR_QUESTIONS_FILE", "tethr-questions.json");
    await notes.update(companyId, () => ({ n: 3 }));
    expect(await mirrored("tethr-questions.json")).toEqual({ [companyId]: { n: 3 } });
    await setThrottle(companyId, true, { by: "tester" });
    expect(await mirrored("tethr-paused.json")).toMatchObject({ [companyId]: { paused: true } });
  });

  it("restores an unreadable store from its mirror, keeps the copy, and rings the bell once", async () => {
    await addSideChat(companyId, "t1", "Plan the launch");
    await markTainted(companyId, "t1");
    const file = process.env.TETHR_CHATS_FILE!;
    const good = fs.readFileSync(file, "utf8");
    fs.writeFileSync(file, good.slice(0, 31));
    // The read that finds it answers safely at once; the restore lands a moment later.
    expect(isTainted(companyId, "t-any")).toBe(true);
    expect(await recoverStore(CHATS_STORE)).toBe("fine");
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual(JSON.parse(good));
    expect(listSideChats(companyId).map((c) => c.threadId)).toEqual(["t1"]);
    expect(isTainted(companyId, "t1")).toBe(true);
    expect(isTainted(companyId, "t-any")).toBe(false);
    expect(storeLoss(CHATS_STORE)).toBeNull();
    expect(fs.readFileSync(path.join(dir, keptCopies(file)[0]!), "utf8")).toBe(good.slice(0, 31));
    const rang = await bells();
    expect(rang).toHaveLength(1);
    expect(rang[0]!.title).toBe("tethr restored one of its files");
    expect(rang[0]!.body).toContain("tethr-chats.json");
    listSideChats(companyId);
    await recoverStore(CHATS_STORE);
    expect(await bells()).toHaveLength(1);
  });

  it("a change made while a store is unreadable lands on the restored content, not on an empty stand-in", async () => {
    await addSideChat(companyId, "t1", "First");
    const file = process.env.TETHR_CHATS_FILE!;
    fs.writeFileSync(file, "oops");
    await addSideChat(companyId, "t2", "Second");
    expect(listSideChats(companyId).map((c) => c.threadId).sort()).toEqual(["t1", "t2"]);
    expect(storeLoss(CHATS_STORE)).toBeNull();
    expect(((await mirrored("tethr-chats.json")) as Record<string, { sideChats: unknown[] }>)[companyId]!.sideChats).toHaveLength(2);
  });

  it("with nothing in the mirror the store starts empty, fails safe, and the bell says what that means", async () => {
    fs.writeFileSync(process.env.TETHR_PAUSED_FILE!, "]]");
    expect(isAgentsPaused(companyId)).toBe(true);
    expect(await recoverStore(THROTTLE_STORE)).toBe("lost");
    expect(isAgentsPaused(companyId)).toBe(true);
    expect(storeLoss(THROTTLE_STORE)).toMatchObject({ noMirror: true, notified: true });
    const rang = await bells();
    expect(rang).toHaveLength(1);
    expect(rang[0]!.title).toBe("tethr couldn't read one of its files");
    expect(rang[0]!.body).toContain("the agents stay paused");
    expect(lostStoreText(THROTTLE_STORE, storeLoss(THROTTLE_STORE)!, "lost").body).toContain("no saved copy");
  });

  it("at boot: a missing store comes back, a file with no mirror row is mirrored, and no readable file changes", async () => {
    // A realistic install from before the mirror: files written by hand in their own formatting.
    const files: Record<string, string> = {
      "tethr-chats.json": `{"${companyId}":{"sideChats":[{"threadId":"t1","title":"Old chat","createdAt":"2026-11-08T10:00:00.000Z"}],"tainted":{"t1":"2026-11-09T10:00:00.000Z"},"sessions":{"${companyId}":{"sessionId":"s-1","sessionParams":{"cwd":"/x"},"lastTurnAt":"2026-11-12T10:00:00.000Z","contextTokens":120000}}}}\n`,
      "tethr-paused.json": JSON.stringify({ [companyId]: { paused: true, by: "someone", at: "2026-11-12T09:00:00.000Z" } }, null, 2),
      "tethr-integrations.json": JSON.stringify({ [companyId]: { defaultMode: "ask", connectors: { Gmail: { mode: "auto", autonomy: { spend: { mode: "ask", monthlyCapUsd: null } } } }, zeta: 1, alpha: 2 } }, null, 4),
      "tethr-connector-changes.json": JSON.stringify({ [companyId]: { changes: [{ id: "c1", at: "2026-11-11T01:00:00.000Z", connector: "Google Ads", tool: "ads_set_budget", summary: "Budget", cls: "money", how: "approved", by: "@paid-ads", amount: 912, hash: "h", ok: true }] } }),
      "tethr-setup.json": JSON.stringify({ [companyId]: { completedAt: "2026-11-10T00:00:00.000Z", timezone: "America/Los_Angeles" } }, null, 2),
      "tethr-studies.json": "",
    };
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);

    const first = await restoreAndMirrorStores(db);
    expect(first.restored).toEqual([]);
    expect(first.lost).toEqual([]);
    expect(first.mirrored.sort()).toEqual(Object.keys(files).sort());
    for (const [name, text] of Object.entries(files)) {
      expect(fs.readFileSync(path.join(dir, name), "utf8")).toBe(text);
      if (text) expect(await mirrored(name)).toEqual(JSON.parse(text));
    }
    // The stores read what the files say, and reading changes nothing.
    expect(isAgentsPaused(companyId)).toBe(true);
    expect(isTainted(companyId, "t1")).toBe(true);
    expect(getIntegrations(companyId).connectors.Gmail!.mode).toBe("auto");
    expect(fs.readdirSync(dir).filter((n) => /corrupt|lost|replaced/.test(n))).toEqual([]);
    for (const [name, text] of Object.entries(files)) expect(fs.readFileSync(path.join(dir, name), "utf8")).toBe(text);

    // A fresh disk: the files are gone, one came back empty. The next boot restores them.
    fs.rmSync(path.join(dir, "tethr-chats.json"));
    fs.rmSync(path.join(dir, "tethr-paused.json"));
    fs.writeFileSync(path.join(dir, "tethr-integrations.json"), "");
    expect(isAgentsPaused(companyId)).toBe(false);
    const second = await restoreAndMirrorStores(db);
    expect(second.restored.sort()).toEqual(["tethr-chats.json", "tethr-integrations.json", "tethr-paused.json"]);
    expect(isAgentsPaused(companyId)).toBe(true);
    expect(isTainted(companyId, "t1")).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "tethr-chats.json"), "utf8"))).toEqual(JSON.parse(files["tethr-chats.json"]!));
    expect(getIntegrations(companyId).connectors.Gmail!.mode).toBe("auto");
    expect(await bells()).toHaveLength(0);
  });

  it("at boot: an unreadable store is restored, or fails safe when the mirror has nothing", async () => {
    await setThrottle(companyId, false, { by: "tester" });
    await markTainted(companyId, "t1");
    fs.writeFileSync(process.env.TETHR_CHATS_FILE!, "{broken");
    await db.delete(tethrStoreMirror).where(eq(tethrStoreMirror.key, "tethr-paused.json"));
    fs.writeFileSync(process.env.TETHR_PAUSED_FILE!, "{broken");
    disconnectStores();
    const result = await restoreAndMirrorStores(db);
    expect(result.restored).toEqual(["tethr-chats.json"]);
    expect(result.lost).toEqual(["tethr-paused.json"]);
    expect(isTainted(companyId, "t1")).toBe(true);
    expect(isTainted(companyId, "t2")).toBe(false);
    expect(isAgentsPaused(companyId)).toBe(true);
    expect((await bells()).map((b) => b.title).sort()).toEqual(["tethr couldn't read one of its files", "tethr restored one of its files"]);
  });

  it("mirrors the built-in memory files and learned skills, and writes them back when they are missing", async () => {
    await changeMemory(companyId, "company", [{ action: "add", content: "The clinic partner program pays per completed visit." }], { by: "tester" });
    await saveSkill(companyId, { name: "weekly-report", description: "How the weekly report is built", body: "Pull the numbers first, then write three lines.\n" });
    await saveSkill(companyId, { name: "old-skill", description: "Going away", body: "A skill that is removed again in this test.\n" });
    await deleteSkill(companyId, "old-skill");
    const root = builtinMemoryRoot();
    const memoryFile = path.join(root, companyId, "MEMORY.md");
    const skillFile = path.join(root, companyId, "skills", "weekly-report", "SKILL.md");
    const memoryText = fs.readFileSync(memoryFile, "utf8");
    const skillText = fs.readFileSync(skillFile, "utf8");
    expect(await mirrored(`file:memory/${companyId}/MEMORY.md`)).toEqual({ text: memoryText });
    expect(await mirrored(`file:memory/${companyId}/skills/weekly-report/SKILL.md`)).toEqual({ text: skillText });
    expect(await mirrored(`file:memory/${companyId}/skills/old-skill/SKILL.md`)).toBeUndefined();

    // A fresh disk: the assistant home is gone. Boot writes the files back as they were.
    fs.rmSync(root, { recursive: true, force: true });
    expect(await restoreMemoryFiles(root)).toBe(2);
    expect(fs.readFileSync(memoryFile, "utf8")).toBe(memoryText);
    expect(fs.readFileSync(skillFile, "utf8")).toBe(skillText);
    expect(fs.existsSync(path.join(root, companyId, "skills", "old-skill"))).toBe(false);
    // Nothing is written over a file that is there.
    fs.writeFileSync(memoryFile, "changed by hand");
    expect(await restoreMemoryFiles(root)).toBe(0);
    expect(fs.readFileSync(memoryFile, "utf8")).toBe("changed by hand");
    // Boot does the same, and leaves out a company that was deleted since.
    fs.rmSync(root, { recursive: true, force: true });
    await db.insert(tethrStoreMirror).values({ key: `file:memory/${B}/MEMORY.md`, value: { text: "a deleted company's notes" } });
    expect((await restoreAndMirrorStores(db)).memoryFilesRestored).toBe(2);
    expect(fs.readFileSync(skillFile, "utf8")).toBe(skillText);
    expect(fs.existsSync(path.join(root, B))).toBe(false);
  });

  it("wiping a company removes its memory folder and mirror rows; the mirror and the backup copy only companies that exist", async () => {
    const root = builtinMemoryRoot();
    const [old] = await db.insert(companies).values({ name: "Old Org", issuePrefix: "OLD" } as never).returning();
    await changeMemory(old!.id, "company", [{ action: "add", content: "The old org priced visits per hour." }], { by: "tester" });
    await changeMemory(companyId, "company", [{ action: "add", content: "The team prices visits per visit." }], { by: "tester" });
    expect(await mirrored(`file:memory/${old!.id}/MEMORY.md`)).toBeDefined();

    // A company deleted some other way leaves its folder behind: neither the mirror nor the backup copies it.
    fs.mkdirSync(path.join(root, B), { recursive: true });
    fs.writeFileSync(path.join(root, B, "MEMORY.md"), "a deleted company's notes");
    await restoreAndMirrorStores(db);
    expect(await mirrored(`file:memory/${B}/MEMORY.md`)).toBeUndefined();
    process.env.TETHR_BACKUP_DIR = path.join(dir, "backups-wipe");
    try {
      const status = await runBackup(new Date(), { db });
      const names = [...readZip(fs.readFileSync(path.join(process.env.TETHR_BACKUP_DIR, status.last!.file))).keys()];
      expect(names).toContain(`memory/${old!.id}/MEMORY.md`);
      expect(names.filter((n) => n.startsWith(`memory/${B}/`))).toEqual([]);
    } finally {
      delete process.env.TETHR_BACKUP_DIR;
    }

    // The wipe: its folder and its rows are gone, so nothing of it is copied again.
    const result = await runReset(db, ["OLD"]);
    expect(result.errors).toEqual([]);
    expect(result.memoryFoldersRemoved).toBe(1);
    expect(fs.existsSync(path.join(root, old!.id))).toBe(false);
    expect(await mirrored(`file:memory/${old!.id}/MEMORY.md`)).toBeUndefined();
    expect(fs.existsSync(path.join(root, companyId, "MEMORY.md"))).toBe(true);
  });
});

describePg("tethr: work that survives a restart", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let companyId!: string;
  const asked: string[] = [];
  const slackPosts: Array<{ channel?: string; threadTs?: string; text: string }> = [];
  const line = (o: unknown) => JSON.stringify(o) + "\n";

  /** A fake Claude: answers at once, except a message that says HANG, which never finishes (the server "dies" on it). */
  const fakeExecute = async (ctx: AdapterExecutionContext): Promise<AdapterExecutionResult> => {
    const prompt = String((ctx.context as { tethrPrompt?: string }).tethrPrompt ?? "");
    const ask = prompt.split("\n\n").pop() ?? "";
    asked.push(ask);
    if (ask.includes("HANG")) await new Promise(() => {});
    const sessionId = `sess-${asked.length}`;
    await ctx.onLog("stdout", line({ type: "system", subtype: "init", session_id: sessionId }));
    await ctx.onLog("stdout", line({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: `Answer to: ${ask}` } } }));
    await ctx.onLog("stdout", line({ type: "result", result: `Answer to: ${ask}`, is_error: false, session_id: sessionId }));
    return {
      exitCode: 0,
      signal: null,
      timedOut: false,
      sessionId,
      sessionParams: { sessionId, cwd: String(ctx.config.cwd) },
      usage: { inputTokens: 5, cachedInputTokens: 0, outputTokens: 5 },
      model: "claude-sonnet-5",
      provider: "anthropic",
      biller: "anthropic",
      billingType: "subscription",
      costUsd: 0,
      summary: `Answer to: ${ask}`,
    };
  };

  const rowOf = async (runId: string) => (await db.select().from(tethrRouteRuns).where(eq(tethrRouteRuns.id, runId)))[0]!;
  async function waitFor(runId: string, statuses: string[]) {
    for (let i = 0; i < 300; i++) {
      const row = await rowOf(runId);
      if (row && statuses.includes(row.status)) return row;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`run ${runId} never reached ${statuses.join("/")}`);
  }
  /** The turn that hangs has reached the fake Claude (its status turns "running" a moment earlier). */
  async function untilHanging(runId: string) {
    await waitFor(runId, ["running"]);
    for (let i = 0; i < 300 && !asked.some((a) => a.includes("HANG")); i++) await new Promise((r) => setTimeout(r, 20));
  }
  /** The server stops: what the old process held in memory is gone. Then it boots again with a fresh runner. */
  async function restart() {
    resetAssistantRunnerForTests();
    const runner = assistantRunner(db, { execute: fakeExecute });
    setAssistantRunnerForTests(runner);
    return recoverTurnsAfterRestart(db, { waitForServer: false });
  }
  const appFor = (actor: Record<string, unknown>) => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as unknown as { actor: unknown }).actor = actor;
      next();
    });
    app.use("/api", tethrRoutes(db));
    return app;
  };

  beforeAll(async () => {
    useTempStores();
    delete process.env.ANTHROPIC_API_KEY;
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-tethr-restart-");
    db = createDb(tempDb.connectionString);
    companyId = (await seedTethrCore(db)).companyId;
    initTethrAdapter(db);
    setSlackChatPosterForTests(async (post) => {
      slackPosts.push(post);
      return { ok: true };
    });
  }, 60_000);

  afterAll(async () => {
    await settleBackgroundRuns(db);
    setSlackChatPosterForTests(null);
    setAssistantRunnerForTests(null);
    resetAssistantRunnerForTests();
    await tempDb?.cleanup();
    dropTempStores();
  });

  beforeEach(async () => {
    resetAssistantRunnerForTests();
    asked.length = 0;
    slackPosts.length = 0;
    await db.delete(tethrRouteRuns);
  });

  it("runs a person's waiting messages after a restart, in order, and marks the running one cut off", async () => {
    const before = assistantRunner(db, { execute: fakeExecute });
    const running = await before.send({ companyId, threadId: companyId, text: "HANG on this one", requestedByUserId: "owner" });
    await untilHanging(running.routeRunId);
    const second = await before.send({ companyId, threadId: companyId, text: "second message", requestedByUserId: "owner" });
    const third = await before.send({ companyId, threadId: companyId, text: "third message", requestedByUserId: "owner" });
    // Turns tethr started itself, and a run of the old engine, were open too.
    const [system] = await db.insert(tethrRouteRuns).values({ companyId, requestText: "Idea check", invocationSource: "chat", threadId: companyId, sourceKey: "chat-system", status: "queued", hops: [] }).returning();
    const [study] = await db.insert(tethrRouteRuns).values({ companyId, requestText: "Researching", invocationSource: "chat", threadId: companyId, sourceKey: "tethr-study", status: "running", hops: [] }).returning();
    const [classic] = await db.insert(tethrRouteRuns).values({ companyId, requestText: "old engine", invocationSource: "slack", status: "working", hops: [] }).returning();
    expect((await rowOf(second.routeRunId)).status).toBe("queued");
    asked.length = 0;

    const recovery = await restart();
    expect(recovery.resumed.map((t) => t.runId)).toEqual([second.routeRunId, third.routeRunId]);
    expect(recovery.cutOff).toEqual([running.routeRunId]);

    expect(await rowOf(running.routeRunId)).toMatchObject({ status: "failed", error: TURN_CUT_OFF_ERROR });
    expect(await waitFor(second.routeRunId, ["done", "failed"])).toMatchObject({ status: "done", resultText: "Answer to: second message" });
    expect(await waitFor(third.routeRunId, ["done", "failed"])).toMatchObject({ status: "done", resultText: "Answer to: third message" });
    expect(asked).toEqual(["second message", "third message"]);
    // A private turn or a study step keeps failing closed: its prompt lived in memory only.
    expect(await rowOf(system!.id)).toMatchObject({ status: "failed", error: TURN_CUT_OFF_SYSTEM_ERROR });
    expect(await rowOf(study!.id)).toMatchObject({ status: "failed", error: TURN_CUT_OFF_SYSTEM_ERROR });
    expect((await rowOf(classic!.id)).error).toMatch(/^Interrupted/);
    // A second boot finds nothing left to do.
    expect(await restart()).toMatchObject({ resumed: [], cutOff: [], failed: [] });
  });

  it("offers Send again on the cut-off message: once, to a person, with the same words", async () => {
    const before = assistantRunner(db, { execute: fakeExecute });
    const running = await before.send({ companyId, threadId: companyId, text: "HANG then plan the launch\n[Attached file: files/uploads/2026-11-12/brief.md]", requestedByUserId: "owner" });
    await untilHanging(running.routeRunId);
    await restart();
    asked.length = 0;

    const person = appFor({ type: "board", source: "local_implicit", userId: "owner", isInstanceAdmin: true });
    const agent = appFor({ type: "agent", agentId: "agent-1", companyId });
    const runs = await request(person).get(`/api/tethr/${companyId}/chats/${companyId}/runs`);
    expect(runs.body.find((r: { id: string }) => r.id === running.routeRunId)).toMatchObject({ status: "failed", cutOff: true, error: TURN_CUT_OFF_ERROR });

    expect((await request(agent).post(`/api/tethr/${companyId}/chat-turns/${running.routeRunId}/resend`)).status).toBe(403);
    expect(asked).toEqual([]);

    // The fake Claude would hang on the same words again, so let this one through.
    await db.update(tethrRouteRuns).set({ requestText: "plan the launch\n[Attached file: files/uploads/2026-11-12/brief.md]" }).where(eq(tethrRouteRuns.id, running.routeRunId));
    const sent = await request(person).post(`/api/tethr/${companyId}/chat-turns/${running.routeRunId}/resend`);
    expect(sent.status).toBe(202);
    expect(sent.body.threadId).toBe(companyId);
    const again = await waitFor(sent.body.routeRunId, ["done", "failed"]);
    expect(again).toMatchObject({ status: "done", requestedByUserId: "owner", requestText: "plan the launch\n[Attached file: files/uploads/2026-11-12/brief.md]" });
    expect(await rowOf(running.routeRunId)).toMatchObject({ status: "failed", error: TURN_RESENT_ERROR });

    // Once only, and never for a message that wasn't cut off.
    expect((await request(person).post(`/api/tethr/${companyId}/chat-turns/${running.routeRunId}/resend`)).status).toBe(409);
    expect((await request(person).post(`/api/tethr/${companyId}/chat-turns/${sent.body.routeRunId}/resend`)).status).toBe(409);
    expect((await request(person).post(`/api/tethr/${companyId}/chat-turns/not-a-run/resend`)).status).toBe(409);
    const after = await request(person).get(`/api/tethr/${companyId}/chats/${companyId}/runs`);
    expect(after.body.filter((r: { cutOff: boolean }) => r.cutOff)).toEqual([]);
  });

  it("tells the Slack conversation its turn was cut off, once, and still answers a Slack message that was waiting", async () => {
    const dm = { channel: "D111", dm: true, askedBy: "U1" };
    const thread = { channel: "C222", threadTs: "1700000000.000100", dm: false, askedBy: "U1" };
    const before = assistantRunner(db, { execute: fakeExecute });
    const running = await before.send({ companyId, threadId: companyId, text: "HANG from Slack", slack: thread });
    await untilHanging(running.routeRunId);
    const waiting = await before.send({ companyId, threadId: companyId, text: "what's next?", slack: dm });
    for (let i = 0; i < 50 && (await db.select().from(tethrTurnSlackTargets)).length < 2; i++) await new Promise((r) => setTimeout(r, 20));
    expect((await db.select().from(tethrTurnSlackTargets)).map((t) => t.runId).sort()).toEqual([running.routeRunId, waiting.routeRunId].sort());

    const recovery = await restart();
    expect(recovery.slackTold).toBe(1);
    expect(slackPosts[0]).toEqual({ channel: "C222", threadTs: "1700000000.000100", text: "tethr restarted while it was working on this, so it was cut off. Send it again to carry on." });

    await waitFor(waiting.routeRunId, ["done", "failed"]);
    for (let i = 0; i < 100 && slackPosts.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
    expect(slackPosts[1]).toMatchObject({ channel: "D111", text: "Answer to: what's next?" });
    for (let i = 0; i < 50 && (await db.select().from(tethrTurnSlackTargets)).length; i++) await new Promise((r) => setTimeout(r, 20));
    expect(await db.select().from(tethrTurnSlackTargets)).toEqual([]);
    // Booting again says nothing more in Slack.
    await restart();
    expect(slackPosts).toHaveLength(2);
  });

  it("runs a schedule missed in the last six hours once, and moves an older, a paused or a throttled one on without running", async () => {
    setAssistantRunnerForTests(assistantRunner(db, { execute: fakeExecute }));
    const now = new Date();
    const HOUR = 60 * 60 * 1000;
    const ago = (hours: number) => {
      const at = new Date(now.getTime() - hours * HOUR);
      at.setUTCSeconds(0, 0);
      return at;
    };
    const dailyAt = (at: Date) => `${at.getUTCMinutes()} ${at.getUTCHours()} * * *`;
    // The scorecard should have fired two hours ago, the brief eight hours ago, the plan three days ago.
    const rhythm = await applyRhythm(
      db,
      companyId,
      {
        scorecard: { enabled: true, cron: dailyAt(ago(2)), slack: false },
        brief: { enabled: true, cron: dailyAt(ago(8)), slack: false },
        plan: { enabled: true, cron: `${ago(72).getUTCMinutes()} ${ago(72).getUTCHours()} * * ${ago(72).getUTCDay()}`, slack: false },
      },
      "UTC",
      { userId: "owner" },
    );
    await updateSetup(companyId, (setup) => ({ ...setup, rhythm }));
    const missedAt = { scorecard: ago(2), brief: ago(8), plan: ago(72) };
    const miss = async (key: keyof typeof missedAt, at = missedAt[key]) => db.update(routineTriggers).set({ nextRunAt: at }).where(eq(routineTriggers.routineId, rhythm[key].routineId!));
    const nextRun = async (key: keyof typeof missedAt) => (await db.select().from(routineTriggers).where(eq(routineTriggers.routineId, rhythm[key].routineId!)))[0]!.nextRunAt!;
    const runsOf = async (key: keyof typeof missedAt) => db.select().from(routineRuns).where(eq(routineRuns.routineId, rhythm[key].routineId!));
    for (const key of ["scorecard", "brief", "plan"] as const) await miss(key);

    const sorted = await sortMissedSchedules(db, now);
    expect(sorted.due.map((d) => d.routineId)).toEqual([rhythm.scorecard.routineId]);
    expect(sorted.skipped.map((s) => [s.routineId, s.reason]).sort()).toEqual(
      [
        [rhythm.brief.routineId, "missed more than six hours ago"],
        [rhythm.plan.routineId, "missed more than six hours ago"],
      ].sort(),
    );
    expect((await nextRun("brief")).getTime()).toBe(ago(8).getTime() + 24 * HOUR);
    expect((await nextRun("plan")).getTime()).toBe(ago(72).getTime() + 7 * 24 * HOUR);
    expect((await nextRun("scorecard")).getTime()).toBe(ago(2).getTime());

    // Core's scheduler makes its first tick: the one that is due runs, once.
    const scheduler = routineService(db);
    expect((await scheduler.tickScheduledTriggers(now)).triggered).toBe(1);
    expect((await scheduler.tickScheduledTriggers(now)).triggered).toBe(0);
    expect(await runsOf("scorecard")).toHaveLength(1);
    expect(await runsOf("brief")).toHaveLength(0);
    expect(await runsOf("plan")).toHaveLength(0);
    const [{ linkedIssueId }] = await runsOf("scorecard");
    let status = "";
    for (let i = 0; i < 250 && status !== "done"; i++) {
      await new Promise((r) => setTimeout(r, 100));
      [{ status }] = await db.select({ status: issues.status }).from(issues).where(eq(issues.id, linkedIssueId!));
    }
    expect(status).toBe("done");
    // One scheduled turn reached the fake Claude: the scorecard's, in the Operations chat.
    const scheduled = (await db.select().from(tethrRouteRuns)).filter((r) => r.requestText.startsWith("Scheduled: "));
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]).toMatchObject({ status: "done", sourceKey: "chat-system" });
    // Sorting again, or another boot, runs nothing more.
    expect(await sortMissedSchedules(db, now)).toEqual({ due: [], skipped: [] });

    // The agents are paused: a fresh miss moves on without running.
    await miss("scorecard");
    await setThrottle(companyId, true, { by: "tester" });
    expect((await sortMissedSchedules(db, now)).skipped).toMatchObject([{ routineId: rhythm.scorecard.routineId, reason: "the agents are paused" }]);
    await setThrottle(companyId, false, { by: "tester" });

    // Its agent is paused: the same.
    await miss("scorecard");
    const [routine] = await db.select().from(routines).where(eq(routines.id, rhythm.scorecard.routineId!));
    await db.update(agents).set({ status: "paused" }).where(eq(agents.id, routine!.assigneeAgentId!));
    expect((await sortMissedSchedules(db, now)).skipped).toMatchObject([{ reason: "its agent is paused" }]);
    await db.update(agents).set({ status: "idle" }).where(eq(agents.id, routine!.assigneeAgentId!));

    // A paused routine is left exactly as it is, and core never fires it.
    await miss("scorecard");
    await db.update(routines).set({ status: "paused" }).where(eq(routines.id, rhythm.scorecard.routineId!));
    expect(await sortMissedSchedules(db, now)).toEqual({ due: [], skipped: [] });
    expect((await nextRun("scorecard")).getTime()).toBe(ago(2).getTime());
    expect((await scheduler.tickScheduledTriggers(now)).triggered).toBe(0);
    expect(await runsOf("scorecard")).toHaveLength(1);
  }, 60_000);
});
