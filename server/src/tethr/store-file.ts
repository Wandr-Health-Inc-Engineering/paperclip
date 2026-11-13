import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolvePaperclipInstanceRoot } from "../home-paths.js";
import { logger } from "../middleware/logger.js";
import { serialize, writeAtomic } from "./atomic.js";
import { logFailure } from "./best-effort.js";

// The one reader and writer for tethr's instance-folder JSON stores (phase 34).
//
// - A missing or empty file is an empty store. A file that is there but can't be
//   read as a JSON object is NEVER treated as empty: it is moved aside as
//   "<name>.corrupt-<time>" (kept, never deleted), a "<name>.lost" marker is
//   written beside it, and the store is restored from its mirror when one holds it.
// - While the marker stands, the store counts as lost (lostFor): the stores whose
//   loss would remove a safety read their safe value until a person clears it.
// - Every write also goes to the mirror (store-mirror.ts keeps it in Postgres), in
//   the same per-file serialized section. A mirror failure never fails the caller.
//
// The per-file lock (atomic.ts serialize) is in-process: tethr runs as ONE server
// process per instance folder.
//
// A new store makes two calls: define it with companyStore() (or storeRef() and
// editStore() for another shape), and add its line to instanceStores() in reset.ts.

/** A store: its file name in the instance folder (also its key in the mirror) and the env var that moves it. */
export interface StoreRef {
  name: string;
  envVar: string;
}

/** Why a store counts as lost, kept beside it as "<file>.lost". */
export interface StoreLoss {
  /** When the file was found unreadable (ISO). */
  at: string;
  /** The kept copy's file name, when one could be made. */
  copy: string | null;
  reason: string;
  /** The mirror was asked and holds nothing: there's nothing to restore from. */
  noMirror?: boolean;
  /** The bell rang for it. */
  notified?: boolean;
  /** Companies where a person said to carry on. */
  clearedFor?: string[];
}

/** Where a store's content is kept outside its file (Postgres; see store-mirror.ts). */
export interface StoreMirror {
  save(key: string, value: unknown): Promise<void>;
  /** The saved content, or undefined when the mirror holds none. */
  load(key: string): Promise<unknown | undefined>;
  remove(key: string): Promise<void>;
  /** The keys that start with `prefix`. */
  keys(prefix: string): Promise<string[]>;
}

export type StoreRecovery = "fine" | "restored" | "lost" | "waiting";
export type StoreLossListener = (ref: StoreRef, loss: StoreLoss, outcome: StoreRecovery) => Promise<void>;

/** A store and where its file is right now (resolved once per operation). */
interface Located {
  ref: StoreRef;
  file: string;
}

const defined = new Map<string, StoreRef>();
const clearedTestFiles = new Set<string>();
const unmovable = new Set<string>();
/** Losses whose marker couldn't be written (a folder that can't be written to): remembered for this process. */
const unmarked = new Map<string, StoreLoss>();
const toAnnounce: Array<Located & { loss: StoreLoss }> = [];
let announcing: Promise<void> = Promise.resolve();
let mirror: StoreMirror | null = null;
let lossListener: StoreLossListener | null = null;

export function storeRef(envVar: string, name: string): StoreRef {
  const ref = { envVar, name };
  defined.set(name, ref);
  return ref;
}

/** The stores whose modules are loaded (a test checks each is in reset.ts's list). */
export function definedStores(): StoreRef[] {
  return [...defined.values()];
}

/** Connect (or with null, disconnect) the mirror and who hears about a lost store. */
export function connectStoreMirror(next: StoreMirror | null, listener: StoreLossListener | null = null): void {
  mirror = next;
  lossListener = listener;
}

export function storeMirror(): StoreMirror | null {
  return mirror;
}

const lossPath = (file: string) => `${file}.lost`;

/** A test that didn't pick a file never touches the real instance: it gets its own temp file, fresh per process. */
function testPath(ref: StoreRef): string {
  const file = path.join(os.tmpdir(), `${ref.name.replace(/\.json$/, "")}-test-${process.pid}.json`);
  if (!clearedTestFiles.has(file)) {
    clearedTestFiles.add(file);
    fs.rmSync(file, { force: true });
    fs.rmSync(lossPath(file), { force: true });
  }
  return file;
}

export function storePath(ref: StoreRef): string {
  const override = process.env[ref.envVar];
  if (override) return override;
  if (process.env.VITEST) return testPath(ref);
  return path.resolve(resolvePaperclipInstanceRoot(), ref.name);
}

const locate = (ref: StoreRef): Located => ({ ref, file: storePath(ref) });

function compactStamp(now = new Date()): string {
  return now.toISOString().replace(/[-:.]/g, "");
}

