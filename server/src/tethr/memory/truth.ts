// Memory that stays true (phase 30): the pure text rules. A note is something
// tethr was told once; the world moves on. These helpers say when a note states
// a figure, when two notes state different figures for the same thing, when a
// note is about something that has a live source, and how a note is shown to the
// model (its date, who saved it, and what's known about how current it is).
// Nothing here edits a note: a wrong mark is cheap, a wrong edit is not.

/** A money rate: $30/day, $1,200 a month, $30 daily. (Also one of the "about a moment" signals.) */
export const RATE_SIGNAL =
  /\$\s?\d[\d,.]*\s?k?\s?(?:(?:\/\s?|per |a |an |each )(?:day|wk|week|mo|month|yr|year)\b|\s(?:daily|weekly|monthly|yearly|annual(?:ly)?)\b)/i;

/** A live, paused or pending state. (Also one of the "about a moment" signals.) */
export const STATE_SIGNAL =
  /\b(?:is|are|was|went|now|already|still|go|goes|going) live\b|\blive (?:now|since)\b|\bbuilt (?:&|and) live\b|\b\d+ live\b|\b(?:paused|pausing|unpaused|resumed|pending|in progress|on hold|in review)\b/i;

const SETTING_WORD = "(?:budget|cap|limit|ceiling|bid|spend|spending|price|fee|allowance)s?";

const BUDGET_WITH_AMOUNT = new RegExp(`\\b${SETTING_WORD}\\b[^.;]{0,40}\\$\\s?\\d|\\$\\s?\\d[\\d,.]*\\s?k?\\b[^.;]{0,40}\\b${SETTING_WORD}\\b`, "i");
const AD_THING = /\b(?:campaigns?|ad groups?|ads?|keywords?)\b/i;
const SWITCHED = /\b(?:enabled|disabled|running|switched (?:on|off)|turned (?:on|off))\b/i;
const SCHEDULE = /\b(?:runs|scheduled|posts|sends|checks|reports)\b[^.;]{0,30}\b(?:every|daily|weekly|hourly|weekdays?|(?:mon|tues|wednes|thurs|fri|satur|sun)days?)\b/i;

/**
 * Is the note about something whose current value lives somewhere else (the ad
 * account, a setting, a schedule), so its figure is a snapshot? Four plain signs:
 * a money rate; a budget, spend or cap with an amount; a campaign or an ad with a
 * state (live, paused, switched on); a schedule. The rate and state signs are the
 * ones curation already uses to tell status from lasting facts.
 */
export function hasLiveSource(text: string): boolean {
  if (RATE_SIGNAL.test(text) || BUDGET_WITH_AMOUNT.test(text) || SCHEDULE.test(text)) return true;
  return AD_THING.test(text) && (STATE_SIGNAL.test(text) || SWITCHED.test(text));
}

function monthDayYear(d: Date, timeZone: string | undefined): { month: string; day: string; year: string } {
  const found = new Intl.DateTimeFormat("en-US", { timeZone, year: "2-digit", month: "numeric", day: "numeric" }).formatToParts(d);
  const part = (type: string) => found.find((p) => p.type === type)?.value ?? "";
  return { month: part("month"), day: part("day"), year: part("year") };
}

/** "11/10", or "11/10/25" when it isn't this year, in the company's time zone. */
export function shortDate(when: Date | string, timeZone?: string | null, now: Date = new Date()): string {
  const date = typeof when === "string" ? new Date(when) : when;
  if (Number.isNaN(date.getTime())) return "?";
  let then: ReturnType<typeof monthDayYear>;
  let today: ReturnType<typeof monthDayYear>;
  try {
    then = monthDayYear(date, timeZone || undefined);
    today = monthDayYear(now, timeZone || undefined);
  } catch {
    // A time zone the runtime doesn't know: the server's own.
    then = monthDayYear(date, undefined);
    today = monthDayYear(now, undefined);
  }
  return then.year === today.year ? `${then.month}/${then.day}` : `${then.month}/${then.day}/${then.year}`;
}

// ---- figures ---------------------------------------------------------------------

export interface Figure {
  kind: "money" | "count";
  /** The number as written (money in dollars). */
  value: number;
  /** Money with a period, brought to a month; null for a plain amount and for a count. */
  monthly: number | null;
  /** What a count counts ("group" for "three ad groups"); null for money. */
  noun: string | null;
}

const PER_MONTH: Record<string, number> = {
  day: 30.4,
  daily: 30.4,
  wk: 4.35,
  week: 4.35,
  weekly: 4.35,
  mo: 1,
  month: 1,
  monthly: 1,
  yr: 1 / 12,
  year: 1 / 12,
  yearly: 1 / 12,
  annual: 1 / 12,
  annually: 1 / 12,
};
const MONEY =
  /\$\s?(\d[\d,]*(?:\.\d+)?)(?:\s?(k|m)\b)?(?:\s?(?:\/\s?|per |a |an |each )(day|wk|week|mo|month|yr|year)\b|\s(daily|weekly|monthly|yearly|annual(?:ly)?)\b)?/gi;
