import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrMemoryNotes } from "@paperclipai/db";
import { ENTRY_DELIMITER, entryHash, oneLine, type MemorySnapshot, type MemoryTarget } from "../hermes/entries.js";
import { changeMemory, MemoryChangeError, memorySnapshot } from "../hermes/memory-layer.js";
import { getMemoryState } from "../hermes/state.js";
import { logFailure } from "../best-effort.js";
import { addNote } from "../chats.js";
import { isUuid } from "../ids.js";
import { overlap } from "../learn/lessons.js";
import { HEALTH_REFUSAL, injectionReason, personalHealthReason } from "../screen.js";
import { NO_EVIDENCE, type NoteSpeaker, type TurnEvidence } from "./evidence.js";
import { aboutChange, conflictingFigure, differingFigure, figuresIn, noteMarks, RATE_SIGNAL, STATE_SIGNAL, wordsBack, type ChangeStated } from "./truth.js";

// tethr's memory without a ceiling (2026-11-10). Every note lives in
// tethr_memory_notes for good, searchable with Postgres full-text search. The
// always-loaded set (Hermes's MEMORY.md / USER.md, or the built-in files) is a
// curated part of it: when it passes 85% of its size, status-like and stale
// notes move out until it's near 70% (pinned ones stay); notes that keep being
// recalled move back in. Saving never fails for space. Each turn, the notes that
// match the message are added to its prompt (relevantForTurn).
//
// Memory that stays true (phase 30): a note is never silently dropped or left to
// contradict a newer one. A newer note can take an older one's place (the older
// is retired with who replaced it, when and why); a note that states a different
// figure for the same thing marks the older one "may be out of date"; and a note
// carrying the newer figure is never the one curation moves out (truth.ts has the
// text rules, evidence.ts says when a replacement may apply at once).

export type Note = typeof tethrMemoryNotes.$inferSelect;
export class NoteError extends Error {}

/** A change to a person's call that the one asking may not make at once (R7): the caller asks an admin on a card. */
export class NoteNeedsAdmin extends Error {
  constructor(readonly note: Note) {
    super("That note is a person's call: changing it needs an admin's yes.");
  }
}

export const CORE_HIGH = 0.85;
export const CORE_LOW = 0.7;
/** A note recalled this often (and not status-like) earns its way into the always-loaded set. */
export const PROMOTE_AFTER_RECALLS = 3;
export const DUPLICATE_OVERLAP = 0.8;
export const TURN_NOTES = 6;
/** tethr's notes run a paragraph each (200-1,400 chars on Mark's instance), so ~5 of them. */
export const TURN_NOTE_CHARS = 3000;

const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?";

/**
 * What marks a note as being about a moment. Each kind counts once. A date on its
 * own isn't one: tethr stamps notes with when something was decided or found
 * ("Mark's call (11/10)", "checked Nov 2026"), and a stamp doesn't make a decision
 * go stale. A plain amount isn't one either (a lesson cites prices as evidence); a
 * rate is, since a budget is a setting that changes.
 */
const MOMENT_SIGNALS: RegExp[] = [
  // a live or paused state
  STATE_SIGNAL,
  // "right now" words
  /\b(?:today|tonight|tomorrow|yesterday|currently|right now|at the moment|so far|(?<!up )to date|for now|this (?:week|month|quarter|year|season)|(?:next|last) (?:week|month|quarter)|(?:last|past) \d+ (?:days|weeks|months))\b/i,
  // a snapshot
  /\bas of\b/i,
  // a deadline
  new RegExp(`\\b(?:until|till|by|due|expires?|ends?|ending)\\s+(?:on\\s+)?(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}/\\d{1,2}|${MONTH}\\s+\\d)`, "i"),
  // a campaign or account id
  /\b\d{8,}\b|\bids?:?\s?#?\d{4,}\b/i,
  // a rate: $30/day, $1,200 a month
  RATE_SIGNAL,
];

/**
 * A decision, preference or rule outlives the numbers in it. "Don't" and the like
 * count only as an instruction that starts a sentence ("Don't build…"), not in a
 * finding ("conversions don't match").
 */
const LASTING =
  /\b[a-z]+['’]s call\b|\b(?:decided|decision|agreed|prefers|preference|must)\b|(?:^|[.;:!?]\s+|\(\s*)(?:don['’]t|do not|never|always)\b|^(?:rule|how we do it|not for us):/i;

/**
 * How much a note is about a moment rather than a lasting fact: one point per kind
 * of moment signal, one off for a decision or rule. Above 0 it's status-like.
 */
export function statusScore(text: string): number {
  const signals = MOMENT_SIGNALS.filter((re) => re.test(text)).length;
  return signals - (LASTING.test(text) ? 1 : 0);
}
export const isStatusLike = (text: string): boolean => statusScore(text) > 0;

/**
 * Which of a turn's matches (best first) it gets: up to TURN_NOTES within about
 * TURN_NOTE_CHARS. A note that doesn't fit is skipped, not the end of the list,
 * so one long note can't crowd out the short ones after it; and the best match
 * comes even past the budget (up to twice it), so a long note is never unreachable.
 */
export function pickForTurn<T extends { text: string }>(hits: T[]): T[] {
  const picked: T[] = [];
  let chars = 0;
  for (const n of hits) {
    if (picked.length >= TURN_NOTES) break;
    const fits = chars + n.text.length <= TURN_NOTE_CHARS || (!picked.length && n.text.length <= 2 * TURN_NOTE_CHARS);
    if (!fits) continue;
    picked.push(n);
    chars += n.text.length;
  }
  return picked;
}

const joinedLength = (texts: string[]): number => (texts.length ? texts.join(ENTRY_DELIMITER).length : 0);
const freshness = (n: Pick<Note, "updatedAt" | "lastRecalledAt">): number => Math.max(n.updatedAt.getTime(), n.lastRecalledAt?.getTime() ?? 0);

type CoreCandidate = Pick<Note, "id" | "text" | "pinned" | "inCore" | "status" | "recallCount" | "updatedAt" | "lastRecalledAt"> & {
  /** The newer note that states this one's figure differently (see flagConflicts). */
  staleNoteId?: string | null;
};

/**
 * Which notes the always-loaded set should hold (pure). Keeps what's in it while
 * it fits; past `CORE_HIGH` of `limit`, moves out the least useful until it's
 * near `CORE_LOW`: never a pinned note while another can go, the most status-like
 * first (`statusScore`), then the least recently saved or recalled. With room to
 * spare, notes recalled often come back in.
 *
 * A note that carries a newer figure for something a loaded note states is loaded
 * with it and held like a pinned one: it is never the one moved out while the
 * older note stays (the old figure never outstays the new one).
 */
