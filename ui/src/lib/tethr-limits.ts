import { tethrModelLabel, type TethrRunLimit, type TethrRunMeta, type TethrRunSignIn } from "@paperclipai/shared";
import type { TethrBrain, TethrKeyUsage, TethrLimitHold, TethrLoginView, TethrMe, TethrUsageWindow } from "@/api/tethr";

// Phase 32: the words for limits, logins and usage. A turn that ran into a
// usage limit, or has no working sign-in, shows a card instead of red error
// text; the Accounts card shows each login's meters. Everything here is pure:
// the server decides, these only word and shape what it sent.

const HOUR = 3_600_000;
const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** A time for a sentence, on this device's clock: "3:45 pm" today, "Mon 12:00 am" this week, "Dec 1" further out. */
export function untilWords(until: string, now: Date = new Date()): string {
  const at = new Date(until);
  const time = at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/\s*([AP])M$/i, (_m, half: string) => ` ${half.toLowerCase()}m`);
  if (sameDay(at, now)) return time;
  if (at.getTime() - now.getTime() < 6 * 24 * HOUR) return `${at.toLocaleDateString("en-US", { weekday: "short" })} ${time}`;
  return at.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** Is a limit still on (its brain hasn't got room back yet)? */
export function stillOut(until: string, now: Date = new Date()): boolean {
  return new Date(until).getTime() > now.getTime();
}

/** What ran out: "its session limit", "its weekly limit for Opus", "its spending limit". */
export function limitWhat(limit: Pick<TethrRunLimit, "kind" | "model">): string {
  if (limit.kind === "model") return `its weekly limit for ${tethrModelLabel(limit.model ?? "that model")}`;
  if (limit.kind === "key_budget") return "its spending limit";
  return limit.kind === "weekly" ? "its weekly limit" : "its session limit";
}

/** The card's first line: "Alec is out of usage until 3:45 pm", and once that time has passed, that it should have room again. */
export function limitHeading(limit: TethrRunLimit, now: Date = new Date()): string {
  const back = untilWords(limit.until, now);
  if (!stillOut(limit.until, now)) return limit.personal ? "Your share of the company key has started over" : `${limit.brain} should have room again`;
  if (limit.personal) return "Your share of the company key is used for this month";
  if (limit.kind === "model") return `${limit.brain} is out of ${tethrModelLabel(limit.model ?? "that model")} until ${back}`;
  return `${limit.brain} is out of usage until ${back}`;
}

/** What ran out, in a sentence or two (the heading says until when). */
export function limitBody(limit: TethrRunLimit, now: Date = new Date()): string {
  const back = untilWords(limit.until, now);
  const at = `${sameDayWords(limit.until, now)}${back}`;
  if (!stillOut(limit.until, now)) {
    if (limit.personal) return `It started over ${at}. Send your message again.`;
    return limit.runsWhenFree ? `It reached ${limitWhat(limit)}, which reset ${at}. This runs by itself once there is room.` : `It reached ${limitWhat(limit)}, which reset ${at}. Try now to send your message.`;
  }
  if (limit.personal) return `It starts over ${back}. An admin can raise your share in Integrations.`;
  if (limit.kind === "model") return `It reached ${limitWhat(limit)}. Other models still run on it.`;
  if (limit.runsWhenFree) return `It reached ${limitWhat(limit)}. This runs by itself when it has room again.`;
  return `It reached ${limitWhat(limit)}. Nothing was lost: your message is kept.`;
}

/** "at " before a time today, "on " before a day. */
function sameDayWords(until: string, now: Date): string {
  return sameDay(new Date(until), now) ? "at " : "on ";
}

export type LimitButton = { key: "switch" | "lighter" | "now" | "again"; label: string };

/**
 * The buttons a limit card offers the person looking: switch to another brain,
 * use a lighter model (only one model ran out, and the chat isn't an agent's),
 * or try now (the limit may have reset early, or the hold may be wrong: the hold
 * ends and the message runs once more). Once the reset time has passed, only
 * Try now: the hold may still stand until tethr's next minute lifts it. None
 * when the message isn't theirs to send again. A person's own share of the
 * company key has no "try now": it starts over with the month, and then it is
 * simply sent again.
 */
export function limitButtons(limit: TethrRunLimit, opts: { mayRetry: boolean; agentChat: boolean; now?: Date }): LimitButton[] {
  // A follow-up tethr started runs again by itself: nothing for a person to press.
  if (!opts.mayRetry || limit.runsWhenFree) return [];
  const now = opts.now ?? new Date();
  if (!stillOut(limit.until, now)) return [limit.personal ? { key: "again", label: "Send again" } : { key: "now", label: "Try now" }];
  const buttons: LimitButton[] = [];
  if (limit.switchTo) buttons.push({ key: "switch", label: `Switch to ${limit.switchTo}` });
  if (limit.kind === "model" && limit.lighterModel && !opts.agentChat) buttons.push({ key: "lighter", label: `Use ${tethrModelLabel(limit.lighterModel)}` });
  if (!limit.personal) buttons.push({ key: "now", label: "Try now" });
  return buttons;
}

/** Under a stopped message that was sent again (from its card, here or elsewhere). */
export const SENT_AGAIN_LINE = "Sent again. It runs as a new message below.";

/** May the person looking run a stopped message again? Its sender, or an admin (a message with no sender on record: anyone on the team). */
export function mayRetry(me: TethrMe | null | undefined, meta: Pick<TethrRunMeta, "from"> | null | undefined): boolean {
  if (!me) return false;
  if (me.role === "admin") return true;
  if (!me.rights.work) return false;
  return !meta?.from || meta.from.memberId === me.member?.id;
}

/** The line above an answer that ran on another login or the key: "Switched to Team: Personal is out of usage until 3:45 pm." */
export function switchedLine(meta: Pick<TethrRunMeta, "brain" | "switchedFrom">, now: Date = new Date()): string | null {
  if (!meta.switchedFrom) return null;
  const to = meta.brain?.label ?? "this computer's login";
  return `Switched to ${to}: ${meta.switchedFrom.label} is out of usage until ${untilWords(meta.switchedFrom.until, now)}.`;
}

/** The sign-in card's first line. */
export function signInHeading(signIn: TethrRunSignIn): string {
  if (signIn.reason === "no_brain") return "There is no Claude login you can use yet";
  if (signIn.reason === "missing") return "Claude Code isn't installed on this computer";
  if (signIn.reason === "key_refused") return "The company key was refused";
  return `${signIn.label ?? "This login"} needs to sign in again`;
}

/** What to do about it. */
export function signInBody(signIn: TethrRunSignIn): string {
  if (signIn.reason === "no_brain") return "Ask an admin to set up a company key, or link your own Claude login in Integrations.";
  if (signIn.reason === "missing") return "tethr thinks with Claude Code. Install it on the computer tethr runs on, then sign in with the command below.";
  if (signIn.reason === "key_refused") return "Anthropic didn't accept it. An admin can check TETHR_COMPANY_API_KEY on the Environment page.";
  return "Its sign-in ran out. Run this in a terminal on the computer tethr runs on, then press Check. tethr never sees your password.";
}

/** The command a sign-in card shows, when there is one to run. */
export function signInCommand(signIn: TethrRunSignIn): string | null {
  if (signIn.reason === "missing") return "claude auth login";
  return signIn.reason === "needs_sign_in" ? (signIn.command ?? null) : null;
}

// ---- meters ------------------------------------------------------------------------

export type MeterTone = "ok" | "warn" | "bad" | "idle";

/** How full a limit is: calm under 75%, a warning from there, red at 95%. */
export function meterTone(usedPercent: number | null): MeterTone {
  if (usedPercent === null) return "idle";
  return usedPercent >= 95 ? "bad" : usedPercent >= 75 ? "warn" : "ok";
}

/** A meter's width, never outside 0 to 100. */
export function meterWidth(usedPercent: number | null): number {
  return Math.max(0, Math.min(100, Math.round(usedPercent ?? 0)));
}

/** "42% used · resets 3:45 pm" */
export function meterWords(window: TethrUsageWindow, now: Date = new Date()): string {
  const used = window.usedPercent === null ? "not reported" : `${meterWidth(window.usedPercent)}% used`;
  return window.resetsAt && stillOut(window.resetsAt, now) ? `${used} · resets ${untilWords(window.resetsAt, now)}` : used;
}

/** The two meters a login shows first: its session and its week. */
export function mainWindows(windows: TethrUsageWindow[] | null): TethrUsageWindow[] {
  return (windows ?? []).filter((w) => w.label === "Session" || w.label === "Week");
}

/** A login's sign-in, in a line: "team@example.test · Team plan", "Not signed in", "Not checked yet". */
export function loginLine(login: Pick<TethrLoginView, "status">): string {
  const status = login.status;
  if (!status) return "Not checked yet";
  if (status.error) return status.error;
  if (!status.signedIn) return "Not signed in";
  const plan = status.plan ? `${status.plan[0]!.toUpperCase()}${status.plan.slice(1)} plan` : null;
  return [status.email, status.organization, plan].filter(Boolean).join(" · ") || "Signed in";
}

export function loginTone(login: Pick<TethrLoginView, "status" | "holds">, now: Date = new Date()): "ok" | "warn" | "bad" | "idle" {
  if (!login.status) return "idle";
  if (!login.status.signedIn) return "bad";
  return login.holds.some((h) => stillOut(h.until, now)) ? "warn" : "ok";
}

/** "Out of usage until 3:45 pm (session limit)", or "Out of Opus until Mon 12:00 am" when one model ran out. */
export function holdLine(hold: TethrLimitHold, now: Date = new Date()): string {
  const back = untilWords(hold.until, now);
  if (hold.kind === "model") return `Out of ${tethrModelLabel(hold.model ?? "one model")} until ${back}`;
  const what = hold.kind === "weekly" ? "weekly limit" : hold.kind === "key_budget" ? "spending limit" : "session limit";
  return `Out of usage until ${back} (${what})`;
}

const dollars = (usd: number) => (usd >= 100 || Number.isInteger(usd) ? `$${Math.round(usd)}` : `$${usd.toFixed(2)}`);

/** "$41.20 of $300 this month" */
export function keyLine(key: Pick<TethrKeyUsage, "spentUsd" | "limitUsd">): string {
  return `${dollars(key.spentUsd)} of ${dollars(key.limitUsd)} this month`;
}

/** How much of the company key's month is used, as a percent. */
export function keyPercent(key: Pick<TethrKeyUsage, "spentUsd" | "limitUsd">): number {
  return key.limitUsd > 0 ? Math.min(100, Math.round((key.spentUsd / key.limitUsd) * 100)) : 0;
}

/** The top-bar pill while every brain is out. */
export function pillWords(until: string, now: Date = new Date()): string {
  return `claude limit · back ${untilWords(until, now)}`;
}

/** A brain as one word, to tell two apart in a list. */
export function brainId(brain: TethrBrain): string {
  return brain.kind === "company_key" ? "key" : `login:${brain.loginId}`;
}

/** What a person should know before moving a kind of work onto the company key. */
export const KEY_ROW_NOTE = "On the company key, personal connectors (Gmail, Calendar, Stripe and the like) don't load: they come with a person's Claude sign-in.";