function readLoss(file: string): StoreLoss | null {
  let text: string;
  try {
    text = fs.readFileSync(lossPath(file), "utf8");
  } catch {
    return unmarked.get(file) ?? null;
  }
  try {
    const parsed = JSON.parse(text) as StoreLoss;
    if (parsed && typeof parsed.at === "string") return parsed;
  } catch {
    // An unreadable marker still means the store was lost.
  }
  return { at: fs.statSync(lossPath(file)).mtime.toISOString(), copy: null, reason: "its marker couldn't be read" };
}

function writeLoss(file: string, loss: StoreLoss): void {
  try {
    fs.writeFileSync(lossPath(file), JSON.stringify(loss, null, 2));
    unmarked.delete(file);
  } catch (err) {
    unmarked.set(file, loss);
    logFailure("recording that a store was lost", { file })(err);
  }
}

function dropLoss(file: string): void {
  fs.rmSync(lossPath(file), { force: true });
  unmarked.delete(file);
  unmovable.delete(file);
}

function parseObject<T>(text: string): Record<string, T> | null {
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, T>) : null;
  } catch {
    return null;
  }
}

/** Move a file out of the way under a dated name. Returns the new name, or null if it couldn't be moved or copied. */
function keepAside(file: string, label: "corrupt" | "replaced"): string | null {
  const copy = `${file}.${label}-${compactStamp()}`;
  try {
    fs.renameSync(file, copy);
    return path.basename(copy);
  } catch {
    try {
      fs.copyFileSync(file, copy);
      return path.basename(copy);
    } catch {
      return null;
    }
  }
}

/** The file is there but unreadable: keep it aside and mark the store lost. */
function setAside(at: Located, reason: string): void {
  if (unmovable.has(at.file)) return;
  const copy = keepAside(at.file, "corrupt");
  if (fs.existsSync(at.file)) unmovable.add(at.file);
  const loss: StoreLoss = { at: new Date().toISOString(), copy, reason };
  writeLoss(at.file, loss);
  logger.error({ store: at.ref.name, copy, reason }, "[tethr] a store file couldn't be read: kept aside, never read as empty");
  toAnnounce.push({ ...at, loss });
}