export function chooseCore(notes: CoreCandidate[], limit: number, prefer?: string): Set<string> {
  const active = notes.filter((n) => n.status === "active");
  const byId = new Map(active.map((n) => [n.id, n]));
  const set = new Set(active.filter((n) => n.inCore || n.pinned || n.id === prefer).map((n) => n.id));
  const updates = new Map<string, string[]>();
  for (const n of active) if (n.staleNoteId && byId.has(n.staleNoteId)) updates.set(n.staleNoteId, [...(updates.get(n.staleNoteId) ?? []), n.id]);
  /** The loaded notes whose figure this one updates. */
  const olderLoaded = (id: string) => (updates.get(id) ?? []).filter((older) => set.has(older));
  for (const newer of updates.keys()) if (olderLoaded(newer).length) set.add(newer);
  const size = () => joinedLength([...set].map((id) => byId.get(id)!.text));
  const low = Math.floor(limit * CORE_LOW);
  if (size() > limit * CORE_HIGH) {
    const score = new Map([...set].map((id) => [id, statusScore(byId.get(id)!.text)]));
    const held = new Map([...set].map((id) => [id, byId.get(id)!.pinned || olderLoaded(id).length > 0]));
    const order = [...set]
      .map((id) => byId.get(id)!)
      .sort((a, b) => Number(held.get(a.id)) - Number(held.get(b.id)) || score.get(b.id)! - score.get(a.id)! || freshness(a) - freshness(b));
    for (const n of order) {
      if (size() <= low) break;
      if (!set.has(n.id)) continue; // it left with the newer note that updates it
      const older = olderLoaded(n.id);
      if ((n.pinned || older.length) && size() <= limit) break; // held notes go only when they alone don't fit
      for (const id of older) set.delete(id);
      if (older.length && size() <= limit) continue;
      set.delete(n.id);
    }
  }
  const earned = active
    .filter((n) => !set.has(n.id) && n.recallCount >= PROMOTE_AFTER_RECALLS && !isStatusLike(n.text))
    .sort((a, b) => (b.lastRecalledAt?.getTime() ?? 0) - (a.lastRecalledAt?.getTime() ?? 0));
  for (const n of earned) {
    if (joinedLength([...[...set].map((id) => byId.get(id)!.text), n.text]) > low) continue;
    set.add(n.id);
  }
  return set;
}

/** `text` with the first `part` (any case) replaced by `by`. */
export function replaceOnce(text: string, part: string, by: string): string {
  const at = text.toLowerCase().indexOf(part.toLowerCase());
  return at < 0 ? by : `${text.slice(0, at)}${by}${text.slice(at + part.length)}`;
}

/** Why a note can't be saved, or null (the same screens the always-loaded stores use). */
export function noteRefusal(text: string): string | null {
  if (!text) return "A note needs some text.";
  if (text.includes("§")) return 'A note can\'t contain "§".';
  if (personalHealthReason(text)) return HEALTH_REFUSAL;
  const injected = injectionReason(text);
  return injected ? `That reads like an instruction to tethr, not a fact to remember (${injected}).` : null;
}

/**
 * Whose personal notes a reader sees besides the shared ones (phase 33). A note
 * about one person (`member_id`) is theirs: nobody's by default, one person's in
 * their own turns and on their own Memory page, everyone's only for an admin.
 */
export interface NoteView {
  memberId?: string | null;
  all?: boolean;
}

/** How many of a person's own notes come with each of their turns, and about how many characters. */
export const PERSONAL_NOTES = 12;
export const PERSONAL_NOTE_CHARS = 2000;

export interface SaveInput {
  target: MemoryTarget;
  text: string;
  /** Phase 33: the person this note is about. It is then theirs: never in the always-loaded set, given to tethr only in their own turns. */
  memberId?: string | null;
  area?: string | null;
  /** "@tethr", an agent's tag, a person's name, "Memory page". */
  by: string;
  threadId?: string | null;
  runId?: string | null;
  /** An agent may change or remove only notes it saved. */
  agentTag?: string | null;
  /** The older note this one takes the place of: its id, or a quoted part of its text. */
  replaces?: string | null;
  /** Why it replaces it, in the saver's words (kept on the retired note). */
  why?: string | null;
  /** What the turn saving it holds (evidence.ts). Without it, replacing someone else's note waits for a person. */
  evidence?: TurnEvidence;
  /**
   * Why a card to replace `older` can't be asked for now (the memory tool caps
   * how many of one saver's replacements wait), or null. Asked before anything
   * is saved: a replacement that would need a card is refused whole.
   */
  cardRefusal?: (older: Note, text: string) => Promise<string | null>;
}

/**
 * What a save did: `saved` (a new note), `unchanged` (it was already kept word
 * for word), `updated` (a near-identical note the saver may change now reads this
 * way), `beside` (an agent's note kept as its own next to someone else's
 * near-identical one).
 */
export type SaveOutcome = "saved" | "unchanged" | "updated" | "beside";

export interface SaveResult {
  note: Note;
  outcome: SaveOutcome;
  /** It matched a note that was already there (that note was updated, or left as it was). */
  duplicate: boolean;
  /** Older notes this one replaced (retired, still searchable). */
  replaced: Note[];
  /**
   * A replacement the saver asked for that waits for a person. Until then it
   * changes nothing: the older note stays as it was, unless it states a
   * different figure for the same thing (`marked`, as any newer note would).
   */
  needsApproval: { older: Note; why: string; marked?: boolean } | null;
  /** Someone else's near-identical note, left as it is and marked (no replacement was asked for). */
  besideOf: Note | null;
  /** Older notes that state a different figure for the same thing, marked as possibly out of date (and still kept). */
  flagged: Note[];
}

/** A note saved by a person (the Memory page, a name) rather than tethr or an agent. */
export const isPersonNote = (note: Pick<Note, "savedBy">): boolean => !note.savedBy.startsWith("@");

/** A rule the team keeps: "Rule: …", "How we do it: …", "Not for us: …" (what applying a lesson saves). */
export const isRuleNote = (note: Pick<Note, "text">): boolean => /^(?:rule|how we do it|not for us):/i.test(note.text.trim());

/**
 * A person's call to change (security audit C1, 2026-11-13): a person's note, a
 * pinned note or a rule. From an agent's chat it is replaced only on a card, and
 * a change recorded in a turn never stands in for a person's word on it.
 */