const SETTING_NEAR = new RegExp(`\\b${SETTING_WORD}\\b`, "i");
/** How far around a plain amount a setting word (budget, cap, price…) counts as being about it. */
const SETTING_REACH = 60;

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const COUNT = new RegExp(`(?<![$\\d.,/-])\\b(\\d{1,3}|${Object.keys(NUMBER_WORDS).join("|")})\\s+((?:[a-z][a-z-]*\\s){0,2}?[a-z][a-z-]*s)\\b`, "gi");
/** Words ending in "s" that aren't things to count, and units of time (a duration isn't a count of things). */
const NOT_COUNTED = new Set("is was has this its as us does less plus yes always across vs versus times days weeks months years hours minutes seconds things ways others".split(" "));

const singular = (word: string): string => (word.length > 2 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word);

/**
 * The figures a note states:
 * - a money rate ("$30/day", "$1,200 a month"), brought to a month so rates compare;
 * - a money amount beside a setting word (budget, cap, limit, bid, spend, price, fee),
 *   so a price quoted as evidence in a finding isn't one;
 * - a count of things ("three ad groups", "2 campaigns"), never a length of time.
 */
export function figuresIn(text: string): Figure[] {
  const out: Figure[] = [];
  for (const m of text.matchAll(MONEY)) {
    const scale = m[2]?.toLowerCase() === "k" ? 1_000 : m[2]?.toLowerCase() === "m" ? 1_000_000 : 1;
    const value = Number(m[1]!.replace(/,/g, "")) * scale;
    if (!Number.isFinite(value)) continue;
    const period = (m[3] ?? m[4])?.toLowerCase();
    if (period) {
      out.push({ kind: "money", value, monthly: value * PER_MONTH[period]!, noun: null });
      continue;
    }
    const at = m.index ?? 0;
    const around = text.slice(Math.max(0, at - SETTING_REACH), at + m[0].length + SETTING_REACH);
    if (SETTING_NEAR.test(around)) out.push({ kind: "money", value, monthly: null, noun: null });
  }
  for (const m of text.matchAll(COUNT)) {
    const noun = m[2]!.toLowerCase().split(/\s+/).pop()!;
    if (NOT_COUNTED.has(noun)) continue;
    const raw = m[1]!.toLowerCase();
    out.push({ kind: "count", value: NUMBER_WORDS[raw] ?? Number(raw), monthly: null, noun: singular(noun) });
  }
  return out;
}

/** "About $900 a month" and "$30/day" are the same money: within this much once brought to a month. */
const MONEY_TOLERANCE = 0.03;
const near = (a: number, b: number): boolean => Math.abs(a - b) <= MONEY_TOLERANCE * Math.max(Math.abs(a), Math.abs(b));

function sameMoney(a: Figure, b: Figure): boolean {
  if (a.monthly !== null && b.monthly !== null) return near(a.monthly, b.monthly);
  if (a.monthly === null && b.monthly === null) return a.value === b.value;
  // A plain amount beside a rate: "a $900 budget" and "$30/day" agree, and so do "$30" and "$30/day".
  const [plain, rate] = a.monthly === null ? [a, b] : [b, a];
  return near(plain.value, rate.monthly!) || plain.value === rate.value;
}

/**
 * A figure the older text states that the newer one states differently: money
 * that equals none of the newer text's money, or a count of something the newer
 * text also counts, with another number. Null when they agree or share no kind.
 */
export function differingFigure(older: string, newer: string): Figure | null {
  const was = figuresIn(older);
  const now = figuresIn(newer);
  const moneyNow = now.filter((f) => f.kind === "money");
  if (moneyNow.length) {
    const changed = was.find((f) => f.kind === "money" && !moneyNow.some((n) => sameMoney(f, n)));
    if (changed) return changed;
  }
  for (const f of was) {
    if (f.kind !== "count") continue;
    const peers = now.filter((n) => n.kind === "count" && n.noun === f.noun);
    if (peers.length && !peers.some((n) => n.value === f.value)) return f;
  }
  return null;
}

// ---- the same thing ----------------------------------------------------------------

/** Words that say nothing about what a note is about: grammar, time, and the vocabulary of figures themselves. */
const NOT_SUBJECT = new Set(
  (
    "is it in on of to at as by or an we us be do so if no my me he up am vs " +
    "the and but for with without from into than then that this these those its our your their they them she her his him has have had was were been being are not you who what when where which while how why " +
    "will would can could should may might must does did done about around roughly approx approximately per each every any all some more most less least much many few " +
    "one two three four five six seven eight nine ten eleven twelve now new old first last next still also just only both either " +
    "day week wk month mo year yr daily weekly monthly yearly annual today tomorrow yesterday " +
    "budget cap limit ceiling bid spend spending cost price fee total amount figure rate number allowance " +
    "approved approve decided decision call note saved live paused pending built " +
    "after before since until over under out off between through during against across " +
    "make made get got set use used run running ran keep kept see seen say said goes going went come came take took give gave"
  ).split(" "),
);
const ID = /\b\d{8,}\b|\bids?:?\s?#?(\d{4,})\b/gi;
/** How many subject words two notes must share to be about the same thing (an id is enough on its own). */
const SHARED_SUBJECT_WORDS = 2;