/** Read the file. Null when it is there but can't be read as a JSON object (it has then been kept aside). */
function readOrSetAside<T>(at: Located): Record<string, T> | null {
  let text: string;
  try {
    text = fs.readFileSync(at.file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    setAside(at, `it couldn't be opened (${(err as NodeJS.ErrnoException).code ?? "error"})`);
    return null;
  }
  if (!text.trim()) return {};
  const parsed = parseObject<T>(text);
  if (!parsed) setAside(at, "it isn't a JSON object");
  return parsed;
}

/** Start a restore in the background. Not for a file that couldn't even be moved aside: nothing can be written there. */
function recoverSoon(at: Located): void {
  if (unmovable.has(at.file)) return;
  void recover(at, {}).catch(logFailure("restoring a store from its mirror", { store: at.ref.name }));
}

/**
 * A store's whole content, keyed by company. Synchronous and cheap. Missing or
 * empty file: {}. Unreadable: kept aside, {} for now, and the store counts as
 * lost (lostFor) until it's restored from the mirror or a person clears it.
 */
export function readStore<T>(ref: StoreRef): Record<string, T> {
  const at = locate(ref);
  const data = readOrSetAside<T>(at);
  if (data) return data;
  recoverSoon(at);
  return {};
}

/** The store's loss marker, or null when the store is fine. */
export function storeLoss(ref: StoreRef): StoreLoss | null {
  return readLoss(storePath(ref));
}

/**
 * The loss that still stands for this company (nobody there has cleared it), or
 * null. Looks at the file itself when no marker stands, so a store found
 * unreadable right now counts at once.
 */
export function lostFor(ref: StoreRef, companyId: string): StoreLoss | null {
  const at = locate(ref);
  let loss = readLoss(at.file);
  if (!loss && !readOrSetAside(at)) {
    recoverSoon(at);
    loss = readLoss(at.file);
  }
  return loss && !(loss.clearedFor ?? []).includes(companyId) ? loss : null;
}

/** A person says to carry on: the store's safe values end for this company. The kept copy stays. */
export function clearStoreLoss(ref: StoreRef, companyId: string): boolean {
  const file = storePath(ref);
  const loss = readLoss(file);
  if (!loss || (loss.clearedFor ?? []).includes(companyId)) return false;
  writeLoss(file, { ...loss, clearedFor: [...(loss.clearedFor ?? []), companyId] });
  return true;
}

async function saveToMirror(at: Located, data: unknown): Promise<void> {
  if (!mirror) return;
  // While a restore is still owed, the mirror's copy is the good one: leave it.
  const loss = readLoss(at.file);
  if (loss && !loss.noMirror) return;
  await mirror.save(at.ref.name, data).catch(logFailure("mirroring a store (the next write tries again)", { store: at.ref.name }));
}

/** Write a store's whole content: the file (atomic), then the mirror. Call it inside serialize(storePath(ref)); editStore does. */
export async function writeStore(ref: StoreRef, data: object): Promise<void> {
  const at = locate(ref);
  await writeAtomic(at.file, JSON.stringify(data, null, 2));
  await saveToMirror(at, data);
}

/** No file, or a file with nothing in it (a disk that lost its content leaves these). */
function holdsNothing(file: string): boolean {
  try {
    return !fs.readFileSync(file, "utf8").trim();
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT";
  }
}

async function restoreUnlocked(at: Located, opts: { whenMissing?: boolean }): Promise<StoreRecovery> {
  const loss = readLoss(at.file);
  const missing = holdsNothing(at.file);
  if (!loss && !(opts.whenMissing && missing)) return "fine";
  if (loss?.noMirror) return "lost";
  if (!mirror) return loss ? "waiting" : "fine";
  let saved: unknown;
  try {
    saved = await mirror.load(at.ref.name);
  } catch (err) {
    logFailure("reading a store's mirror", { store: at.ref.name })(err);
    return loss ? "waiting" : "fine";
  }
  if (saved === undefined || saved === null || typeof saved !== "object") {
    if (!loss) return "fine";
    writeLoss(at.file, { ...loss, noMirror: true });
    return "lost";
  }
  // Nothing was lost when an empty store's file is simply not there.
  if (!loss && !Object.keys(saved).length) return "fine";
  // Written since the loss: kept beside the store, never deleted.
  if (!missing) keepAside(at.file, "replaced");
  await writeAtomic(at.file, JSON.stringify(saved, null, 2));
  dropLoss(at.file);
  logger.warn({ store: at.ref.name }, "[tethr] a store was restored from its mirror");
  return "restored";
}

async function drainAnnouncements(): Promise<void> {
  // With nobody to tell, the marker keeps "not told yet": boot announces it.
  if (!lossListener) {
    toAnnounce.length = 0;
    return;
  }
  while (toAnnounce.length) {
    const { ref, file, loss } = toAnnounce.shift()!;
    const now = readLoss(file);
    const outcome: StoreRecovery = !now ? "restored" : now.noMirror ? "lost" : "waiting";
    await lossListener(ref, loss, outcome).catch(logFailure("telling people a store was lost", { store: ref.name }));
    const after = readLoss(file);
    if (after) writeLoss(file, { ...after, notified: true });
  }
}

/** Tell people about the losses found so far, one caller at a time. */
function announceLosses(): Promise<void> {
  announcing = announcing.then(drainAnnouncements, drainAnnouncements);
  return announcing;
}

async function recover(at: Located, opts: { whenMissing?: boolean }): Promise<StoreRecovery> {
  readOrSetAside(at);
  const marked = readLoss(at.file);
  if (marked && !marked.notified && !toAnnounce.some((a) => a.file === at.file)) toAnnounce.push({ ...at, loss: marked });
  const outcome = await serialize(at.file, () => restoreUnlocked(at, opts));
  await announceLosses();
  return outcome;
}

/**
 * Bring a lost store back from the mirror (and, with whenMissing, a store whose
 * file is simply gone or empty: boot does that, for a fresh disk). Runs in the
 * store's own serialized section, so it never crosses a write.
 */
export function recoverStore(ref: StoreRef, opts: { whenMissing?: boolean } = {}): Promise<StoreRecovery> {
  return recover(locate(ref), opts);
}

/**
 * One serialized read-modify-write of a store. `fn` gets the fresh content,
 * changes it in place and says whether to save. A store that is lost and has a
 * mirror is restored first, so a change never lands on an empty stand-in.
 */
export function editStore<T, R>(
  ref: StoreRef,
  fn: (data: Record<string, T>) => { value: R; changed: boolean } | Promise<{ value: R; changed: boolean }>,
): Promise<R> {
  const at = locate(ref);
  return serialize(at.file, async () => {
    let data = readOrSetAside<T>(at) ?? {};
    if ((await restoreUnlocked(at, {})) === "restored") data = readOrSetAside<T>(at) ?? {};
    const { value, changed } = await fn(data);
    if (changed) {
      await writeAtomic(at.file, JSON.stringify(data, null, 2));
      await saveToMirror(at, data);
    }
    return value;
  }).finally(() => void announceLosses());
}

/** Send a store's current file to the mirror (boot: an install's files from before the mirror). */
export async function mirrorStoreNow(ref: StoreRef): Promise<void> {
  const at = locate(ref);
  await serialize(at.file, async () => {
    if (!fs.existsSync(at.file)) return;
    const data = readOrSetAside(at);
    if (data) await saveToMirror(at, data);
  });
}
