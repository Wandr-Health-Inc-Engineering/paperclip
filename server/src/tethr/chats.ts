import type { TethrJobChoice } from "@paperclipai/shared";
import { editStore, lostFor, readStore, storeRef } from "./store-file.js";

// Chat-first Console (phase 17, Mark's model): one ongoing MAIN chat with
// @tethr, plus SIDE chats he opens on purpose for a focused task or side
// project.
//
// - The main chat is a normal routing thread whose threadId is the company id
//   itself. That makes it stable across devices with no storage: a run id can
//   never equal a company id, and routing only ever reads threadId to load the
//   last few turns as context (bounded to 5, trimmed).
// - Side chats are ordinary threads (threadId = the first run's id). Which
//   threads count as side chats is human-owned local config in the instance dir
//   (same pattern as the throttle / overseer roster / drive mounts), so one-off
//   requests from before the chat UI don't flood the list. Removing a side chat
//   only drops it from the list; its runs stay in Activity.

export interface SideChat {
  threadId: string;
  title: string;
  /** ISO timestamp the side chat was opened. */
  createdAt: string;
}

/** Phase 18: the Claude Code session a chat thread resumes. */
export interface ChatSession {
  sessionId: string | null;
  sessionParams: Record<string, unknown> | null;
  lastTurnAt: string;
  /** Rough size of the conversation context after the last turn (input + cached tokens). */
  contextTokens: number;
  /** The persona + skill it was made with (persona.ts instructionsFingerprint). */
  instructions?: string;
  /** Phase 29.1: the model it was made with. A turn on another model starts a
   * fresh session (assistant/model-choice.ts sessionFitsChoice). Missing on
   * sessions saved before this. */
  model?: string;
  /** Phase 32: the brain it was made on ("login:mac", "login:<id>", "key"; assistant/logins.ts
   * brainKey). A turn on another brain starts a fresh session. Missing on sessions saved
   * before this: they were made on this Mac's login. */
  brain?: string;
}

interface CompanyChats {
  sideChats: SideChat[];
  sessions?: Record<string, ChatSession>;
  /** Notes to prepend to a thread's next turn (e.g. "Mark rejected …"). */
  notes?: Record<string, string[]>;
  /** Threads whose session has read connector data (Gmail, Slack, …): from then
   * on, opening web pages needs Mark's approval (it could carry that data out). */
  tainted?: Record<string, string>;
  /** When a person last chose "Start over" on a thread. A new session there gets no
   * recap of the turns before it: they can quote connector data, and starting
   * over clears the taint. */
  restartedAt?: Record<string, string>;
  /** Phase 26.1: which chat a Slack conversation drives, by its Slack source key
   * ("slack:im:D…" for a DM, "slack:C…:<thread ts>" for a channel thread). */
  slackLinks?: Record<string, string>;
  /** Phase 29.1: the model and effort a person picked for one chat (by thread id). */
  choices?: Record<string, TethrJobChoice>;
  /** Cards a person dismissed from the chat (run ids, newest last, at most
   * DISMISSED_KEPT). Kept here, not in the browser, so a card dismissed on the
   * computer is gone on the phone too. */
  dismissedCards?: string[];
}

/** How many dismissed cards are remembered (the chat shows at most 100 runs). */
export const DISMISSED_KEPT = 500;

interface ChatsFile {
  [companyId: string]: CompanyChats;
}

const TITLE_MAX = 60;

export const CHATS_STORE = storeRef("TETHR_CHATS_FILE", "tethr-chats.json");

function readFile(): ChatsFile {
  return readStore<CompanyChats>(CHATS_STORE);
}

/** Serialized read-modify-write of the file (atomic write, mirrored). `fn`
 * mutates the freshly read data and says whether anything changed. Concurrent
 * turns and approvals never drop each other's updates, and a file that can't be
 * read is kept aside and restored, never read as {} (store-file.ts). */
