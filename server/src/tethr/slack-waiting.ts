import crypto from "node:crypto";
import { and, eq, isNotNull } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrAgentProfiles, tethrMembers } from "@paperclipai/db";
import { logger } from "../middleware/logger.js";
import { cardRightsService } from "./card-rights.js";
import { companyStore } from "./company-store.js";
import { whoIsMember, type MemberRow } from "./identity.js";
import { needsYou } from "./needs-you.js";
import type { Who } from "./rights.js";
import { needsPersonReason } from "./screen.js";
import { slackClient, slackReady } from "./slack-client.js";
import { slackCardCode } from "./slack-codes.js";
import { dollars, slackLine, tethrLink } from "./slack-words.js";
import { readStore } from "./store-file.js";
import { MINUTE, SECOND } from "./time.js";
import { onWaitingChanged } from "./waiting-events.js";

// Phase 35: one "waiting on you" message per person on Slack. Mark got a DM per
// approval card, four in one minute, and "@x has a question for you. Answer it
// in tethr" with no question. Now each person on the team with a linked Slack
// account has one living DM listing what waits on them: the cards they may
// decide, the questions put to them, their checklists (the same set Needs you
// shows them, through card-rights.ts).
//
// - Something new that should reach them (a card an agent raised, a question it
//   asked: `waitingChanged(companyId, { loud })`) is batched for about a minute;
//   then their old message is deleted and a fresh one posted, so they are told
//   once per batch and the DM keeps one list, not a trail of them.
// - Anything else (a decision in the app or in Slack, an answer, an item a person
//   made in front of them) edits the message in place, with no new ping.
// - When nothing waits, the message says so in one line. It is kept rather than
//   deleted: the person who tapped the ping sees the list was handled, and the
//   next new item deletes it and posts a fresh list anyway.
// Which message is the living one, per person, is kept in tethr-slack-waiting.json,
// so a restart edits it instead of starting a second list.

/** New items wait this long for others before their person is told. */
export const WAITING_BATCH_MS = MINUTE;
/** A decision or an answer: the list follows shortly after. */
const SETTLE_MS = 3 * SECOND;
/** A safety net: lists still showing something are checked this often. */
const RECONCILE_MS = 5 * MINUTE;
/** At most this many lines; the rest are counted. */
const MAX_LINES = 12;

export const NOTHING_WAITS = "Nothing waits on you in tethr right now.";

interface LivingMessage {
  slackUserId: string;
  /** The DM's conversation id (Slack's update and delete calls want it). */
  channel: string;
  ts: string;
  /** What it lists, by id. */
  ids: string[];
  /** Its text, hashed: an edit only when it changed. */
  hash: string;
  postedAt: string;
  updatedAt: string;
}

interface WaitingState {
  /** By person (tethr_members.id). */
  people?: Record<string, LivingMessage>;
  /** New items not yet told to their person (kept so a restart still tells them). */
  pendingLoud?: string[];
}

export const waitingStore = companyStore<WaitingState>("TETHR_SLACK_WAITING_FILE", "tethr-slack-waiting.json");

// ---- what waits, in plain lines ------------------------------------------------

export interface WaitingItem {
  id: string;
  kind: "card" | "question" | "connection" | "checklist";
  /** Who asks: an agent's tag, or "tethr". */
  from: string;
  /** The card's title, the question, the checklist's title. */
  title: string;
  /** A money card's amount, when the gate read one. */
  amountUsd?: number | null;
  /** A choice question's answers, in order. */
  options?: string[] | null;
  steps?: { total: number; done: number };
  /** Its words hold private details (a person's health, a key): the line doesn't show them. */
  private?: boolean;
}

const asker = (tag: string | null | undefined) => (!tag || tag === "@tethr" ? "tethr" : tag);

