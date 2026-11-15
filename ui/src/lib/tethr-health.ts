import { api, ApiError } from "../api/client";
import { agoWords } from "./tethr-backup";

// The Health card on the Integrations page (phase 34): the same checks an
// outside pinger reads at /api/tethr/health/deep. Each is a name, ok / warn /
// bad and one plain sentence the server wrote.

export type TethrHealthStatus = "ok" | "warn" | "bad";

export interface TethrHealthCheck {
  key: string;
  name: string;
  status: TethrHealthStatus;
  detail: string;
}

export interface TethrHealth {
  /** False when any check is bad (the address then answers 503). */
  ok: boolean;
  status: TethrHealthStatus;
  checkedAt: string;
  checks: TethrHealthCheck[];
}

export const healthQueryKey = ["tethr", "health"] as const;

function isHealth(body: unknown): body is TethrHealth {
  return !!body && typeof body === "object" && Array.isArray((body as TethrHealth).checks);
}

/**
 * Read deep health. The address answers 503 when a check is bad, with the same
 * body: that is an answer to show, not a failure to report.
 */
export async function fetchHealth(): Promise<TethrHealth> {
  try {
    return await api.get<TethrHealth>("/tethr/health/deep");
  } catch (err) {
    if (err instanceof ApiError && err.status === 503 && isHealth(err.body)) return err.body;
    throw err;
  }
}

const WORST_FIRST: Record<TethrHealthStatus, number> = { bad: 0, warn: 1, ok: 2 };

/** The checks that need a look, the failing ones first; the server's order within each. */
export function checksToShow(health: TethrHealth, showAll: boolean): TethrHealthCheck[] {
  if (showAll) return health.checks;
  return health.checks.filter((c) => c.status !== "ok").sort((a, b) => WORST_FIRST[a.status] - WORST_FIRST[b.status]);
}

/** One line under the title: "All 9 checks are fine." or "1 is failing and 2 need a look, of 9 checks." */
export function healthSummary(health: TethrHealth): string {
  const total = health.checks.length;
  const bad = health.checks.filter((c) => c.status === "bad").length;
  const warn = health.checks.filter((c) => c.status === "warn").length;
  if (!bad && !warn) return total === 1 ? "The one check is fine." : `All ${total} checks are fine.`;
  const parts = [bad ? `${bad} ${bad === 1 ? "is" : "are"} failing` : null, warn ? `${warn} ${warn === 1 ? "needs" : "need"} a look` : null].filter(Boolean);
  return `${parts.join(" and ")}, of ${total} checks.`;
}

/** "checked 2 minutes ago". */
export function checkedLine(health: TethrHealth, now: Date = new Date()): string {
  return `checked ${agoWords(health.checkedAt, now)}`;
}

/** The Health card's Slack switch: what it does, on or off. Alerts ring the bell for the admins either way. */
export function slackAlertsLine(on: boolean): string {
  return on
    ? "On: alerts also post in tethr's Slack channel, at most once an hour each."
    : "Off: alerts ring the bell for the admins only. Nothing is posted to Slack.";
}