function mutate<T>(fn: (data: ChatsFile) => { value: T; changed: boolean }): Promise<T> {
  return editStore<CompanyChats, T>(CHATS_STORE, fn);
}

/** The main chat's thread id: the company id (see header). */
export function mainThreadId(companyId: string): string {
  return companyId;
}

/** A link into the app's chat that opens on one card (a notification's target). */
export function chatHref(companyId: string, threadId: string, focusRunId?: string | null): string {
  const params = new URLSearchParams();
  if (threadId !== mainThreadId(companyId)) params.set("chat", threadId);
  if (focusRunId) params.set("focus", focusRunId);
  const query = params.toString();
  return query ? `/chat?${query}` : "/chat";
}

/** A short side-chat title from its first message: first line, single-spaced, ≤60 chars. */
export function chatTitle(request: string): string {
  const firstLine = request.split(/\r?\n/).find((l) => l.trim()) ?? "";
  const clean = firstLine.replace(/\s+/g, " ").trim();
  if (!clean) return "Side chat";
  return clean.length > TITLE_MAX ? `${clean.slice(0, TITLE_MAX - 1).trimEnd()}…` : clean;
}

export function listSideChats(companyId: string): SideChat[] {
  return readFile()[companyId]?.sideChats ?? [];
}

export function isSideChat(companyId: string, threadId: string): boolean {
  return listSideChats(companyId).some((c) => c.threadId === threadId);
}

/** Register a thread as a side chat (idempotent: an existing entry is returned as-is). */
export function addSideChat(companyId: string, threadId: string, title: string): Promise<SideChat> {
  return mutate((data) => {
    const list = data[companyId]?.sideChats ?? [];
    const existing = list.find((c) => c.threadId === threadId);
    if (existing) return { value: existing, changed: false };
    const chat: SideChat = { threadId, title: chatTitle(title), createdAt: new Date().toISOString() };
    data[companyId] = { ...(data[companyId] ?? { sideChats: [] }), sideChats: [chat, ...list] };
    return { value: chat, changed: true };
  });
}

// ---- Phase 18: per-thread Claude sessions + next-turn notes ----------------

export function getSession(companyId: string, threadId: string): ChatSession | null {
  return readFile()[companyId]?.sessions?.[threadId] ?? null;
}

export function setSession(companyId: string, threadId: string, session: ChatSession): Promise<void> {
  return mutate((data) => {
    const c = data[companyId] ?? { sideChats: [] };
    data[companyId] = { ...c, sessions: { ...(c.sessions ?? {}), [threadId]: session } };
    return { value: undefined, changed: true };
  });
}

export function clearSession(companyId: string, threadId: string): Promise<void> {
  return mutate((data) => {
    const c = data[companyId];
    if (!c?.sessions?.[threadId]) return { value: undefined, changed: false };
    const { [threadId]: _dropped, ...rest } = c.sessions;
    data[companyId] = { ...c, sessions: rest };
    return { value: undefined, changed: true };
  });
}

export function addNote(companyId: string, threadId: string, note: string): Promise<void> {
  return mutate((data) => {
    const c = data[companyId] ?? { sideChats: [] };
    const notes = c.notes ?? {};
    data[companyId] = { ...c, notes: { ...notes, [threadId]: [...(notes[threadId] ?? []), note] } };
    return { value: undefined, changed: true };
  });
}

/**
 * Add a note of a kind that can pile up while a chat is quiet (the change
 * feed's notes): past `max` waiting notes that start with `startsWith`, the
 * oldest of them makes way. What it said is still in the feed.
 */
export function addNoteKept(companyId: string, threadId: string, note: string, opts: { startsWith: string; max: number }): Promise<void> {
  return mutate((data) => {
    const c = data[companyId] ?? { sideChats: [] };
    const notes = c.notes ?? {};
    const waiting = [...(notes[threadId] ?? [])];
    const sameKind = waiting.filter((n) => n.startsWith(opts.startsWith));
    if (sameKind.length >= opts.max) waiting.splice(waiting.indexOf(sameKind[0]!), 1);
    data[companyId] = { ...c, notes: { ...notes, [threadId]: [...waiting, note] } };
    return { value: undefined, changed: true };
  });
}

