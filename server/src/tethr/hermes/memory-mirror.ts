import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { serialize, writeAtomic } from "../atomic.js";
import { logFailure } from "../best-effort.js";
import { storeMirror } from "../store-file.js";
import { TARGET_FILE } from "./entries.js";

// The built-in memory files and learned skills in the stores' mirror (phase 34).
// They are small text files in the assistant home (memory/<company>/MEMORY.md,
// USER.md and skills/<name>/SKILL.md), outside Postgres like the JSON stores.
// Each is one mirror row, key "file:memory/<company>/<path>", value { text }.
// A company's rows are made to match its folder after every change tethr makes
// there; at boot a file whose row exists but which is gone from the disk is
// written back. Dated side copies (".before-…", ".moved-…") are history, not
// mirrored; the backup archive carries them.

const PREFIX = "file:memory/";
const MEMORY_NAMES = new Set<string>(Object.values(TARGET_FILE));

const keyOf = (companyId: string, relative: string) => `${PREFIX}${companyId}/${relative.split(path.sep).join("/")}`;

/** The mirrored files of one company's folder, as paths relative to it. */
function filesOf(companyDir: string): string[] {
  const names = (dir: string) => {
    try {
      return fs.readdirSync(dir);
    } catch {
      return [];
    }
  };
  const memory = names(companyDir).filter((n) => MEMORY_NAMES.has(n));
  const skills = names(path.join(companyDir, "skills"))
    .filter((n) => !n.startsWith("."))
    .map((n) => path.join("skills", n, "SKILL.md"))
    .filter((rel) => fs.existsSync(path.join(companyDir, rel)));
  return [...memory, ...skills];
}

/**
 * Make one company's rows match its memory folder (after tethr changed it): its
 * files saved, rows of files that are gone removed. Never throws; a failure is
 * retried by the next change and by the hourly backup.
 */
export async function mirrorMemoryFiles(root: string, companyId: string): Promise<void> {
  const mirror = storeMirror();
  if (!mirror) return;
  await serialize(`memory-mirror:${companyId}`, async () => {
    const dir = path.join(root, companyId);
    const keep = new Set<string>();
    for (const rel of filesOf(dir)) {
      const key = keyOf(companyId, rel);
      keep.add(key);
      await mirror.save(key, { text: await fsp.readFile(path.join(dir, rel), "utf8") });
    }
    for (const key of await mirror.keys(`${PREFIX}${companyId}/`)) {
      if (!keep.has(key)) await mirror.remove(key);
    }
  }).catch(logFailure("mirroring the built-in memory files", { companyId }));
}

/**
 * Every company folder under the memory root goes to the mirror (boot, and the
 * hourly backup). `stillHere` leaves out the folder of a company that was deleted.
 */
export async function mirrorAllMemoryFiles(root: string, stillHere: (companyId: string) => boolean = () => true): Promise<void> {
  let companies: string[];
  try {
    companies = fs.readdirSync(root).filter((n) => !n.startsWith(".") && fs.statSync(path.join(root, n)).isDirectory());
  } catch {
    return;
  }
  for (const companyId of companies.filter(stillHere)) await mirrorMemoryFiles(root, companyId);
}

/** A wiped company's memory files leave the mirror too (reset.ts removes its folder). */
export async function forgetMemoryFiles(companyId: string): Promise<void> {
  const mirror = storeMirror();
  if (!mirror) return;
  await serialize(`memory-mirror:${companyId}`, async () => {
    for (const key of await mirror.keys(`${PREFIX}${companyId}/`)) await mirror.remove(key);
  });
}

/**
 * Boot: write back each mirrored memory file that is missing from the disk.
 * `stillHere` leaves out a company that was deleted since (its rows stay, its
 * files don't come back). Returns how many files were written.
 */
export async function restoreMemoryFiles(root: string, stillHere: (companyId: string) => boolean = () => true): Promise<number> {
  const mirror = storeMirror();
  if (!mirror) return 0;
  let restored = 0;
  for (const key of await mirror.keys(PREFIX)) {
    const relative = key.slice(PREFIX.length);
    const file = path.resolve(root, relative);
    if (!stillHere(relative.split("/")[0] ?? "")) continue;
    // A key is only ever written by keyOf; still, never write outside the memory root.
    if (!file.startsWith(path.resolve(root) + path.sep) || fs.existsSync(file)) continue;
    const saved = (await mirror.load(key)) as { text?: unknown } | undefined;
    if (typeof saved?.text !== "string") continue;
    await writeAtomic(file, saved.text);
    restored += 1;
  }
  return restored;
}