/** One line per item: who asks, what, the amount when money, and how to answer it from Slack. */
export function waitingLine(item: WaitingItem): string {
  const code = slackCardCode(item.id);
  const words = item.private ? "something with private details (open it in tethr to read it)" : slackLine(item.title, 160);
  switch (item.kind) {
    case "card": {
      const amount = item.amountUsd ? ` (${dollars(item.amountUsd)})` : "";
      return `• ${item.from}: ${words}${amount} · reply *approve ${code}* or *reject ${code}*`;
    }
    case "question": {
      if (item.private) return `• ${item.from} asks ${words}`;
      const options = item.options ?? [];
      if (!options.length) return `• ${item.from} asks: ${words} · reply *${code} yes* or *${code} no*`;
      const choices = options.map((label, i) => `${i + 1}. ${slackLine(label, 40)}`).join("  ");
      const replies = options.map((_, i) => `*${code} ${i + 1}*`);
      return `• ${item.from} asks: ${words} · ${choices} · reply ${replies.slice(0, -1).join(", ")} or ${replies.at(-1)}`;
    }
    case "connection":
      return `• ${item.from}: ${words} · connect it in tethr, or reply *${code} without* to carry on without it`;
    case "checklist":
      return `• ${item.from === "tethr" ? "tethr's" : `${item.from}'s`} checklist: ${words} (${item.steps?.done ?? 0} of ${item.steps?.total ?? 0} steps done) · tick it off in tethr`;
  }
}

/** The whole message: a heading, a line per item, a link into tethr when it has a public address. */
export function waitingText(items: WaitingItem[]): string {
  if (!items.length) return NOTHING_WAITS;
  const shown = items.slice(0, MAX_LINES);
  const lines = [`*Waiting on you in tethr* (${items.length})`, ...shown.map(waitingLine)];
  if (items.length > shown.length) lines.push(`…and ${items.length - shown.length} more in tethr.`);
  lines.push(tethrLink("/queue", "Open Needs you in tethr") ?? "Reply here with a code, or open Needs you in tethr.");
  return lines.join("\n");
}

async function agentTags(db: Db, companyId: string): Promise<Map<string, string>> {
  const rows = await db.select({ agentId: tethrAgentProfiles.agentId, tag: tethrAgentProfiles.tag }).from(tethrAgentProfiles).where(eq(tethrAgentProfiles.companyId, companyId));
  return new Map(rows.map((r) => [r.agentId, r.tag]));
}

const amountOf = (meta: unknown): number | null => {
  const amount = (meta as { spend?: { amountUsd?: unknown } } | null)?.spend?.amountUsd;
  return typeof amount === "number" && amount > 0 ? amount : null;
};

/** What waits on this person, newest first: what Needs you shows them as theirs. */
export async function waitingFor(db: Db, companyId: string, who: Who): Promise<WaitingItem[]> {
  if (who.role === "viewer") return [];
  const all = await needsYou(db, companyId, who);
  const asks = [...all.questions, ...all.connections, ...all.checklists];
  const mark = await cardRightsService(db).marker(companyId, who, all.approvals, asks);
  const tags = await agentTags(db, companyId);
  const cards: WaitingItem[] = all.approvals
    .map(mark.card)
    .filter((c) => c.yours)
    .map((c) => ({ id: c.id, kind: "card", from: asker(tags.get(c.agentId)), title: c.title, amountUsd: amountOf(c.meta), private: needsPersonReason(c.title) !== null }));
  const questions: WaitingItem[] = all.questions
    .map(mark.ask)
    .filter((q) => q.yours)
    .map((q) => {
      const options = q.options?.map((o) => o.label) ?? null;
      return { id: q.id, kind: "question", from: asker(q.agentTag), title: q.question, options, private: needsPersonReason(`${q.question}\n${(options ?? []).join("\n")}`) !== null };
    });
  const connections: WaitingItem[] = all.connections
    .map(mark.ask)
    .filter((q) => q.yours)
    .map((q) => ({ id: q.id, kind: "connection", from: asker(q.agentTag), title: q.question }));
  const checklists: WaitingItem[] = all.checklists
    .map(mark.ask)
    .filter((c) => c.yours)
    .map((c) => ({ id: c.id, kind: "checklist", from: asker(c.agentTag), title: c.title, steps: { total: c.steps.length, done: c.steps.filter((s) => s.done).length }, private: needsPersonReason(c.title) !== null }));
  return [...cards, ...questions, ...connections, ...checklists];
}