/** Read and clear the notes waiting for a thread's next turn. */
export function takeNotes(companyId: string, threadId: string): Promise<string[]> {
  return mutate((data) => {
    const c = data[companyId];
    const list = c?.notes?.[threadId] ?? [];
    if (!list.length || !c) return { value: [], changed: false };
    const { [threadId]: _taken, ...rest } = c.notes ?? {};
    data[companyId] = { ...c, notes: rest };
    return { value: list, changed: true };
  });
}

// ---- Phase 29.1: a chat's own model and effort --------------------------------

/** The model and effort a person picked for this chat, or null when it follows the settings. */
export function getChoice(companyId: string, threadId: string): TethrJobChoice | null {
  return readFile()[companyId]?.choices?.[threadId] ?? null;
}

/** Set this chat's own model and effort; null (or an empty pick) goes back to following the settings. */
export function setChoice(companyId: string, threadId: string, choice: TethrJobChoice | null): Promise<void> {
  return mutate((data) => {
    const c = data[companyId] ?? { sideChats: [] };
    const { [threadId]: before, ...rest } = c.choices ?? {};
    const keep = choice && (choice.model !== undefined || choice.effort !== undefined);
    if (!keep && !before) return { value: undefined, changed: false };
    data[companyId] = { ...c, choices: keep ? { ...rest, [threadId]: choice } : rest };
    return { value: undefined, changed: true };
  });
}

/** The chat a Slack conversation drives, if it has one (phase 26.1). */
export function slackLinkedThread(companyId: string, sourceKey: string): string | null {
  return readFile()[companyId]?.slackLinks?.[sourceKey] ?? null;
}

/** Remember which chat a Slack conversation drives. */
export function linkSlackThread(companyId: string, sourceKey: string, threadId: string): Promise<void> {
  return mutate((data) => {
    const c = data[companyId] ?? { sideChats: [] };
    if (c.slackLinks?.[sourceKey] === threadId) return { value: undefined, changed: false };
    data[companyId] = { ...c, slackLinks: { ...(c.slackLinks ?? {}), [sourceKey]: threadId } };
    return { value: undefined, changed: true };
  });
}

function recordedTaint(companyId: string, threadId: string): boolean {
  return Boolean(readFile()[companyId]?.tainted?.[threadId]);
}

/** The taint record was lost (the file couldn't be read and nothing restored it):
 * a thread counts as tainted unless it was started over since. */
function taintUnknown(companyId: string, threadId: string): boolean {
  const loss = lostFor(CHATS_STORE, companyId);
  if (!loss) return false;
  const restarted = readFile()[companyId]?.restartedAt?.[threadId];
  return !restarted || restarted <= loss.at;
}

/** Has this thread's session read connector data? (See CompanyChats.tainted.)
 * Fails safe: while the record is lost, every thread reads as tainted. */
export function isTainted(companyId: string, threadId: string): boolean {
  return recordedTaint(companyId, threadId) || taintUnknown(companyId, threadId);
}

export function markTainted(companyId: string, threadId: string): Promise<void> {
  if (recordedTaint(companyId, threadId)) return Promise.resolve();
  return mutate((data) => {
    const c = data[companyId] ?? { sideChats: [] };
    if (c.tainted?.[threadId]) return { value: undefined, changed: false };
    data[companyId] = { ...c, tainted: { ...(c.tainted ?? {}), [threadId]: new Date().toISOString() } };
    return { value: undefined, changed: true };
  });
}

/** "Start over" for a thread: a fresh session that hasn't seen connector data. */
/** "Start over" on a thread: drop its Claude session and its taint, and note when,
 * so the next session starts without the old turns (the history stays on screen). */
