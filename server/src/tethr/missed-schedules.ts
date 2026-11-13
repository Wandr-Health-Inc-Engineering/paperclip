import { and, eq, isNotNull, lte } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { agents, routineTriggers, routines } from "@paperclipai/db";
import { TETHR_ADAPTER_TYPE } from "@paperclipai/shared";
import { logger } from "../middleware/logger.js";
import { logActivity } from "../services/activity-log.js";
import { parseCron, type ParsedCron } from "../services/cron.js";
import { logFailure } from "./best-effort.js";
import { isAgentsPaused } from "./throttle.js";
import { DAY, HOUR, MINUTE } from "./time.js";

// Schedules missed while the server was off (phase 34). Core's scheduler fires a
// trigger whose time has passed once, at its first tick after boot, however old
// the miss is: a Monday plan would run on Thursday night. This runs at boot
// BEFORE that first tick and sorts tethr's own schedules (the rhythm's Monday
// plan, Friday scorecard and daily brief, and each agent's schedule):
// - missed within the last six hours: left due, so core runs it once;
// - missed longer ago, or its agent is paused, or the agents are paused: moved
//   on to its next time without running.
// A paused routine or a switched-off trigger is never touched (core never fires
// those). One run per trigger: core claims the trigger before it dispatches.

export const CATCH_UP_WINDOW_MS = 6 * HOUR;
/** How far ahead the next time is looked for. */
const NEXT_TICK_HORIZON_MS = 400 * DAY;
const WEEKDAY_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

const formatters = new Map<string, Intl.DateTimeFormat>();

function zonedParts(date: Date, timeZone: string) {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", { timeZone, hour12: false, month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", weekday: "short" });
    formatters.set(timeZone, formatter);
  }
  const map = Object.fromEntries(formatter.formatToParts(date).map((p) => [p.type, p.value]));
  // Some engines write midnight as hour 24.
  return { month: Number(map.month), day: Number(map.day), hour: Number(map.hour) % 24, minute: Number(map.minute), weekday: WEEKDAY_INDEX[map.weekday ?? ""] ?? -1 };
}

type Zoned = ReturnType<typeof zonedParts>;

/** The same rule core's scheduler uses: every field has to match. */
const hourMatches = (cron: ParsedCron, at: Zoned) =>
  cron.hours.includes(at.hour) && cron.daysOfMonth.includes(at.day) && cron.months.includes(at.month) && cron.daysOfWeek.includes(at.weekday);

function floorToMinute(date: Date): Date {
  const copy = new Date(date.getTime());
  copy.setUTCSeconds(0, 0);
  return copy;
}

/** The latest time at or before `now`, no older than the window, that the schedule names. Null when it names none. */
export function lastTickWithin(cronExpression: string, timeZone: string, now: Date, windowMs = CATCH_UP_WINDOW_MS): Date | null {
  const cron = parseCron(cronExpression);
  const oldest = now.getTime() - windowMs;
  for (let cursor = floorToMinute(now); cursor.getTime() >= oldest; cursor = new Date(cursor.getTime() - MINUTE)) {
    const at = zonedParts(cursor, timeZone);
    if (hourMatches(cron, at) && cron.minutes.includes(at.minute)) return cursor;
  }
  return null;
}

/** The first time after `after` that the schedule names. Null when there's none within the horizon. */
export function nextTickAfter(cronExpression: string, timeZone: string, after: Date): Date | null {
  const cron = parseCron(cronExpression);
  const limit = after.getTime() + NEXT_TICK_HORIZON_MS;
  let cursor = new Date(floorToMinute(after).getTime() + MINUTE);
  while (cursor.getTime() <= limit) {
    const at = zonedParts(cursor, timeZone);
    if (!hourMatches(cron, at)) {
      // Nothing in this local hour: on to the start of the next one.
      cursor = new Date(cursor.getTime() + (60 - at.minute) * MINUTE);
    } else if (cron.minutes.includes(at.minute)) {
      return cursor;
    } else {
      cursor = new Date(cursor.getTime() + MINUTE);
    }
  }
  return null;
}

export type SkipReason = "missed more than six hours ago" | "its agent is paused" | "the agents are paused";

export interface MissedSchedule {
  routineId: string;
  title: string;
  companyId: string;
  /** The time it should have fired. */
  missedAt: string;
}

export interface MissedSchedules {
  /** Missed within the window: left due, core's scheduler runs each once. */
  due: MissedSchedule[];
  /** Moved on to the next time without running. */
  skipped: Array<MissedSchedule & { reason: SkipReason; nextRunAt: string | null }>;
}

/**
 * Sort the schedules of tethr's agents that are overdue right now. Call it at
 * boot, before core's scheduler ticks (boot.ts prepareTethr does); a test calls
 * it directly.
 */
export async function sortMissedSchedules(db: Db, now: Date = new Date()): Promise<MissedSchedules> {
  const overdue = await db
    .select({ trigger: routineTriggers, routine: routines, agentStatus: agents.status })
    .from(routineTriggers)
    .innerJoin(routines, eq(routineTriggers.routineId, routines.id))
    .innerJoin(agents, eq(routines.assigneeAgentId, agents.id))
    .where(
      and(
        eq(routineTriggers.kind, "schedule"),
        eq(routineTriggers.enabled, true),
        eq(routines.status, "active"),
        eq(agents.adapterType, TETHR_ADAPTER_TYPE),
        isNotNull(routineTriggers.nextRunAt),
        lte(routineTriggers.nextRunAt, now),
      ),
    );
  const result: MissedSchedules = { due: [], skipped: [] };
  for (const { trigger, routine, agentStatus } of overdue) {
    if (!trigger.nextRunAt || !trigger.cronExpression || !trigger.timezone) continue;
    const missed: MissedSchedule = { routineId: routine.id, title: routine.title, companyId: routine.companyId, missedAt: trigger.nextRunAt.toISOString() };
    const latest = lastTickWithin(trigger.cronExpression, trigger.timezone, now);
    const reason: SkipReason | null =
      agentStatus === "paused" || agentStatus === "terminated"
        ? "its agent is paused"
        : isAgentsPaused(routine.companyId)
          ? "the agents are paused"
          : latest && latest.getTime() >= trigger.nextRunAt.getTime()
            ? null
            : "missed more than six hours ago";
    if (!reason) {
      result.due.push(missed);
      continue;
    }
    const nextRunAt = nextTickAfter(trigger.cronExpression, trigger.timezone, now);
    // Only if nobody else moved it meanwhile (core claims a trigger the same way).
    const [moved] = await db
      .update(routineTriggers)
      .set({ nextRunAt, updatedAt: new Date() })
      .where(and(eq(routineTriggers.id, trigger.id), eq(routineTriggers.nextRunAt, trigger.nextRunAt)))
      .returning({ id: routineTriggers.id });
    if (!moved) continue;
    result.skipped.push({ ...missed, reason, nextRunAt: nextRunAt?.toISOString() ?? null });
    await logActivity(db, {
      companyId: routine.companyId,
      actorType: "system",
      actorId: "tethr",
      action: "tethr_schedule_skipped",
      entityType: "routine",
      entityId: routine.id,
      details: { title: routine.title, missedAt: missed.missedAt, reason, nextRunAt: nextRunAt?.toISOString() ?? null },
    }).catch(logFailure("logging a skipped schedule", { routineId: routine.id }));
  }
  if (result.due.length || result.skipped.length) {
    logger.info(
      { due: result.due.map((d) => d.title), skipped: result.skipped.map((s) => `${s.title} (${s.reason})`) },
      "[tethr] schedules missed while the server was off",
    );
  }
  return result;
}
