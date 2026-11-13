import type { Db } from "@paperclipai/db";
import { logFailure } from "../best-effort.js";
import { chatTurnCounts, deepHealthCheck, type DeepHealth } from "../observability.js";
import { MINUTE } from "../time.js";
import { CHAT_FAILURES_TO_ALERT, CHAT_FAILURES_WINDOW_MINUTES, chatFailuresAlert, checksBadAlert, raiseAlert, type AlertKind } from "./alerts.js";

// Once a minute tethr reads its own health (phase 34) and tells people when
// chat turns keep failing or a check stays bad. Each alert is throttled to once
// an hour per kind (alerts.ts).

/** A check must be bad this many minutes in a row before it alerts: a reconnect or a restart isn't news. */
export const BAD_TICKS_BEFORE_ALERT = 3;
/** The chat check has its own alert (failures in ten minutes), so "a check is failing" doesn't say it twice. */
const OWN_ALERT: ReadonlySet<string> = new Set(["chat"]);

/** How many ticks in a row each check has been bad, and which ones people have been told about. */
const badStreak = new Map<string, number>();
const announced = new Set<string>();

/** Test-only: forget what was seen and said. */
export function __resetHealthWatch(): void {
  badStreak.clear();
  announced.clear();
}

/**
 * One tick's alerts, from a health reading and the turns that failed in the
 * last ten minutes. A check that stays bad alerts once; when the throttle holds
 * it back it waits for the next tick, so nothing is dropped. A check that
 * recovers can alert again. Returns the kinds that were sent.
 */
export async function alertOnHealth(db: Db, health: DeepHealth, recentFailures: number, now = Date.now()): Promise<AlertKind[]> {
  const sent: AlertKind[] = [];
  if (recentFailures >= CHAT_FAILURES_TO_ALERT && (await raiseAlert(db, chatFailuresAlert(recentFailures), now))) sent.push("chat_failures");

  const bad = health.checks.filter((c) => c.status === "bad" && !OWN_ALERT.has(c.key));
  const badKeys = new Set(bad.map((c) => c.key));
  for (const key of [...badStreak.keys()]) {
    if (badKeys.has(key)) continue;
    badStreak.delete(key);
    announced.delete(key);
  }
  for (const key of badKeys) badStreak.set(key, (badStreak.get(key) ?? 0) + 1);

  const lasting = bad.filter((c) => (badStreak.get(c.key) ?? 0) >= BAD_TICKS_BEFORE_ALERT);
  if (lasting.some((c) => !announced.has(c.key)) && (await raiseAlert(db, checksBadAlert(lasting), now))) {
    for (const c of lasting) announced.add(c.key);
    sent.push("check_bad");
  }
  return sent;
}

/** Read health now and raise what it calls for. */
export async function checkHealthAndAlert(db: Db, now: Date = new Date()): Promise<AlertKind[]> {
  const health = await deepHealthCheck(db, { fresh: true, now });
  const failed = health.db ? (await chatTurnCounts(db, CHAT_FAILURES_WINDOW_MINUTES, now)).failed : 0;
  return alertOnHealth(db, health, failed, now.getTime());
}

/** Once a minute, never under tests. */
export function startHealthWatch(db: Db): void {
  if (process.env.VITEST) return;
  setInterval(() => void checkHealthAndAlert(db).catch(logFailure("the health watch")), MINUTE).unref();
}