export function startOver(companyId: string, threadId: string, now = new Date()): Promise<void> {
  return mutate((data) => {
    const c = data[companyId] ?? { sideChats: [] };
    const { [threadId]: _session, ...sessions } = c.sessions ?? {};
    const { [threadId]: _taint, ...tainted } = c.tainted ?? {};
    data[companyId] = { ...c, sessions, tainted, restartedAt: { ...(c.restartedAt ?? {}), [threadId]: now.toISOString() } };
    return { value: undefined, changed: true };
  });
}

/** When the thread was last started over, or null. */
export function restartedAt(companyId: string, threadId: string): Date | null {
  const at = readFile()[companyId]?.restartedAt?.[threadId];
  return at ? new Date(at) : null;
}

export function clearTaint(companyId: string, threadId: string): Promise<void> {
  return mutate((data) => {
    const c = data[companyId];
    if (!c?.tainted?.[threadId]) return { value: undefined, changed: false };
    const { [threadId]: _cleared, ...rest } = c.tainted;
    data[companyId] = { ...c, tainted: rest };
    return { value: undefined, changed: true };
  });
}

/** The cards a person dismissed from the chat. */
export function dismissedCards(companyId: string): Set<string> {
  return new Set(readFile()[companyId]?.dismissedCards ?? []);
}

/** Dismiss a card from the chat, or bring it back. Its run is untouched. */
export function setCardDismissed(companyId: string, runId: string, dismissed: boolean): Promise<boolean> {
  return mutate((data) => {
    const c = data[companyId] ?? { sideChats: [] };
    const list = c.dismissedCards ?? [];
    const has = list.includes(runId);
    if (has === dismissed) return { value: dismissed, changed: false };
    const next = dismissed ? [...list, runId].slice(-DISMISSED_KEPT) : list.filter((id) => id !== runId);
    data[companyId] = { ...c, dismissedCards: next };
    return { value: dismissed, changed: true };
  });
}

/** Drop a side chat from the list. Its runs are untouched. */
export function removeSideChat(companyId: string, threadId: string): Promise<boolean> {
  return mutate((data) => {
    const list = data[companyId]?.sideChats ?? [];
    const next = list.filter((c) => c.threadId !== threadId);
    if (next.length === list.length) return { value: false, changed: false };
    data[companyId] = { ...(data[companyId] ?? { sideChats: [] }), sideChats: next };
    return { value: true, changed: true };
  });
}

/** Hand a thread's session, notes and taint over to another thread, and drop
 * `from` from the side-chat list. Only fills in what `to` doesn't have yet, so
 * it never overwrites the target's own state. Used to fold the old goals
 * interview side chat into an empty main chat. */
export function moveThreadState(companyId: string, from: string, to: string): Promise<void> {
  return mutate((data) => {
    const c = data[companyId];
    if (!c) return { value: undefined, changed: false };
    const sessions = { ...(c.sessions ?? {}) };
    const notes = { ...(c.notes ?? {}) };
    const tainted = { ...(c.tainted ?? {}) };
    const restarted = { ...(c.restartedAt ?? {}) };
    const choices = { ...(c.choices ?? {}) };
    if (choices[from] && !choices[to]) choices[to] = choices[from];
    delete choices[from];
    if (sessions[from] && !sessions[to]) sessions[to] = sessions[from];
    if (notes[from]?.length) notes[to] = [...(notes[to] ?? []), ...notes[from]];
    if (tainted[from] && !tainted[to]) tainted[to] = tainted[from];
    if (restarted[from] && !restarted[to]) restarted[to] = restarted[from];
    delete sessions[from];
    delete notes[from];
    delete tainted[from];
    delete restarted[from];
    data[companyId] = { ...c, sideChats: c.sideChats.filter((s) => s.threadId !== from), sessions, notes, tainted, restartedAt: restarted, choices };
    return { value: undefined, changed: true };
  });
}
