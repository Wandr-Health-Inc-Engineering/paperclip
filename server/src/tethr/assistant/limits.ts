import { tethrModelLabel, tethrModelTier } from "@paperclipai/shared";
import { DAY, HOUR } from "../time.js";
import { brainKey, loginsStore, type Brain, type Hold, type LimitKind } from "./logins.js";

// "Out of usage", recognised (phase 32). What the Claude CLI itself said about
// how a turn ended is read for a usage limit: which one ran out and when it
// resets. A sign-in that expired and a missing CLI are separate results with
// their own plain message. A brain that ran out is put on hold in the logins
// store until its reset; holds lift by themselves.
//
// Only usage limits count. A busy or overloaded service ("rate limit",
// "overloaded", 529) is a passing error, not a limit.
//
// A limit is something the CLI says, never something the model writes: callers
// pass the CLI's own words only (events.ts cliWords), never a turn's answer.

export interface Limit {
  kind: LimitKind;
  /** The one model that ran out (kind "model"), as its family: "opus". */
  model?: string;
  /** When it resets (ISO), when the message or the stream said. */
  resetsAt?: string | null;
}

/** What the adapter reported about a finished turn (the parts read here). */
export interface TurnOutcome {
  errorCode?: string | null;
  errorMessage?: string | null;
  retryNotBefore?: string | null;
}

export interface LimitOptions {
  /** The zone a reset time with no zone of its own is read in (callers pass `cliTimeZone(...)`). */
  timeZone: string;
  now?: Date;
}

// ---- time ------------------------------------------------------------------------

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"] as const;

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
}

function validZone(zone: string | null | undefined): string | null {
  const name = zone?.trim();
  if (!name) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name }).format(0);
    return name;
  } catch {
    return null;
  }
}

/**
 * The zone the Claude CLI's clock is in. The CLI says when a limit resets in the
 * time of the computer it runs on ("resets 3:45pm"), and tethr runs it on this
 * one, so a reset time with no zone of its own is read in this computer's zone,
 * not in the zone the company picked in setup (they differ on a hosted server,
 * or before setup is done). TETHR_CLI_TIME_ZONE overrides it.
 */
export function cliTimeZone(fallback: string): string {
  return validZone(process.env.TETHR_CLI_TIME_ZONE) ?? validZone(Intl.DateTimeFormat().resolvedOptions().timeZone) ?? fallback;
}

function wallClock(at: Date, timeZone: string): WallClock {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short" })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    weekday: WEEKDAYS.indexOf((parts.weekday ?? "").toLowerCase().slice(0, 3) as (typeof WEEKDAYS)[number]),
  };
}

/** The instant a wall-clock time falls on in a time zone (a day past the month's end rolls over). */
export function zonedTime(timeZone: string, year: number, month: number, day: number, hour = 0, minute = 0): Date {
  const wanted = Date.UTC(year, month - 1, day, hour, minute);
  let guess = wanted;
  for (let i = 0; i < 3; i++) {
    const seen = wallClock(new Date(guess), timeZone);
    const off = Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute) - wanted;
    if (off === 0) break;
    guess -= off;
  }
  return new Date(guess);
}

/** The first instant of next month in a time zone (when a monthly limit starts over). */
export function nextMonthStart(now: Date, timeZone: string): Date {
  const clock = wallClock(now, timeZone);
  return zonedTime(timeZone, clock.year, clock.month + 1, 1);
}

/** The first instant of this month in a time zone. */
export function monthStart(now: Date, timeZone: string): Date {
  const clock = wallClock(now, timeZone);
  return zonedTime(timeZone, clock.year, clock.month, 1);
}

/** "2026-11", the month a time falls in, in a time zone. */
export function monthKey(now: Date, timeZone: string): string {
  const clock = wallClock(now, timeZone);
  return `${clock.year}-${String(clock.month).padStart(2, "0")}`;
}