// ---- keeping each person's message current --------------------------------------

const hashOf = (text: string) => crypto.createHash("sha256").update(text).digest("hex").slice(0, 32);

const chains = new Map<string, Promise<unknown>>();
/** New items told by the event hub that the store may not hold yet. */
const loudInMemory = new Map<string, Set<string>>();

async function slackPeople(db: Db, companyId: string): Promise<Array<MemberRow & { slackUserId: string }>> {
  const rows = await db
    .select()
    .from(tethrMembers)
    .where(and(eq(tethrMembers.companyId, companyId), eq(tethrMembers.status, "active"), isNotNull(tethrMembers.slackUserId)));
  return rows.filter((r): r is MemberRow & { slackUserId: string } => !!r.slackUserId?.trim());
}

/** What one refresh did, for tests and the log. */
export interface WaitingRefresh {
  posted: string[];
  edited: string[];
  removed: string[];
}

async function refreshOnce(db: Db, companyId: string, now: Date): Promise<WaitingRefresh> {
  const done: WaitingRefresh = { posted: [], edited: [], removed: [] };
  if (!slackReady()) return done;
  const client = slackClient();
  const stored = waitingStore.get(companyId);
  const fromMemory = loudInMemory.get(companyId) ?? new Set<string>();
  loudInMemory.delete(companyId);
  const loud = new Set([...(stored.pendingLoud ?? []), ...fromMemory]);
  const people = { ...(stored.people ?? {}) };
  const at = now.toISOString();

  for (const member of await slackPeople(db, companyId)) {
    const prior = people[member.id];
    // A Slack account linked anew: the old list goes, a new one starts with the next new item.
    if (prior && prior.slackUserId !== member.slackUserId) {
      await client.remove({ channel: prior.channel, ts: prior.ts }).catch(() => null);
      delete people[member.id];
      done.removed.push(member.id);
    }
    const record = people[member.id] ?? null;
    const items = await waitingFor(db, companyId, await whoIsMember(db, companyId, member)).catch((err) => {
      logger.warn({ err, companyId }, "tethr slack: couldn't read what waits on a person");
      return null;
    });
    if (!items) continue;
    const ids = items.map((i) => i.id);
    const text = waitingText(items);
    const hash = hashOf(text);
    const fresh = ids.some((id) => loud.has(id) && !(record?.ids ?? []).includes(id));
    if (fresh) {
      // Told once per batch: the old list goes, a fresh one is posted (a new message pings, an edit doesn't).
      if (record) await client.remove({ channel: record.channel, ts: record.ts }).catch(() => null);
      const posted = await client.post({ channel: member.slackUserId, text }).catch((err) => ({ ok: false, error: String(err), ts: undefined, channel: undefined }));
      if (posted.ok && posted.ts) {
        people[member.id] = { slackUserId: member.slackUserId, channel: posted.channel ?? member.slackUserId, ts: posted.ts, ids, hash, postedAt: at, updatedAt: at };
        done.posted.push(member.id);
      } else {
        delete people[member.id];
        logger.warn({ companyId, error: (posted as { error?: string }).error }, "tethr slack: couldn't post the waiting list");
      }
      continue;
    }
    // Nothing new for them: the list they have follows what changed, in place.
    if (!record || record.hash === hash) continue;
    const updated = await client.update({ channel: record.channel, ts: record.ts, text }).catch((err) => ({ ok: false, error: String(err) }));
    if (updated.ok) {
      people[member.id] = { ...record, ids, hash, updatedAt: at };
      done.edited.push(member.id);
    } else {
      // Gone (deleted by the person, or too old to edit): the next new item starts a fresh list.
      delete people[member.id];
      done.removed.push(member.id);
    }
  }

  await waitingStore.update(companyId, (s) => ({ ...s, people, pendingLoud: (s.pendingLoud ?? []).filter((id) => !loud.has(id)) }));
  return done;
}