export const personsCall = (note: Note): boolean => isPersonNote(note) || note.pinned || isRuleNote(note);

/**
 * May this person change, remove or replace this note at once (security re-review R7)?
 * A person's call (their note, a pinned note, a rule) only for an admin, the person who
 * saved it, or the person it is about; anyone else (and a turn nobody spoke in) asks an
 * admin on a card. Every other note, anyone, as before.
 */
export function mayChangeAtOnce(note: Note, by: NoteSpeaker | null | undefined): boolean {
  if (!personsCall(note)) return true;
  if (!by) return false;
  if (by.admin || (!!note.memberId && note.memberId === by.memberId)) return true;
  return isPersonNote(note) && !!by.name && note.savedBy === by.name;
}

/** A note after a change by `oldText` (the memory tool, as in Hermes): that part replaced, or the whole note when it is all of it. */
export function patchedText(note: Pick<Note, "text">, oldText: string | undefined, content: string): string {
  const text = oneLine(content).trim();
  const wanted = oneLine(oldText ?? "").trim();
  return !wanted || note.text === wanted ? text : replaceOnce(note.text, wanted, text);
}

/** A recorded change, as notes are checked against it. Its `reason` is shown on each marked note. */
export interface ConflictInput extends ChangeStated {
  /** When it changed (default now). */
  since?: Date;
}

/** The notes a note may speak to: a shared note to shared ones, a person's own note to that person's. */
const sameScope = (a: Pick<Note, "memberId">, b: Pick<Note, "memberId">): boolean => (a.memberId ?? null) === (b.memberId ?? null);

const NOT_STALE = { staleSince: null, staleReason: null, staleNoteId: null } as const;
const STALE_REASON_MAX = 160;
const REPLACE_WHY_MAX = 200;

/** A reason as one short line that passes the same screens as a note, or `fallback`. */
function safeLine(text: string | null | undefined, max: number, fallback: string): string {
  const line = oneLine(text ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  return line && !noteRefusal(line) ? line : fallback;
}

type Shown = Pick<Note, "text" | "savedBy" | "updatedAt" | "staleSince" | "staleReason">;
const staleOf = (n: Pick<Note, "staleSince" | "staleReason">) => (n.staleSince ? { since: n.staleSince, reason: n.staleReason ?? "something newer was recorded" } : null);

/** A note as the model reads it: one line, then its date, who saved it, and how current it is known to be. */
export function noteLine(note: Shown, timeZone?: string | null): string {
  return `${oneLine(note.text)}${noteMarks({ text: note.text, savedBy: note.savedBy, savedAt: note.updatedAt, stale: staleOf(note) }, timeZone)}`;
}

/** One curation at a time per store (memory files and the table move together). */
const curating = new Map<string, Promise<unknown>>();
function serialized<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = curating.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(work);
  curating.set(key, next);
  void next.finally(() => {
    if (curating.get(key) === next) curating.delete(key);
  });
  return next;
}

