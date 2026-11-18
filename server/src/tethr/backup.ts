import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Db } from "@paperclipai/db";
import { companies } from "@paperclipai/db";
import { TETHR_VERSION } from "@paperclipai/shared";
import { loadConfig } from "../config.js";
import { logger } from "../middleware/logger.js";
import { readableRoots } from "./assistant/workspace.js";
import { writeAtomic } from "./atomic.js";
import { logFailure } from "./best-effort.js";
import { builtinMemoryRoot } from "./hermes/memory-layer.js";
import { mirrorAllMemoryFiles } from "./hermes/memory-mirror.js";
import { instanceStores } from "./reset.js";
import { mirrorStoreNow, storePath } from "./store-file.js";
import { DAY, HOUR, MINUTE } from "./time.js";
import { writeZip, type ZipEntry } from "./zip.js";

// Backups that leave the machine (phase 34). Once an hour, and on demand, tethr
// writes one archive of what lives outside Postgres: the instance stores, the
// built-in memory files and learned skills, and a manifest. It lands next to
// core's database backups and is kept seven days. When TETHR_BACKUP_COPY_DIR
// names a folder (a synced one), the newest database backup and the newest
// archive are copied there too, so a copy exists off this computer.
//
// The archive holds what the stores hold (chat settings, notes, memory): keep
// the copy folder as private as the instance itself. A copy folder every chat can
// read (inside the shared 00 Tethr folder, or the chat's workspace) is refused.
// Only companies that still exist are in the archive.

export const ARCHIVE_PREFIX = "tethr-stores-";
const ARCHIVE_SUFFIX = ".zip";
export const BACKUP_KEEP_MS = 7 * DAY;
/** A memory file past this isn't a memory file; it's left out of the archive. */
const MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Core's database backups: "paperclip-<time>.sql.gz". */
const isDatabaseBackup = (name: string) => name.startsWith("paperclip-") && /\.sql(\.gz)?$/.test(name);

/**
 * Is this file one of core's own database backups, under an hour old? The fresh-start
 * wipe needs one (audit low, 2026-11-11: it used to take any recent non-empty file).
 * It must sit in the backup folder, be named like core's backups, and start like one:
 * gzip, or a SQL dump.
 */