const CLOCK_12H = /(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s*m\b\.?/i;
const CLOCK_24H = /\b([01]?\d|2[0-3]):([0-5]\d)\b/;
// Whole names or their usual short forms only: "month" is not Monday.
const MONTH_DAY = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/i;
const WEEKDAY = /\b(sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?)\b/i;
const RELATIVE = /\bin\s+(\d+)\s*(minutes?|mins?|m|hours?|hrs?|h|days?|d)\b/i;
const ZONE_HINT = /\(([A-Za-z_]+(?:\/[A-Za-z_+-]+)*)\)/;
const ISO_DAY = /\b(\d{4})-(\d{2})-(\d{2})(?:\s+(?:at\s+)?(\d{1,2}):(\d{2}))?(\s*(?:UTC|GMT))?/i;
const EPOCH_SECONDS = /\|\s*(\d{10})\b/;

function timeOfDay(text: string): { hour: number; minute: number } | null {
  const twelve = CLOCK_12H.exec(text);
  if (twelve) {
    const hour = Number(twelve[1]);
    if (hour < 1 || hour > 12) return null;
    return { hour: (hour % 12) + (twelve[3]!.toLowerCase() === "p" ? 12 : 0), minute: Number(twelve[2] ?? 0) };
  }
  const full = CLOCK_24H.exec(text);
  return full ? { hour: Number(full[1]), minute: Number(full[2]) } : null;
}

/**
 * When "resets 3:45pm", "resets Mon 12:00am", "resets Nov 14 at 9am (UTC)" or
 * "resets in 2 hours" next comes true after `now`. Null when the words name no time.
 */
export function parseResetTime(words: string, opts: LimitOptions): Date | null {
  const now = opts.now ?? new Date();
  const relative = RELATIVE.exec(words);
  if (relative) {
    const unit = relative[2]!.toLowerCase()[0];
    return new Date(now.getTime() + Number(relative[1]) * (unit === "d" ? 24 * HOUR : unit === "h" ? HOUR : HOUR / 60));
  }
  const iso = ISO_DAY.exec(words);
  if (iso) {
    const [year, month, day, hour, minute] = [1, 2, 3, 4, 5].map((i) => Number(iso[i] ?? 0));
    return iso[6] ? new Date(Date.UTC(year!, month! - 1, day, hour, minute)) : zonedTime(validZone(ZONE_HINT.exec(words)?.[1]) ?? opts.timeZone, year!, month!, day!, hour, minute);
  }
  const timeZone = validZone(ZONE_HINT.exec(words)?.[1]) ?? opts.timeZone;
  const monthDay = MONTH_DAY.exec(words);
  // The day of a date is not the hour: read the time from what's left.
  const rest = monthDay ? words.replace(monthDay[0], " ") : words;
  const time = timeOfDay(rest);
  const weekday = WEEKDAY.exec(rest);
  if (!time && !monthDay && !weekday) return null;
  const { hour, minute } = time ?? { hour: 0, minute: 0 };
  const today = wallClock(now, timeZone);
  if (monthDay) {
    const month = MONTHS.indexOf(monthDay[1]!.toLowerCase().slice(0, 3) as (typeof MONTHS)[number]) + 1;
    const thisYear = zonedTime(timeZone, today.year, month, Number(monthDay[2]), hour, minute);
    return thisYear > now ? thisYear : zonedTime(timeZone, today.year + 1, month, Number(monthDay[2]), hour, minute);
  }
  const wantedDay = weekday ? WEEKDAYS.indexOf(weekday[1]!.toLowerCase().slice(0, 3) as (typeof WEEKDAYS)[number]) : null;
  for (let ahead = 0; ahead <= 7; ahead++) {
    const at = zonedTime(timeZone, today.year, today.month, today.day + ahead, hour, minute);
    if (at <= now) continue;
    if (wantedDay === null || wallClock(at, timeZone).weekday === wantedDay) return at;
  }
  return null;
}

/** A time for a sentence: "3:45 pm" today, "Mon 12:00 am" this week, "Dec 1" further out. */
export function untilWords(until: string | Date, timeZone: string, now: Date = new Date()): string {
  const at = typeof until === "string" ? new Date(until) : until;
  const time = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(at).replace(/\s*([AP])M$/i, (_m, half: string) => ` ${half.toLowerCase()}m`);
  const [then, today] = [wallClock(at, timeZone), wallClock(now, timeZone)];
  if (then.year === today.year && then.month === today.month && then.day === today.day) return time;
  if (at.getTime() - now.getTime() < 6 * 24 * HOUR) return `${new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" }).format(at)} ${time}`;
  return new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric" }).format(at);
}

// ---- reading a finished turn -------------------------------------------------------

const MODEL_FAMILY = /\b(opus|sonnet|haiku|fable)\b/i;
/** Today's wording: "You've hit your session limit · resets 3:45pm" (and "weekly", "Opus", "weekly Opus"). */
const CURRENT_WORDING = /you(?:['’]|\s+ha)?ve\s+(?:hit|reached)\s+your\s+([^\n.|·∙•]{0,40}?)\s*limit\b/i;
/** Earlier wordings, most specific first. */
const OLDER_WORDINGS: Array<[RegExp, LimitKind]> = [
  [/5[-\s]?hour\s+limit\s+reached/i, "session"],
  [/weekly\s+limit\s+reached/i, "weekly"],
  [/usage\s+(?:limit|cap)\s+reached/i, "session"],
  [/out\s+of\s+extra\s+usage/i, "session"],
];
/** An API key with no room left: its credit, or the spend limit set for it in the Console. */
const KEY_WORDINGS = /credit\s+balance\s+is\s+too\s+low|reached\s+your\s+specified\s+(?:workspace\s+)?api\s+usage\s+limits?|exceeded\s+your\s+(?:workspace\s+)?(?:monthly\s+)?spend\s+limit/i;
/** How the stream names each limit window. */
const STREAM_WINDOWS: Record<string, { kind: LimitKind; model?: string }> = {
  five_hour: { kind: "session" },
  seven_day: { kind: "weekly" },
  seven_day_opus: { kind: "model", model: "opus" },
  seven_day_sonnet: { kind: "model", model: "sonnet" },
  overage: { kind: "session" },
};

interface Found {
  kind: LimitKind;
  model?: string;
  /** The line the limit was named on, and the one after it: where its reset time is. */
  near: string;
}

function findInText(text: string): Found | null {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const near = `${line}\n${lines[i + 1] ?? ""}`;
    const current = CURRENT_WORDING.exec(line);
    if (current) {
      // "your weekly Opus limit", or "your usage limit for Opus".
      const which = current[1]!.toLowerCase();
      const after = line.slice(current.index + current[0].length, current.index + current[0].length + 24);
      const model = (MODEL_FAMILY.exec(which) ?? /^\s+(?:for|on)\s+(opus|sonnet|haiku|fable)\b/i.exec(after))?.[1]?.toLowerCase();
      if (model) return { kind: "model", model, near };
      return { kind: /week/.test(which) ? "weekly" : "session", near };
    }
    for (const [wording, kind] of OLDER_WORDINGS) {
      const match = wording.exec(line);
      if (!match) continue;
      // "Opus weekly limit reached": one model's week, not the whole plan's.
      const model = kind === "weekly" ? MODEL_FAMILY.exec(line.slice(0, match.index))?.[1]?.toLowerCase() : undefined;
      return model ? { kind: "model", model, near } : { kind, near };
    }
    if (KEY_WORDINGS.test(line)) return { kind: "key_budget", near };
  }
  return null;
}

/** A refused limit event from the stream: which window, and when it resets. */
function findInEvents(events: unknown[]): { kind: LimitKind; model?: string; resetsAt: string | null } | null {
  for (const event of [...events].reverse()) {
    const info = (event as { rate_limit_info?: Record<string, unknown> } | null)?.rate_limit_info;
    if (!info || info.status !== "rejected") continue;
    const window = STREAM_WINDOWS[String(info.rateLimitType ?? "")];
    if (!window) continue;
    const seconds = Number(info.resetsAt);
    return { ...window, resetsAt: Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString() : null };
  }
  return null;
}

function resetIn(near: string, opts: LimitOptions): Date | null {
  const epoch = EPOCH_SECONDS.exec(near);
  if (epoch) return new Date(Number(epoch[1]) * 1000);
  const from = near.search(/\b(?:resets?|regain\s+access)\b/i);
  return from < 0 ? null : parseResetTime(near.slice(from), opts);
}

/** No limit resets further out than a month: a time past this was misread (a date that already passed rolls to next year). */
const MAX_RESET_AHEAD_MS = 35 * DAY;

/**
 * The usage limit a finished turn ran into, or null. `result` is what the
 * adapter reported, `text` what the CLI itself said about how the turn ended
 * (never the model's answer), `events` the stream's limit events. Knows today's
 * wording, the earlier ones, the per-model variants and an API key that is out
 * of room. A reset time in the past, or further out than any limit runs, is
 * not taken: the limit then names no time.
 */
export function limitFrom(result: TurnOutcome | null | undefined, text: string, events: unknown[] = [], opts: LimitOptions): Limit | null {
  const inText = findInText([text, result?.errorMessage ?? ""].join("\n"));
  const inEvents = findInEvents(events);
  const found = inText ?? inEvents;
  if (!found) return null;
  const now = opts.now ?? new Date();
  const fromText = inText ? resetIn(inText.near, opts) : null;
  const fromAdapter = result?.retryNotBefore ? new Date(result.retryNotBefore) : null;
  const believable = (at: Date | null) => !!at && !Number.isNaN(at.getTime()) && at > now && at.getTime() - now.getTime() <= MAX_RESET_AHEAD_MS;
  const resets = [fromText, inEvents?.resetsAt ? new Date(inEvents.resetsAt) : null, fromAdapter].find(believable) ?? null;
  return { kind: found.kind, ...(found.model ? { model: found.model } : {}), resetsAt: resets ? resets.toISOString() : null };
}

/** A short answer that is nothing but a limit message (the CLI can end such a turn without an error). */
export function isOnlyALimitMessage(text: string): boolean {
  const said = text.trim();
  return said.length > 0 && said.length <= 240 && findInText(said) !== null;
}

/** Why a turn couldn't run at all, other than a limit. */
export type Trouble = "auth" | "missing";

const AUTH_WORDINGS = /invalid\s+api\s+key|authentication[_\s]error|oauth\s+token\s+has\s+expired|please\s+run\s+\/login/i;
const MISSING_WORDINGS = /command not found in path|\bENOENT\b|spawn\s+\S+\s+ENOENT/i;

/** A sign-in that expired ("auth") or a CLI that isn't installed ("missing"), from a failed turn. */
export function troubleFrom(result: TurnOutcome | null | undefined, crash: string | null, text: string): Trouble | null {
  if (crash && MISSING_WORDINGS.test(crash)) return "missing";
  if (result?.errorCode === "claude_auth_required") return "auth";
  return AUTH_WORDINGS.test([result?.errorMessage ?? "", text.slice(0, 400)].join("\n")) ? "auth" : null;
}

// ---- words -------------------------------------------------------------------------

/** What ran out, for a sentence: "its session limit", "its weekly limit for Opus", "its spending limit". */
export function limitWords(limit: Pick<Limit, "kind" | "model">): string {
  if (limit.kind === "model") return `its weekly limit for ${tethrModelLabel(limit.model ?? "that model")}`;
  if (limit.kind === "key_budget") return "its spending limit";
  return limit.kind === "weekly" ? "its weekly limit" : "its session limit";
}

/** "Team is out of usage until 3:45 pm (its session limit)." */
export function limitMessage(label: string, hold: Pick<Hold, "kind" | "model" | "until">, timeZone: string, now: Date = new Date()): string {
  return `${label} is out of usage until ${untilWords(hold.until, timeZone, now)} (${limitWords(hold)}).`;
}

/** What a Slack thread hears when its turn hit a limit. */
export function slackLimitText(until: string, timeZone: string, now: Date = new Date()): string {
  return `Claude is out of usage until ${untilWords(until, timeZone, now)}.`;
}

// ---- holds -------------------------------------------------------------------------

/** How long a brain rests when its limit named no reset time. A turn after that finds out whether it has room. */
const REST_WITHOUT_A_TIME: Record<LimitKind, number> = { session: HOUR, weekly: 6 * HOUR, model: 6 * HOUR, key_budget: HOUR };

/** The longest a brain is held, whatever its reset time says: a week's limit and a day. Then one turn finds out whether it has room. */
export const MAX_HOLD_MS = 8 * DAY;

/** When a brain that hit this limit may be tried again: its reset, never more than eight days from now. */
export function holdUntil(limit: Limit, now: Date = new Date()): Date {
  const resets = limit.resetsAt ? new Date(limit.resetsAt) : null;
  const until = resets && resets > now ? resets.getTime() : now.getTime() + REST_WITHOUT_A_TIME[limit.kind];
  return new Date(Math.min(until, now.getTime() + MAX_HOLD_MS));
}

/** Does a hold stop a turn on this model? A one-model hold stops only that model's family. */
export function holdCovers(hold: Hold, model: string | null | undefined): boolean {
  if (hold.kind !== "model") return true;
  return !model || tethrModelTier(model) === hold.model;
}

/** Every hold still running, per company. */
export function activeHolds(companyId: string, now: Date = new Date()): Hold[] {
  return (loginsStore.get(companyId).holds ?? []).filter((h) => new Date(h.until) > now);
}

/** The hold that stops a turn on this brain and model right now, or null. */
export function holdOn(companyId: string, brain: Brain, model?: string | null, now: Date = new Date()): Hold | null {
  const key = brainKey(brain);
  return activeHolds(companyId, now).find((h) => h.brain === key && holdCovers(h, model)) ?? null;
}

const sameHold = (a: Hold, b: Pick<Hold, "brain" | "kind" | "model">) => a.brain === b.brain && a.kind === b.kind && (a.model ?? null) === (b.model ?? null);

/**
 * Put a brain on hold. One hold per brain, kind and model: hitting the same
 * limit again only moves its end. `fresh` says a hold started (nobody has been
 * told about it yet). Other holds whose time has come stay in the store until
 * liftExpiredHolds lifts them: that is what starts the work that waited on them.
 */
export async function recordHold(companyId: string, brain: Brain, limit: Limit, now: Date = new Date()): Promise<{ hold: Hold; fresh: boolean }> {
  const wanted = { brain: brainKey(brain), kind: limit.kind, ...(limit.model ? { model: limit.model } : {}) };
  const until = holdUntil(limit, now).toISOString();
  let fresh = false;
  let hold!: Hold;
  await loginsStore.update(companyId, (s) => {
    const known = (s.holds ?? []).find((h) => sameHold(h, wanted) && new Date(h.until) > now);
    fresh = !known;
    hold = known ? { ...known, until } : { ...wanted, since: now.toISOString(), until };
    return { ...s, holds: [...(s.holds ?? []).filter((h) => !sameHold(h, wanted)), hold] };
  });
  return { hold, fresh };
}

/** Mark a hold as told to the admins. True the first time only, so a hold makes one bell however much work it holds. */
export async function claimHoldNotice(companyId: string, hold: Pick<Hold, "brain" | "kind" | "model">): Promise<boolean> {
  let claimed = false;
  await loginsStore.update(companyId, (s) => ({
    ...s,
    holds: (s.holds ?? []).map((h) => {
      if (!sameHold(h, hold) || h.notified) return h;
      claimed = true;
      return { ...h, notified: true };
    }),
  }));
  return claimed;
}

/** Drop the holds whose time has come, and return them (their brains have room again). */
export async function liftExpiredHolds(companyId: string, now: Date = new Date()): Promise<Hold[]> {
  const expired = (loginsStore.get(companyId).holds ?? []).filter((h) => new Date(h.until) <= now);
  if (!expired.length) return [];
  await loginsStore.update(companyId, (s) => ({ ...s, holds: (s.holds ?? []).filter((h) => new Date(h.until) > now) }));
  return expired;
}

/** End a brain's holds early (a person checked the login, or raised the key's limit). */
export async function clearHolds(companyId: string, brain: Brain): Promise<void> {
  const key = brainKey(brain);
  if (!(loginsStore.get(companyId).holds ?? []).some((h) => h.brain === key)) return;
  await loginsStore.update(companyId, (s) => ({ ...s, holds: (s.holds ?? []).filter((h) => h.brain !== key) }));
}