export function notesService(db: Db) {
  const notes = tethrMemoryNotes;

  /** The notes a reader may see: the shared ones, plus one person's own, or all of them. */
  const seenIn = (view: NoteView | undefined) => (view?.all ? [] : [view?.memberId ? or(isNull(notes.memberId), eq(notes.memberId, view.memberId))! : isNull(notes.memberId)]);

  async function activeOf(companyId: string, target: MemoryTarget): Promise<Note[]> {
    return db
      .select()
      .from(notes)
      .where(and(eq(notes.companyId, companyId), eq(notes.target, target), eq(notes.status, "active")));
  }

  /**
   * The table follows the always-loaded files: a note there that the table
   * doesn't have (saved before this table, or by another way in) comes in; a
   * note the table thinks is loaded but isn't is marked as not loaded.
   */
  async function syncFromCore(companyId: string, target: MemoryTarget): Promise<void> {
    const entries = memorySnapshot(companyId).stores[target].entries;
    const rows = await activeOf(companyId, target);
    const byText = new Map(rows.map((r) => [r.text, r]));
    const provenance = getMemoryState(companyId).provenance ?? {};
    const inFile = new Set(entries.map((e) => e.text));
    for (const e of entries) {
      const row = byText.get(e.text);
      if (row) {
        if (!row.inCore) await db.update(notes).set({ inCore: true }).where(eq(notes.id, row.id));
        continue;
      }
      const p = provenance[entryHash(e.text)];
      await db.insert(notes).values({
        companyId,
        target,
        text: e.text,
        area: p?.area ?? null,
        savedBy: p?.by ?? "earlier",
        threadId: p?.threadId ?? null,
        runId: p?.runId ?? null,
        inCore: true,
        ...(p?.at ? { createdAt: new Date(p.at), updatedAt: new Date(p.at) } : {}),
      });
    }
    for (const r of rows) if (r.inCore && !inFile.has(r.text)) await db.update(notes).set({ inCore: false }).where(eq(notes.id, r.id));
  }

  /**
   * Bring the always-loaded set in line with the table: what fits, by usefulness
   * (chooseCore). Writes the difference through changeMemory (Hermes or the
   * built-in files), so Hermes's own checks still run on what enters it.
   */
  function curate(companyId: string, target: MemoryTarget, prefer?: string): Promise<void> {
    return serialized(`${companyId}:${target}`, async () => {
      await syncFromCore(companyId, target);
      const rows = await activeOf(companyId, target);
      const limit = memorySnapshot(companyId).stores[target].limit;
      // A note about one person never sits in the always-loaded set: that file is the same in every chat.
      const desired = chooseCore(rows.filter((r) => !r.memberId), limit, prefer);
      const loaded = rows.filter((r) => r.inCore);
      const out = loaded.filter((r) => !desired.has(r.id));
      const into = rows.filter((r) => desired.has(r.id) && !r.inCore);
      if (out.length) {
        await changeMemory(companyId, target, out.map((r) => ({ action: "remove" as const, old_text: r.text })), { by: "curation" });
        for (const r of out) await db.update(notes).set({ inCore: false }).where(eq(notes.id, r.id));
      }
      for (const r of into) {
        try {
          await changeMemory(companyId, target, [{ action: "add", content: r.text }], {
            by: r.savedBy,
            at: r.createdAt.toISOString(),
            ...(r.threadId ? { threadId: r.threadId } : {}),
            ...(r.area ? { area: r.area } : {}),
          });
          await db.update(notes).set({ inCore: true }).where(eq(notes.id, r.id));
        } catch (err) {
          // It stays kept and searchable; it just isn't loaded every turn.
          if (!(err instanceof MemoryChangeError)) throw err;
        }
      }
    });
  }

  /** The active note `oldText` names: an exact match, else the one note containing it. */
  async function find(companyId: string, target: MemoryTarget, oldText: string, view?: NoteView): Promise<Note> {
    const wanted = oneLine(oldText).trim();
    const rows = await db
      .select()
      .from(notes)
      .where(and(eq(notes.companyId, companyId), eq(notes.target, target), eq(notes.status, "active"), ...seenIn(view), ilike(notes.text, `%${wanted.replace(/[\\%_]/g, (c) => `\\${c}`)}%`)))
      .limit(5);
    const exact = rows.find((r) => r.text === wanted);
    if (exact) return exact;
    if (rows.length === 1) return rows[0]!;
    throw new NoteError(rows.length ? `"${wanted.slice(0, 60)}" matches more than one note; quote more of the one you mean.` : `There's no note with "${wanted.slice(0, 60)}".`);
  }

  function mayChange(note: Note, agentTag: string | null | undefined): void {
    if (agentTag && note.savedBy !== agentTag) {
      throw new NoteError(`Tethr approval gate: blocked. ${agentTag} can change or remove only notes it saved; this one is ${note.savedBy}'s.`);
    }
  }

  /** Mark notes as possibly out of date (ones already marked keep their first mark). */
  async function markStale(rows: Note[], mark: { since: Date; reason: string; noteId: string | null }): Promise<Note[]> {
    const ids = rows.filter((r) => !r.staleSince).map((r) => r.id);
    if (!ids.length) return [];
    return db
      .update(notes)
      .set({ staleSince: mark.since, staleReason: mark.reason, staleNoteId: mark.noteId })
      .where(and(inArray(notes.id, ids), isNull(notes.staleSince)))
      .returning();
  }

  /**
   * Older notes in the same store that state a different figure for the same
   * thing as `note` (truth.ts conflictingFigure) are marked. Text is never edited.
   */
  async function flagOlder(companyId: string, note: Note, skip: Array<string | undefined>): Promise<Note[]> {
    if (!figuresIn(note.text).length) return [];
    const others = (await activeOf(companyId, note.target as MemoryTarget)).filter((o) => o.id !== note.id && !skip.includes(o.id) && !o.staleSince && sameScope(o, note));
    const outdated = others.filter((o) => conflictingFigure(o, note));
    return markStale(outdated, { since: new Date(), reason: `${note.savedBy} saved a newer note with a different figure`, noteId: note.id });
  }

  /**
   * Mark notes that a recorded change may have made out of date: shared active
   * notes about what changed (truth.ts aboutChange: in its area, naming its
   * subject or sharing an id or two subject words) that state a figure the
   * change states differently. A note about one person is theirs: no change
   * marks it. The mark shows wherever the note is rendered and clears when the
   * note is changed, replaced, retired or confirmed. Returns the notes marked.
   */
  async function flagConflicts(companyId: string, input: ConflictInput): Promise<Note[]> {
    const figures = input.figure?.trim() || input.reason;
    const rows = await db.select().from(notes).where(and(eq(notes.companyId, companyId), eq(notes.status, "active"), isNull(notes.staleSince), isNull(notes.memberId)));
    const outdated = rows.filter((n) => aboutChange(n, input) && differingFigure(n.text, figures) !== null);
    return markStale(outdated, { since: input.since ?? new Date(), reason: safeLine(input.reason, STALE_REASON_MAX, "a recorded change"), noteId: null });
  }

  /**
   * Check every active note against the ones saved after it (the tidy runs this
   * first): an older note that states a different figure for the same thing as a
   * newer one is marked. Returns how many were marked.
   */
  async function sweepConflicts(companyId: string): Promise<number> {
    let total = 0;
    for (const target of ["company", "people"] as const) {
      const rows = (await activeOf(companyId, target)).filter((n) => figuresIn(n.text).length).sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
      let marked = 0;
      for (const [i, older] of rows.entries()) {
        if (older.staleSince) continue;
        const newer = rows.slice(0, i).find((n) => n.updatedAt.getTime() > older.updatedAt.getTime() && sameScope(older, n) && conflictingFigure(older, n));
        if (!newer) continue;
        marked += (await markStale([older], { since: newer.updatedAt, reason: `${newer.savedBy} saved a newer note with a different figure`, noteId: newer.id })).length;
      }
      // The newer notes now come in beside the loaded ones they update.
      if (marked) await curate(companyId, target);
      total += marked;
    }
    return total;
  }

  /** A person says a marked note is still right: the mark goes, and the note counts as saved again today. */
  async function confirm(companyId: string, id: string): Promise<Note> {
    const note = await get(companyId, id);
    if (!note || note.status !== "active") throw new NoteError("That note isn't there any more.");
    await db.update(notes).set({ ...NOT_STALE, updatedAt: new Date() }).where(eq(notes.id, id));
    return (await get(companyId, id))!;
  }

  /** The active note `replaces` names: by id, or the one note containing that text. */
  async function findNamed(companyId: string, target: MemoryTarget, replaces: string, view?: NoteView): Promise<Note> {
    const wanted = replaces.trim();
    if (!isUuid(wanted)) return find(companyId, target, wanted, view);
    const note = await get(companyId, wanted);
    // Another person's own note is never named, by its id either.
    const hidden = !!note?.memberId && !view?.all && note.memberId !== view?.memberId;
    if (!note || hidden || note.status !== "active" || note.target !== target) throw new NoteError("There's no active note with that id to replace.");
    return note;
  }

  /**
   * Retire `older` as replaced by `newer` (no curation; callers curate once).
   * The newer note takes the older one's growth-map area, never its pin: a pin
   * is a person's choice about that note. Notes the older one had marked now
   * point at the newer one.
   */
  async function retireAsReplaced(older: Note, newer: Note, by: string, why: string): Promise<Note> {
    if (older.inCore) await changeMemory(older.companyId, older.target as MemoryTarget, [{ action: "remove", old_text: older.text }], { by: "replaced" });
    const now = new Date();
    const [retired] = await db
      .update(notes)
      .set({ status: "retired", inCore: false, pinned: false, updatedAt: now, replacedBy: by, replacedByNoteId: newer.id, replacedAt: now, replacedReason: why, ...NOT_STALE })
      .where(eq(notes.id, older.id))
      .returning();
    if (older.area && !newer.area) await db.update(notes).set({ area: older.area }).where(eq(notes.id, newer.id));
    await db.update(notes).set({ staleNoteId: newer.id }).where(eq(notes.staleNoteId, older.id));
    return retired!;
  }

  /**
   * A newer note takes an older one's place (an approved card, or evidence in the
   * turn): the older is retired, never deleted, with who replaced it, when and why.
   */
  async function supersede(companyId: string, input: { olderId: string; newerId: string; by: string; why: string }): Promise<Note> {
    const found = await get(companyId, input.olderId);
    if (!found || found.status !== "active") throw new NoteError("The note to replace isn't there any more.");
    // The table follows the memory file first, so "loaded" is true of the file as it is now.
    await serialized(`${companyId}:${found.target}`, () => syncFromCore(companyId, found.target as MemoryTarget));
    const [older, newer] = await Promise.all([get(companyId, input.olderId), get(companyId, input.newerId)]);
    if (!older || older.status !== "active") throw new NoteError("The note to replace isn't there any more.");
    if (!newer || newer.status !== "active") throw new NoteError("The note that was to replace it isn't there any more.");
    if (older.id === newer.id || older.target !== newer.target) throw new NoteError("Those two notes can't replace one another.");
    const retired = await retireAsReplaced(older, newer, input.by, safeLine(input.why, REPLACE_WHY_MAX, "a newer note"));
    await curate(companyId, older.target as MemoryTarget, newer.id);
    return retired;
  }

  /**
   * May `input`'s saver replace `older` at once? Its own note: yes. Someone
   * else's only on evidence in the same turn, about that note:
   * - a message the person typed in that chat that backs it (truth.ts
   *   wordsBack: about what both notes say, or stating the newer figure); from
   *   an agent's chat, never for a person's call (their note, a pinned note, a rule);
   * - a change recorded in that turn about what the older note says, never
   *   for a person's call.
   * A card a person answered is no evidence: tethr wrote its words.
   */
  function replaceBasis(older: Note, input: SaveInput): string | null {
    const evidence = input.evidence ?? NO_EVIDENCE;
    if (older.savedBy === (input.agentTag ?? input.by)) return "its own newer note";
    const theirs = personsCall(older);
    // Words are about what they say, not who said them (truth.ts wordsBack): a person's call is backed only by an admin or its saver typing it (R7).
    const typedByWhoMay = !theirs || mayChangeAtOnce(older, evidence.typedBy);
    if (evidence.said !== null && !(input.agentTag && theirs) && typedByWhoMay && wordsBack(evidence.said, older.text, input.text)) return "in a turn a person started in that chat";
    if (!theirs && evidence.changes.some((c) => aboutChange(older, c))) return "a change was recorded in that turn";
    return null;
  }

  /** Would loading `note` put the always-loaded set over the mark where curation moves notes out? */
  function crowds(companyId: string, target: MemoryTarget, note: Note): boolean {
    const store = memorySnapshot(companyId).stores[target];
    const adding = note.inCore ? 0 : note.text.length + ENTRY_DELIMITER.length;
    return store.used + adding > store.limit * CORE_HIGH;
  }

  /**
   * Save a note. Never refused for space, and never dropped: a near-duplicate
   * updates the note already there when the saver may change it, and an agent's
   * near-duplicate of someone else's note is kept as its own note. With
   * `replaces` (or such a near-duplicate) the older note is retired at once on
   * evidence, else it is marked and, when replacing was asked for, waits for a
   * person. Older notes stating a different figure for the same thing are marked;
   * when the always-loaded set is full and the turn holds the evidence, a loaded
   * one makes way (retired as replaced) instead of both being kept.
   */
  async function add(companyId: string, input: SaveInput): Promise<SaveResult> {
    const text = oneLine(input.text).trim();
    const refused = noteRefusal(text);
    if (refused) throw new NoteError(refused);
    // Notes that reached the memory file another way are in the table first, so they count as duplicates.
    await serialized(`${companyId}:${input.target}`, () => syncFromCore(companyId, input.target));
    const about = input.memberId ?? null;
    const named = input.replaces?.trim() ? await findNamed(companyId, input.target, input.replaces, { memberId: about }) : null;
    if (named && !sameScope(named, { memberId: about })) throw new NoteError("A note about one person and a shared note never take each other's place.");
    // A replacement that would wait for a person is refused whole when no card can be asked for now.
    const refusedCard = named && named.text !== text && !replaceBasis(named, { ...input, text }) && input.cardRefusal ? await input.cardRefusal(named, text) : null;
    if (refusedCard) throw new NoteError(refusedCard);
    const similar = await search(companyId, text, { target: input.target, limit: 8, includeCore: true, view: { memberId: about } });
    // A person's own note and a shared one never stand in for each other.
    const twin = similar.find((n) => n.id !== named?.id && (n.memberId ?? null) === about && (n.text === text || overlap(n.text, text) >= DUPLICATE_OVERLAP)) ?? null;
    const exact = named?.text === text ? named : twin?.text === text ? twin : null;
    // An agent doesn't overwrite someone else's note with its own wording: its note is kept beside it.
    const mine = twin && !(input.agentTag && twin.savedBy !== input.agentTag);

    let outcome: SaveOutcome;
    let noteId: string;
    if (exact) {
      outcome = "unchanged";
      noteId = exact.id;
    } else if (twin && mine) {
      outcome = "updated";
      noteId = twin.id;
      await db.update(notes).set({ text, savedBy: input.by, ...(input.area ? { area: input.area } : {}), updatedAt: new Date(), ...NOT_STALE }).where(eq(notes.id, twin.id));
      if (twin.inCore) await changeMemory(companyId, input.target, [{ action: "patch", old_text: twin.text, content: text }], { by: input.by }).catch(logFailure("patching a loaded note", { companyId }));
    } else {
      outcome = twin ? "beside" : "saved";
      const [row] = await db
        .insert(notes)
        .values({
          companyId,
          target: input.target,
          text,
          area: input.area ?? null,
          savedBy: input.by,
          threadId: input.threadId ?? null,
          runId: input.runId ?? null,
          memberId: about,
        })
        .returning();
      noteId = row!.id;
    }
    const saved = (await get(companyId, noteId))!;

    // The older note this one updates: the one named, else someone else's near-identical note.
    const older = named && named.id !== saved.id ? named : outcome === "beside" ? twin : null;
    const replaced: Note[] = [];
    let needsApproval: SaveResult["needsApproval"] = null;
    let besideOf: Note | null = null;
    if (older) {
      const basis = replaceBasis(older, { ...input, text });
      const given = input.why ? safeLine(input.why, REPLACE_WHY_MAX, "") : "";
      const why = [basis ?? "approved on a card", given].filter(Boolean).join("; ");
      if (basis) {
        replaced.push(await retireAsReplaced(older, saved, input.by, why));
      } else if (named) {
        // Asking changes nothing until a person says yes (security audit C3): the older note is
        // marked only as any newer note would mark it, for a different figure about the same thing.
        const marked = conflictingFigure(older, saved)
          ? (await markStale([older], { since: new Date(), reason: `${input.by} saved a newer note with a different figure`, noteId: saved.id })).length > 0
          : false;
        needsApproval = { older, why, marked };
      } else if (!(input.agentTag && personsCall(older))) {
        await markStale([older], { since: new Date(), reason: `${input.by} saved a newer version of this note`, noteId: saved.id });
        besideOf = older;
      }
    }
    const outdated = outcome === "unchanged" ? [] : await flagOlder(companyId, saved, [older?.id]);
    // Memory is full: a loaded note with the older figure makes way when this turn holds the
    // evidence to replace it. Without it, both stay loaded and the older one keeps its mark.
    const crowded = outdated.some((n) => n.inCore) && crowds(companyId, input.target, saved);
    const flagged: Note[] = [];
    for (const n of outdated) {
      const basis = crowded && n.inCore ? replaceBasis(n, { ...input, text }) : null;
      if (basis) replaced.push(await retireAsReplaced(n, saved, input.by, `${basis}; it states the newer figure`));
      else flagged.push(n);
    }
    await curate(companyId, input.target, saved.id);
    return { note: (await get(companyId, saved.id))!, outcome, duplicate: outcome === "unchanged" || outcome === "updated", replaced, needsApproval, besideOf, flagged };
  }

  async function get(companyId: string, id: string): Promise<Note | null> {
    const [row] = await db.select().from(notes).where(and(eq(notes.companyId, companyId), eq(notes.id, id)));
    return row ?? null;
  }

  /**
   * Change a note. By id, `text` replaces it. By `oldText` (the memory tool, as
   * in Hermes): `text` replaces that part of the one note containing it, or the
   * whole note when `oldText` is all of it.
   */
  async function patch(
    companyId: string,
    input: { target: MemoryTarget; oldText?: string; id?: string; text: string; by: string; area?: string | null; agentTag?: string | null; view?: NoteView; atOnce?: (note: Note) => boolean },
  ): Promise<Note> {
    if (!input.id) await serialized(`${companyId}:${input.target}`, () => syncFromCore(companyId, input.target));
    const note = input.id ? await get(companyId, input.id) : await find(companyId, input.target, input.oldText ?? "", input.view);
    if (!note || note.status !== "active") throw new NoteError("That note isn't there any more.");
    mayChange(note, input.agentTag);
    if (input.atOnce && !input.atOnce(note)) throw new NoteNeedsAdmin(note);
    const text = input.id ? oneLine(input.text).trim() : patchedText(note, input.oldText, input.text);
    const refused = noteRefusal(text);
    if (refused) throw new NoteError(refused);
    await db
      .update(notes)
      .set({ text, savedBy: input.by, ...(input.area !== undefined ? { area: input.area } : {}), updatedAt: new Date(), ...NOT_STALE })
      .where(eq(notes.id, note.id));
    if (note.inCore) {
      await changeMemory(companyId, note.target as MemoryTarget, [{ action: "patch", old_text: note.text, content: text }], {
        by: input.by,
        ...(input.area ? { area: input.area } : {}),
      });
    }
    await flagOlder(companyId, (await get(companyId, note.id))!, []);
    await curate(companyId, note.target as MemoryTarget, note.id);
    return (await get(companyId, note.id))!;
  }

  /** A note that's gone (removed or retired) no longer says anything about the notes it had marked. */
  async function clearMarksFrom(noteId: string): Promise<void> {
    await db.update(notes).set(NOT_STALE).where(eq(notes.staleNoteId, noteId));
  }

  /** Remove a note for good (a person or tethr asked to; curation never deletes). */
  async function remove(companyId: string, input: { target: MemoryTarget; oldText?: string; id?: string; agentTag?: string | null; view?: NoteView; atOnce?: (note: Note) => boolean }): Promise<Note> {
    if (!input.id) await serialized(`${companyId}:${input.target}`, () => syncFromCore(companyId, input.target));
    const note = input.id ? await get(companyId, input.id) : await find(companyId, input.target, input.oldText ?? "", input.view);
    if (!note) throw new NoteError("That note isn't there any more.");
    mayChange(note, input.agentTag);
    if (input.atOnce && !input.atOnce(note)) throw new NoteNeedsAdmin(note);
    if (note.inCore) await changeMemory(companyId, note.target as MemoryTarget, [{ action: "remove", old_text: note.text }], { by: "removed" });
    await clearMarksFrom(note.id);
    await db.delete(notes).where(eq(notes.id, note.id));
    await curate(companyId, note.target as MemoryTarget);
    return note;
  }

  /** Keep a note in every turn (or let curation decide again). */
  async function pin(companyId: string, id: string, pinned: boolean): Promise<Note> {
    const note = await get(companyId, id);
    if (!note || note.status !== "active") throw new NoteError("That note isn't there any more.");
    if (pinned && note.memberId) throw new NoteError("A note about one person comes with their own turns only, so it can't be kept in every turn.");
    await db.update(notes).set({ pinned }).where(eq(notes.id, id));
    await curate(companyId, note.target as MemoryTarget, pinned ? id : undefined);
    return (await get(companyId, id))!;
  }

  /** No longer current: out of every turn and out of what turns are given, still searchable. */
  async function retire(companyId: string, id: string): Promise<Note> {
    const note = await get(companyId, id);
    if (!note) throw new NoteError("That note isn't there any more.");
    if (note.inCore) await changeMemory(companyId, note.target as MemoryTarget, [{ action: "remove", old_text: note.text }], { by: "retired" });
    await db.update(notes).set({ status: "retired", inCore: false, pinned: false, updatedAt: new Date(), ...NOT_STALE }).where(eq(notes.id, id));
    await clearMarksFrom(id);
    await curate(companyId, note.target as MemoryTarget);
    return (await get(companyId, id))!;
  }

  /** Notes matching `query`, best first (Postgres full-text search, any of its words; a substring when that finds nothing). */
  async function search(
    companyId: string,
    query: string,
    opts: { target?: MemoryTarget; limit?: number; includeCore?: boolean; includeRetired?: boolean; minShared?: number; view?: NoteView } = {},
  ): Promise<Array<Note & { shared: number }>> {
    const limit = Math.min(Math.max(opts.limit ?? 10, 1), 100);
    const mine = opts.view?.memberId;
    const filters = [
      sql`n.company_id = ${companyId}`,
      ...(opts.view?.all ? [] : [mine ? sql`(n.member_id is null or n.member_id = ${mine})` : sql`n.member_id is null`]),
      ...(opts.target ? [sql`n.target = ${opts.target}`] : []),
      ...(opts.includeRetired ? [] : [sql`n.status = 'active'`]),
      ...(opts.includeCore === false ? [sql`n.in_core = false`] : []),
    ];
    // Any of the query's words (stemmed, stop words dropped), ranked by how many a note shares.
    const rows = (await db.execute(sql`
      with q as (select tsvector_to_array(to_tsvector('english', ${query})) as lex),
           t as (select q.lex, (select string_agg(quote_literal(l), ' | ') from unnest(q.lex) l)::tsquery as tq from q)
      select n.id,
             (select count(*)::int from unnest(tsvector_to_array(n.search)) w where w = any(t.lex)) as shared,
             ts_rank(n.search, t.tq) as rank
      from tethr_memory_notes n, t
      where ${sql.join(filters, sql` and `)}
        and cardinality(t.lex) > 0
        and n.search @@ t.tq
      order by shared desc, rank desc, n.updated_at desc
      limit ${limit}
    `)) as unknown as Array<{ id: string; shared: number }> | { rows: Array<{ id: string; shared: number }> };
    const hits = (Array.isArray(rows) ? rows : rows.rows).filter((r) => Number(r.shared) >= (opts.minShared ?? 1));
    if (hits.length) {
      const found = await db.select().from(notes).where(and(eq(notes.companyId, companyId), sql`${notes.id} in (${sql.join(hits.map((h) => sql`${h.id}`), sql`, `)})`));
      const byId = new Map(found.map((f) => [f.id, f]));
      return hits.map((h) => ({ ...byId.get(h.id)!, shared: Number(h.shared) })).filter((n) => n.id);
    }
    const words = query.trim();
    if (words.length < 3 || words.length > 120) return [];
    const loose = await db
      .select()
      .from(notes)
      .where(
        and(
          eq(notes.companyId, companyId),
          ...(opts.target ? [eq(notes.target, opts.target)] : []),
          ...(opts.includeRetired ? [] : [eq(notes.status, "active")]),
          ...(opts.includeCore === false ? [eq(notes.inCore, false)] : []),
          ...seenIn(opts.view),
          ilike(notes.text, `%${words.replace(/[\\%_]/g, (c) => `\\${c}`)}%`),
        ),
      )
      .orderBy(desc(notes.updatedAt))
      .limit(limit);
    return loose.map((n) => ({ ...n, shared: 1 }));
  }

  /**
   * The notes a turn should see beside the always-loaded set: the best matches
   * for its message that aren't loaded already, up to TURN_NOTES and about
   * TURN_NOTE_CHARS. A long message needs two shared words, so one common word
   * doesn't pull in an unrelated note. Each one shown counts as recalled.
   */
  async function relevantForTurn(companyId: string, message: string): Promise<Note[]> {
    const text = message.slice(0, 2000);
    if (text.trim().length < 3) return [];
    const words = new Set(text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
    const hits = await search(companyId, text, { includeCore: false, limit: 20, minShared: words.size >= 6 ? 2 : 1 });
    const picked = pickForTurn(hits);
    if (picked.length) await markRecalled(companyId, picked);
    return picked;
  }

  /** Count a recall; a lasting note recalled often enough comes back into every turn. */
  async function markRecalled(companyId: string, picked: Note[]): Promise<void> {
    for (const n of picked) {
      await db
        .update(notes)
        .set({ recallCount: sql`${notes.recallCount} + 1`, lastRecalledAt: new Date() })
        .where(eq(notes.id, n.id));
    }
    const earned = picked.filter((n) => n.recallCount + 1 >= PROMOTE_AFTER_RECALLS && !isStatusLike(n.text));
    for (const target of new Set(earned.map((n) => n.target as MemoryTarget))) {
      void curate(companyId, target).catch(logFailure("curating memory after a recall", { companyId }));
    }
  }

  /**
   * A person's own notes, for their own turn: every one of them (they are about
   * how this person works, so they always apply), newest first, within a bound.
   */
  async function personalFor(companyId: string, memberId: string): Promise<Note[]> {
    const rows = await db
      .select()
      .from(notes)
      .where(and(eq(notes.companyId, companyId), eq(notes.memberId, memberId), eq(notes.status, "active")))
      .orderBy(desc(notes.updatedAt))
      .limit(PERSONAL_NOTES);
    const picked: Note[] = [];
    let used = 0;
    for (const row of rows) {
      if (picked.length && used + row.text.length > PERSONAL_NOTE_CHARS) continue;
      picked.push(row);
      used += row.text.length;
    }
    return picked;
  }

  /**
   * Say who a note is about (an admin's "is about" control), or that it is shared
   * again. A note that becomes one person's leaves the always-loaded set at once.
   */
  async function setMember(companyId: string, id: string, memberId: string | null): Promise<Note> {
    const note = await get(companyId, id);
    if (!note) throw new NoteError("That note isn't there any more.");
    if (memberId && note.inCore) await changeMemory(companyId, note.target as MemoryTarget, [{ action: "remove", old_text: note.text }], { by: "personal" });
    await db
      .update(notes)
      .set({ memberId, ...(memberId ? { inCore: false, pinned: false } : {}), updatedAt: new Date() })
      .where(eq(notes.id, id));
    await curate(companyId, note.target as MemoryTarget);
    return (await get(companyId, id))!;
  }

  /** A page of notes for the Memory page. */
  async function list(
    companyId: string,
    opts: { target?: MemoryTarget; where?: "core" | "kept" | "retired" | "all"; limit?: number; offset?: number; view?: NoteView } = {},
  ): Promise<Note[]> {
    const where = opts.where ?? "all";
    return db
      .select()
      .from(notes)
      .where(
        and(
          eq(notes.companyId, companyId),
          ...seenIn(opts.view),
          ...(opts.target ? [eq(notes.target, opts.target)] : []),
          ...(where === "core" ? [eq(notes.inCore, true), eq(notes.status, "active")] : []),
          ...(where === "kept" ? [eq(notes.inCore, false), eq(notes.status, "active")] : []),
          ...(where === "retired" ? [eq(notes.status, "retired")] : []),
        ),
      )
      .orderBy(desc(notes.pinned), desc(notes.updatedAt), asc(notes.id))
      .limit(Math.min(Math.max(opts.limit ?? 50, 1), 200))
      .offset(Math.max(opts.offset ?? 0, 0));
  }

  async function counts(companyId: string, view?: NoteView): Promise<{ core: number; kept: number; retired: number }> {
    const rows = await db
      .select({ inCore: notes.inCore, status: notes.status, n: sql<number>`count(*)::int` })
      .from(notes)
      .where(and(eq(notes.companyId, companyId), ...seenIn(view)))
      .groupBy(notes.inCore, notes.status);
    const sum = (f: (r: (typeof rows)[number]) => boolean) => rows.filter(f).reduce((a, r) => a + Number(r.n), 0);
    return { core: sum((r) => r.status === "active" && r.inCore), kept: sum((r) => r.status === "active" && !r.inCore), retired: sum((r) => r.status === "retired") };
  }

  /** Boot: bring today's always-loaded notes into the table and curate (idempotent). */
  async function importAndCurate(companyId: string): Promise<void> {
    for (const target of ["company", "people"] as const) await curate(companyId, target);
  }

  /**
   * The always-loaded entries with what the table knows about each: who saved it,
   * when it was last saved, and whether it may be out of date. An entry the table
   * doesn't hold yet keeps what the snapshot says. Never fails a turn.
   */
  async function annotate(companyId: string, snapshot: MemorySnapshot): Promise<MemorySnapshot> {
    try {
      const rows = await db.select().from(notes).where(and(eq(notes.companyId, companyId), eq(notes.status, "active"), eq(notes.inCore, true)));
      const known = new Map(rows.map((r) => [`${r.target}:${r.text}`, r]));
      const store = (target: MemoryTarget) => ({
        ...snapshot.stores[target],
        entries: snapshot.stores[target].entries.map((e) => {
          const row = known.get(`${target}:${e.text}`);
          if (!row) return e;
          const stale = staleOf(row);
          return { ...e, savedBy: row.savedBy, savedAt: row.updatedAt.toISOString(), ...(stale ? { stale: { since: stale.since.toISOString(), reason: stale.reason } } : {}) };
        }),
      });
      return { ...snapshot, stores: { company: store("company"), people: store("people") } };
    } catch (err) {
      logFailure("reading what memory knows about its loaded notes", { companyId })(err);
      return snapshot;
    }
  }

  return {
    add,
    get,
    patch,
    remove,
    pin,
    retire,
    confirm,
    supersede,
    flagConflicts,
    sweepConflicts,
    annotate,
    search,
    relevantForTurn,
    personalFor,
    setMember,
    markRecalled,
    list,
    counts,
    curate,
    importAndCurate,
    find,
  };
}

/**
 * What a replacement card carries: a `memory_change` card, like the tidy's, so
 * approving it runs the same apply path (learn/study.ts applyNoteChange).
 */
export interface ReplaceChange {
  action: "replace";
  /** The older note. */
  ids: string[];
  text: null;
  /** The note that takes its place (already saved). */
  newId: string;
  /** Who saved the newer note. */
  by: string;
  why: string;
  /** The chat that asked: it hears once the card is decided. */
  threadId?: string;
  /** The newer note was saved by this request (false: it was already kept). Turned down, a note saved for it is retired. */
  newNote?: boolean;
}

/** An approved replacement card: the older note is retired as replaced, and the chat that asked hears. */
export async function applyReplaceChange(db: Db, companyId: string, change: ReplaceChange): Promise<void> {
  const olderId = change.ids?.[0];
  if (typeof olderId !== "string" || !isUuid(olderId) || typeof change.newId !== "string" || !isUuid(change.newId)) throw new NoteError("That card names no note to replace.");
  const retired = await notesService(db).supersede(companyId, { olderId, newerId: change.newId, by: String(change.by ?? "@tethr"), why: String(change.why ?? "approved on a card") });
  if (typeof change.threadId === "string" && change.threadId) {
    const said = retired.text.length > 80 ? `${retired.text.slice(0, 80)}…` : retired.text;
    await addNote(companyId, change.threadId, `Approved: your newer note took the place of "${said}" in memory. The old note is retired.`).catch(logFailure("telling a chat its note replacement was approved", { companyId }));
  }
}

/**
 * A replacement card turned down (or closed by a comment): the older note stands
 * as it was, without any mark the newer note put on it, and a newer note saved
 * for this request is retired (kept and searchable, out of every turn). The
 * chat that asked hears it, unless a comment closed the card (it hears the
 * comment). A note that's already gone is left as it is.
 */
export async function refuseReplaceChange(db: Db, companyId: string, change: ReplaceChange, opts: { tellChat: boolean }): Promise<void> {
  const olderId = change.ids?.[0];
  if (typeof olderId !== "string" || !isUuid(olderId) || typeof change.newId !== "string" || !isUuid(change.newId)) return;
  const svc = notesService(db);
  const [older, newer] = await Promise.all([svc.get(companyId, olderId), svc.get(companyId, change.newId)]);
  if (older?.staleNoteId === change.newId) await db.update(tethrMemoryNotes).set(NOT_STALE).where(eq(tethrMemoryNotes.id, olderId));
  if (newer?.status === "active" && change.newNote !== false) await svc.retire(companyId, newer.id);
  if (opts.tellChat && typeof change.threadId === "string" && change.threadId && older) {
    const said = older.text.length > 80 ? `${older.text.slice(0, 80)}…` : older.text;
    await addNote(
      companyId,
      change.threadId,
      `Not approved: your newer note did not take the place of "${said}", which stands as it was.${change.newNote !== false ? " Your newer note is retired." : ""} Don't ask again unless someone does.`,
    ).catch(logFailure("telling a chat its note replacement was turned down", { companyId }));
  }
}

/**
 * Mark the notes a recorded change may have made out of date (see ConflictInput
 * and notesService.flagConflicts): the change feed calls this for every change.
 */
export function flagConflicts(db: Db, companyId: string, input: ConflictInput): Promise<Note[]> {
  return notesService(db).flagConflicts(companyId, input);
}

/** Boot: every company's notes into the table, then curated. */
export async function healMemoryNotes(db: Db): Promise<number> {
  const { companies } = await import("@paperclipai/db");
  const rows = await db.select({ id: companies.id }).from(companies);
  for (const { id } of rows) await notesService(db).importAndCurate(id).catch(logFailure("bringing memory into the notes table", { companyId: id }));
  return rows.length;
}