export async function recentDatabaseBackup(file: string, now = Date.now()): Promise<boolean> {
  try {
    const dir = await fsp.realpath(backupDir());
    const real = await fsp.realpath(file);
    if (path.dirname(real) !== dir || !isDatabaseBackup(path.basename(real))) return false;
    const stat = await fsp.stat(real);
    if (!stat.isFile() || stat.size < 20 || now - stat.mtimeMs > 60 * 60 * 1000) return false;
    const handle = await fsp.open(real, "r");
    try {
      const head = Buffer.alloc(64);
      await handle.read(head, 0, 64, 0);
      return real.endsWith(".gz") ? head[0] === 0x1f && head[1] === 0x8b : /^(--|SET |CREATE |\\)/.test(head.toString("utf8"));
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

export interface BackupFile {
  file: string;
  at: string;
  sizeBytes: number;
}

export interface BackupStatus {
  /** Where the archives are written (beside core's database backups). */
  dir: string;
  /** The newest archive there. */
  last: BackupFile | null;
  /** TETHR_BACKUP_COPY_DIR, when set. */
  copyDir: string | null;
  /** The newest archive in the copy folder. */
  lastCopy: BackupFile | null;
  /** Why the last copy didn't happen, when it didn't. */
  copyError: string | null;
  /** Set while nothing has left this computer. Plain words for the page. */
  warning: string | null;
}

let lastCopyError: string | null = null;
/** The scheduled copy was failing the last time it ran: its alert went out once, and goes again only after a copy worked. */
let copyFailing = false;

/** Where archives go. Under tests never the real instance. */
export function backupDir(): string {
  if (process.env.TETHR_BACKUP_DIR) return process.env.TETHR_BACKUP_DIR;
  if (process.env.VITEST) return path.join(os.tmpdir(), `tethr-backups-test-${process.pid}`);
  return loadConfig().databaseBackupDir;
}

export function backupCopyDir(): string | null {
  const dir = process.env.TETHR_BACKUP_COPY_DIR?.trim();
  if (!dir) return null;
  return path.resolve(dir.startsWith("~/") ? path.join(os.homedir(), dir.slice(2)) : dir);
}

/** "20261112-153000", in local time like core's database backups. */
function fileStamp(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

const isArchive = (name: string) => name.startsWith(ARCHIVE_PREFIX) && name.endsWith(ARCHIVE_SUFFIX);

function newest(dir: string, match: (name: string) => boolean): BackupFile | null {
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter(match);
  } catch {
    return null;
  }
  const files = names.flatMap((name) => {
    try {
      const stat = fs.statSync(path.join(dir, name));
      return stat.isFile() ? [{ file: name, at: stat.mtime.toISOString(), sizeBytes: stat.size, mtimeMs: stat.mtimeMs }] : [];
    } catch {
      return [];
    }
  });
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const [first] = files;
  return first ? { file: first.file, at: first.at, sizeBytes: first.sizeBytes } : null;
}

/** A path as the file system has it (links followed), or as given when it isn't there. */
function realish(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

/** Is this folder somewhere a chat turn can read (the shared 00 Tethr folder, the chat's workspace)? */
function chatsCanRead(dir: string): boolean {
  const real = realish(dir);
  return readableRoots().some((root) => {
    const r = realish(root);
    return real === r || real.startsWith(r + path.sep);
  });
}

/**
 * The companies that still exist (a deleted one's memory folder isn't backed up
 * or mirrored). Null when the database can't say: then everything is backed up,
 * since a backup that leaves something out is worse than one that keeps too much.
 */
export async function liveCompanyIds(db: Db): Promise<Set<string> | null> {
  try {
    return new Set((await db.select({ id: companies.id }).from(companies)).map((c) => c.id));
  } catch (err) {
    logFailure("reading which companies exist, for the backup")(err);
    return null;
  }
}

/** Every file under `dir`, as paths relative to it (hidden files and oversized ones left out). */
async function filesUnder(dir: string, relative = ""): Promise<string[]> {
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(path.join(dir, relative), { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith(".")) continue;
    const rel = path.join(relative, entry.name);
    if (entry.isDirectory()) out.push(...(await filesUnder(dir, rel)));
    else if (entry.isFile() && (await fsp.stat(path.join(dir, rel))).size <= MAX_FILE_BYTES) out.push(rel);
  }
  return out;
}

async function archiveEntries(live: ReadonlySet<string> | null): Promise<ZipEntry[]> {
  const entries: ZipEntry[] = [];
  for (const store of instanceStores()) {
    const data = await fsp.readFile(storePath(store)).catch(() => null);
    if (data) entries.push({ name: `stores/${store.name}`, data });
  }
  const memoryRoot = builtinMemoryRoot();
  for (const rel of await filesUnder(memoryRoot)) {
    if (live && !live.has(rel.split(path.sep)[0] ?? "")) continue;
    entries.push({ name: `memory/${rel.split(path.sep).join("/")}`, data: await fsp.readFile(path.join(memoryRoot, rel)) });
  }
  return entries;
}

function manifestOf(entries: ZipEntry[], now: Date): ZipEntry {
  const manifest = {
    createdAt: now.toISOString(),
    tethrVersion: TETHR_VERSION,
    what: "tethr's instance stores (stores/) and built-in memory files and learned skills (memory/). The database has its own backup.",
    files: entries.map((e) => ({ path: e.name, bytes: e.data.length, sha256: crypto.createHash("sha256").update(e.data).digest("hex") })),
  };
  return { name: "manifest.json", data: Buffer.from(JSON.stringify(manifest, null, 2)) };
}

/** Delete our own files past seven days in `dir`, never the newest one. */
async function prune(dir: string, match: (name: string) => boolean, now: Date): Promise<number> {
  const keep = newest(dir, match)?.file;
  let removed = 0;
  for (const name of (await fsp.readdir(dir).catch(() => [])).filter(match)) {
    if (name === keep) continue;
    const stat = await fsp.stat(path.join(dir, name)).catch(() => null);
    if (!stat?.isFile() || now.getTime() - stat.mtimeMs <= BACKUP_KEEP_MS) continue;
    await fsp.rm(path.join(dir, name), { force: true });
    removed += 1;
  }
  return removed;
}

async function copyInto(dir: string, from: string): Promise<void> {
  const to = path.join(dir, path.basename(from));
  const [source, existing] = await Promise.all([fsp.stat(from), fsp.stat(to).catch(() => null)]);
  if (existing?.size === source.size) return;
  // Through a temp name, so a syncing folder never uploads half a file.
  const temp = path.join(dir, `.tethr-${crypto.randomBytes(6).toString("hex")}.tmp`);
  try {
    await fsp.copyFile(from, temp);
    await fsp.rename(temp, to);
  } catch (err) {
    await fsp.unlink(temp).catch(() => {});
    throw err;
  }
}

/** Copy the newest database backup and the newest archive to the copy folder. Returns why it couldn't, or null. */
async function copyOffMachine(dir: string, now: Date): Promise<string | null> {
  const copyDir = backupCopyDir();
  if (!copyDir) return null;
  // Never made here: a synced folder that isn't mounted would become a local folder of the same name.
  if (!fs.existsSync(copyDir) || !fs.statSync(copyDir).isDirectory()) return `The folder ${copyDir} isn't there.`;
  // The archive holds every store and memory file: never where a chat could read it.
  if (chatsCanRead(copyDir)) return `The folder ${copyDir} is inside tethr's shared folder, which every chat can read, so nothing is copied there. Pick a folder outside it.`;
  try {
    for (const match of [isArchive, isDatabaseBackup]) {
      const latest = newest(dir, match);
      if (latest) await copyInto(copyDir, path.join(dir, latest.file));
      await prune(copyDir, match, now);
    }
    return null;
  } catch (err) {
    return `Copying to ${copyDir} failed: ${err instanceof Error ? err.message : String(err)}`;
  }
}

function warningOf(status: Omit<BackupStatus, "warning">): string | null {
  if (!status.copyDir) return "Backups stay on this computer. Set TETHR_BACKUP_COPY_DIR to a synced folder so a copy leaves it.";
  if (status.copyError) return `Nothing new was copied off this computer. ${status.copyError}`;
  if (!status.lastCopy) return `Nothing has been copied to ${status.copyDir} yet.`;
  return null;
}

/** Where the backups stand, read from the folders themselves (so it survives a restart). */
export function backupStatus(): BackupStatus {
  const dir = backupDir();
  const copyDir = backupCopyDir();
  const status = { dir, last: newest(dir, isArchive), copyDir, lastCopy: copyDir ? newest(copyDir, isArchive) : null, copyError: copyDir ? lastCopyError : null };
  return { ...status, warning: warningOf(status) };
}

/**
 * Write one archive now, prune old ones, and copy the newest off the machine when
 * a folder is set. With `db`, only the memory files of companies that still exist.
 */
export async function runBackup(now: Date = new Date(), opts: { db?: Db } = {}): Promise<BackupStatus> {
  const dir = backupDir();
  await fsp.mkdir(dir, { recursive: true });
  const entries = await archiveEntries(opts.db ? await liveCompanyIds(opts.db) : null);
  const file = path.join(dir, `${ARCHIVE_PREFIX}${fileStamp(now)}${ARCHIVE_SUFFIX}`);
  await writeAtomic(file, writeZip([manifestOf(entries, now), ...entries], now));
  await fsp.chmod(file, 0o600).catch(() => {});
  await prune(dir, isArchive, now);
  lastCopyError = await copyOffMachine(dir, now);
  if (lastCopyError) logger.warn({ reason: lastCopyError }, "[tethr] backup wasn't copied off this computer");
  return backupStatus();
}

/** Stores and memory files (of the companies that still exist) to the mirror again, in case an earlier write's mirror step failed. */
async function refreshMirror(live: ReadonlySet<string> | null): Promise<void> {
  for (const store of instanceStores()) await mirrorStoreNow(store);
  await mirrorAllMemoryFiles(builtinMemoryRoot(), (id) => !live || live.has(id));
}

/** What a scheduled backup tells its caller about: the backup didn't run, or its copy off the computer failed. */
export type BackupFailure = "backup" | "copy";

/**
 * One scheduled backup: the mirror refreshed, one archive, the copy off the
 * machine. A backup that fails is logged and handed to `onFailure("backup")`; a
 * copy that fails is handed to `onFailure("copy")` once, and again only after a
 * copy has worked. It never throws.
 */
export async function scheduledBackup(db: Db, onFailure: (what: BackupFailure) => void = () => {}): Promise<void> {
  try {
    const live = await liveCompanyIds(db);
    await refreshMirror(live);
    const status = await runBackup(new Date(), { db });
    if (status.copyError && !copyFailing) onFailure("copy");
    copyFailing = !!status.copyError;
  } catch (err) {
    logFailure("the hourly tethr backup")(err);
    onFailure("backup");
  }
}

/** Once an hour (never under tests). `onFailure` hears about a backup that didn't run or a copy that failed (boot raises the alert). */
export function startBackups(db: Db, onFailure?: (what: BackupFailure) => void): void {
  if (process.env.VITEST) return;
  const run = () => void scheduledBackup(db, onFailure);
  setTimeout(run, 2 * MINUTE).unref();
  setInterval(run, HOUR).unref();
}