/** What a note is about: its words that aren't grammar, time or figure words (possessives and plurals folded). */
function subjectWords(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().match(/[a-z][a-z'’-]*/g) ?? []) {
    const bare = raw.replace(/['’]s$/, "").replace(/^[-'’]+|[-'’]+$/g, "");
    const word = singular(bare);
    if (word.length < 2 || NOT_SUBJECT.has(word) || NOT_SUBJECT.has(bare)) continue;
    out.add(word);
  }
  return out;
}

/** Campaign and account ids a note names (eight digits or more, or "id 12345"). */
function idsIn(text: string): Set<string> {
  return new Set([...text.matchAll(ID)].map((m) => m[1] ?? m[0]));
}

function shares<T>(a: Set<T>, b: Set<T>): number {
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n;
}

/** Are two notes about the same thing: an id in common, or enough subject words? */
export function sameThing(a: string, b: string): boolean {
  return shares(idsIn(a), idsIn(b)) > 0 || shares(subjectWords(a), subjectWords(b)) >= SHARED_SUBJECT_WORDS;
}

/** Two areas disagree only when both are set and differ: an unplaced note can be about anything. */
export function areasAgree(a: string | null | undefined, b: string | null | undefined): boolean {
  return !a || !b || a === b;
}

/** A recorded change as memory checks it: what changed, in a line, and what it's about. */
export interface ChangeStated {
  /** The growth-map area the change is about; unset = any area. */
  area?: string | null;
  /** What changed, in a line. */
  reason: string;
  /** The figure now, e.g. "$30/day". */
  figure?: string | null;
  /** What it's about: a campaign id, a connection or a name a note must mention to be about it. */
  subject?: string | null;
}

/** Is a note about what a recorded change changed: in its area, and naming its subject or sharing what it's about? */
export function aboutChange(note: Stated, change: ChangeStated): boolean {
  if (!areasAgree(note.area, change.area)) return false;
  const subject = change.subject?.trim().toLowerCase();
  if (subject && note.text.toLowerCase().includes(subject)) return true;
  return sameThing(note.text, [change.subject, change.figure, change.reason].filter(Boolean).join(" "));
}

function sameFigure(a: Figure, b: Figure): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind === "money" ? sameMoney(a, b) : a.noun === b.noun && a.value === b.value;
}

/**
 * Does what a person wrote back a newer note taking an older one's place
 * (security audit C1, 2026-11-13)? Only when it's about what both notes say, or
 * it states the newer note's figure where the older note states another. "Yes",
 * "thanks" or a message about something else is no backing.
 */
export function wordsBack(said: string, older: string, newer: string): boolean {
  if (sameThing(said, older) && sameThing(said, newer)) return true;
  if (!differingFigure(older, newer)) return false;
  const stated = figuresIn(said);
  return figuresIn(newer).some((f) => stated.some((s) => sameFigure(f, s)));
}

export interface Stated {
  text: string;
  area?: string | null;
}

/**
 * The conflict rule (conservative on purpose): the older note may be out of date
 * when the two don't sit in different areas, are about the same thing (an id in
 * common, or two subject words), and the older one states a figure the newer one
 * states differently. Returns that figure, or null.
 */
export function conflictingFigure(older: Stated, newer: Stated): Figure | null {
  if (!areasAgree(older.area, newer.area) || !sameThing(older.text, newer.text)) return null;
  return differingFigure(older.text, newer.text);
}

// ---- how a note is shown to the model -------------------------------------------------

export interface ShownNote {
  text: string;
  savedBy?: string | null;
  savedAt?: Date | string | null;
  stale?: { since: Date | string; reason: string } | null;
}

/** Who saved a note, as the model reads it. */
function author(savedBy: string): string {
  return savedBy === "Memory page" ? "a person" : savedBy;
}

/**
 * What follows a note wherever the model reads it: when it was saved and by
 * whom, that its figure is a snapshot when it has a live source, and that it may
 * be out of date when something newer disagrees. "" when nothing is known.
 */
export function noteMarks(note: ShownNote, timeZone?: string | null, now: Date = new Date()): string {
  const marks: string[] = [];
  const known = note.savedBy && note.savedBy !== "earlier" ? author(note.savedBy) : null;
  const when = note.savedAt && known ? shortDate(note.savedAt, timeZone, now) : null;
  if (known) marks.push(when ? `(${when}, ${known})` : `(${known})`);
  if (hasLiveSource(note.text)) marks.push(`(figure as of ${when ?? "when it was saved"}; the live numbers win)`);
  if (note.stale) marks.push(`(may be out of date since ${shortDate(note.stale.since, timeZone, now)}: ${note.stale.reason})`);
  return marks.length ? ` ${marks.join(" ")}` : "";
}
