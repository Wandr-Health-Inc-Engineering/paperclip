import type { TethrBackupStatus, TethrLostStore } from "../api/tethr";

// Wording for the Backups card on the Integrations page (phase 34).

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "just now", "12 minutes ago", "3 hours ago", "2 days ago". */
export function agoWords(iso: string, now: Date = new Date()): string {
  const diff = Math.max(0, now.getTime() - new Date(iso).getTime());
  const say = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;
  if (diff < MINUTE) return "just now";
  if (diff < HOUR) return say(Math.floor(diff / MINUTE), "minute");
  if (diff < DAY) return say(Math.floor(diff / HOUR), "hour");
  return say(Math.floor(diff / DAY), "day");
}

/** The status dot: lost stores first, then a backup that hasn't left the computer. */
export function backupTone(status: TethrBackupStatus, lost: TethrLostStore[]): "ok" | "warn" | "bad" {
  if (lost.length) return "bad";
  return status.warning || !status.last ? "warn" : "ok";
}

/** When and where the last backup was written. */
export function lastBackupLine(status: TethrBackupStatus, now: Date = new Date()): string {
  if (!status.last) return "No backup yet. One is made every hour.";
  return `Last backup ${agoWords(status.last.at, now)}, in ${status.dir}`;
}

/** When and where the last copy off this computer landed, or null when there's none. */
export function lastCopyLine(status: TethrBackupStatus, now: Date = new Date()): string | null {
  if (!status.copyDir || !status.lastCopy) return null;
  return `Copied off this computer ${agoWords(status.lastCopy.at, now)}, to ${status.copyDir}`;
}

/** What a store that couldn't be read means, in one or two sentences. */
export function lostStoreLine(store: TethrLostStore, now: Date = new Date()): string {
  const kept = store.copy ? ` The unreadable file is kept as ${store.copy}.` : "";
  return `${store.name} couldn't be read ${agoWords(store.at, now)} and nothing could restore it, so it started empty. ${store.meaning ?? "Check that nothing you need is missing."}${kept}`;
}