/** Bring every person's waiting list at this company up to date now (one at a time per company). */
export function refreshWaiting(db: Db, companyId: string, now = new Date()): Promise<WaitingRefresh> {
  const previous = chains.get(companyId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(() => refreshOnce(db, companyId, now));
  chains.set(
    companyId,
    next.catch(() => undefined),
  );
  return next;
}

// ---- when to refresh -------------------------------------------------------------

interface Pending {
  timer: NodeJS.Timeout;
  /** A batch of new items (it is never moved earlier by a decision). */
  batch: boolean;
}
const pending = new Map<string, Pending>();
let watching: { db: Db; stop: () => void } | null = null;

function schedule(db: Db, companyId: string, ms: number, batch: boolean): void {
  const current = pending.get(companyId);
  if (current && (current.batch || !batch)) return;
  if (current) clearTimeout(current.timer);
  const timer = setTimeout(() => {
    pending.delete(companyId);
    void refreshWaiting(db, companyId).catch((err) => logger.warn({ err, companyId }, "tethr slack: refreshing the waiting list failed"));
  }, ms);
  timer.unref?.();
  pending.set(companyId, { timer, batch });
}

/**
 * Listen for changes to what waits on people (waiting-events.ts). A new item is
 * kept (memory and the store) and its person told within a batch; any other
 * change edits the lists shortly after. Nothing happens without Slack.
 */
export function watchWaiting(db: Db): void {
  if (watching) {
    watching.db = db;
    return;
  }
  const stop = onWaitingChanged((companyId, change) => {
    if (!watching || !slackReady()) return;
    if (change.loud) {
      const id = change.loud;
      loudInMemory.set(companyId, new Set([...(loudInMemory.get(companyId) ?? []), id]));
      void waitingStore
        .update(companyId, (s) => ({ ...s, pendingLoud: [...new Set([...(s.pendingLoud ?? []), id])].slice(-200) }))
        .catch((err) => logger.warn({ err, companyId }, "tethr slack: couldn't keep a new waiting item"));
      schedule(watching.db, companyId, WAITING_BATCH_MS, true);
    } else {
      schedule(watching.db, companyId, SETTLE_MS, false);
    }
  });
  watching = { db, stop };
}

/** Companies with a list to keep current, or new items not yet told. */
function companiesWithLists(): string[] {
  const all = readStore<WaitingState>(waitingStore.ref);
  return Object.entries(all)
    .filter(([, s]) => (s.pendingLoud?.length ?? 0) > 0 || Object.values(s.people ?? {}).some((m) => m.ids.length > 0))
    .map(([companyId]) => companyId);
}

/**
 * Boot: listen, then bring the lists up to date once (a restart edits the living
 * message, and tells what was new but not yet told), and check them every few
 * minutes in case a change slipped past. Never under tests.
 */
export function startWaitingWatch(db: Db): void {
  if (process.env.VITEST || process.env.NODE_ENV === "test") return;
  watchWaiting(db);
  const sweep = () => {
    if (!slackReady()) return;
    for (const companyId of companiesWithLists()) {
      void refreshWaiting(db, companyId).catch((err) => logger.warn({ err, companyId }, "tethr slack: refreshing the waiting list failed"));
    }
  };
  setTimeout(sweep, 30 * SECOND).unref?.();
  setInterval(sweep, RECONCILE_MS).unref?.();
}

/** Tests only: forget timers, listeners and what was told in memory (a stand-in for a restart). */
export function resetWaitingForTests(): void {
  for (const p of pending.values()) clearTimeout(p.timer);
  pending.clear();
  loudInMemory.clear();
  chains.clear();
  watching?.stop();
  watching = null;
}

/** Tests only: run the refresh a change scheduled now, instead of when its timer fires. */
export function flushWaitingForTests(db: Db, companyId: string): Promise<WaitingRefresh> {
  const p = pending.get(companyId);
  if (p) clearTimeout(p.timer);
  pending.delete(companyId);
  return refreshWaiting(db, companyId);
}

/** Tests only: is a refresh waiting to run for this company, and is it a batch? */
export function pendingWaitingForTests(companyId: string): { batch: boolean } | null {
  const p = pending.get(companyId);
  return p ? { batch: p.batch } : null;
}
