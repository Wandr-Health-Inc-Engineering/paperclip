import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrMembers, tethrRouteRuns } from "@paperclipai/db";
import { isTethrPersonTurn } from "@paperclipai/shared";
import * as chats from "./chats.js";
import { stableThreadId } from "./ids.js";
import { personTurnSql } from "./person-turns.js";
import type { Who } from "./rights.js";
import { teamService } from "./team.js";
import { pinMacOwner } from "./assistant/logins.js";

// Whose chat is it (phase 33). Every chat belongs to someone:
// - each person has their own ongoing chat with tethr. The first admin keeps the
//   company's original one (thread id = the company id) with its history; everyone
//   else's is stableThreadId("member:<id>");
// - a side chat belongs to whoever opened it, and is theirs alone unless they
//   share it with the team. Chats from before chats had owners are the first admin's;
// - an agent's chat is open to the person it answers to and to admins;
// - the Operations and Ideas chats (tethr's own scheduled work) are the admins'.
// An admin gets no key to another person's own chat: they decide cards from Needs
// you, where the card shows and the conversation doesn't.
//
// `chatAccess` is pure; the routes ask it for every read and every change, and
// nothing else decides. Reading a chat by its id never skips it.

export type ChatKind = "main" | "side" | "agent" | "system" | "removed" | "unlisted";

export interface ChatAccess {
  kind: ChatKind;
  /** Whose it is: a main or side chat's owner, an agent's person. Null for tethr's own chats. */
  ownerMemberId: string | null;
  shared: boolean;
  /** For an agent's chat. */
  agentTag: string | null;
  /** See its turns. */
  read: boolean;
  /** Send a message, attach a file, stop a turn. */
  write: boolean;
  /** Start it over, take it off the list, share it, pick its model. */
  manage: boolean;
}

export interface ChatWorld {
  companyId: string;
  /** The first admin now: an admin with no row on the team stands in for them. */
  firstAdminId: string | null;
  /**
   * Who holds the company's original chat and every chat from before chats had owners:
   * the first admin when it was first used, kept when the admins change (security re-review
   * R6). Left out, the first admin now.
   */
  originalOwnerId?: string | null;
  /** Each person's own main chat: thread id → their tethr_members id. */
  mains: Map<string, string>;
  side: Map<string, { ownerMemberId: string | null; shared: boolean }>;
  /** Side chats taken off the list: thread id → whose it was (null: the first admin's). */
  removed: Map<string, string | null>;
  agents: Map<string, { tag: string; ownerMemberId: string | null }>;
  /** tethr's own chats (Operations, Ideas). */
  system: Set<string>;
  /** For threads tethr has no record of: the person whose message started each. */
  starters?: Map<string, string>;
}

interface Seat {
  admin: boolean;
  /** Admin or member: may do the everyday work. */
  onTeam: boolean;
  /** Has a place tethr can tie chats to (a row on the team, or the admin role). */
  known: boolean;
  owns: (ownerMemberId: string | null) => boolean;
}

/**
 * Where this person sits. An admin with no row on the team stands in for the
 * first admin: a single-user install before setup named anyone, or the sign-in
 * that runs the instance and was never placed.
 */
function seatOf(world: ChatWorld, who: Who): Seat {
  const admin = who.role === "admin";
  const standsIn = admin && !who.memberId;
  return {
    admin,
    onTeam: admin || who.role === "member",
    known: admin || !!who.memberId,
    owns: (ownerMemberId) => (standsIn ? ownerMemberId === world.firstAdminId : !!who.memberId && who.memberId === ownerMemberId),
  };
}

/** Who holds the company's original chat (and the chats from before owners). */
const originalOf = (world: Pick<ChatWorld, "firstAdminId" | "originalOwnerId">): string | null => (world.originalOwnerId !== undefined ? world.originalOwnerId : world.firstAdminId);

/** The thread id of a person's own main chat. */
export function mainThreadOf(world: Pick<ChatWorld, "companyId" | "firstAdminId" | "originalOwnerId">, memberId: string | null): string {
  if (!memberId || memberId === originalOf(world)) return chats.mainThreadId(world.companyId);
  return stableThreadId(`member:${memberId}`, world.companyId);
}

function ownersChat(kind: ChatKind, ownerMemberId: string | null, seat: Seat, shared = false): ChatAccess {
  const mine = seat.owns(ownerMemberId);
  return {
    kind,
    ownerMemberId,
    shared,
    agentTag: null,
    read: mine || (shared && seat.known),
    write: (mine || shared) && seat.onTeam,
    manage: mine && seat.onTeam,
  };
}

/** What this person may do in this chat. */
export function chatAccess(world: ChatWorld, who: Who, threadId: string): ChatAccess {
  const seat = seatOf(world, who);
  const agent = world.agents.get(threadId);
  if (agent) {
    const open = seat.admin || seat.owns(agent.ownerMemberId);
    return { kind: "agent", ownerMemberId: agent.ownerMemberId, shared: false, agentTag: agent.tag, read: open && seat.known, write: open && seat.onTeam, manage: open && seat.onTeam };
  }
  if (world.system.has(threadId)) {
    return { kind: "system", ownerMemberId: null, shared: false, agentTag: null, read: seat.admin, write: seat.admin, manage: seat.admin };
  }
  const original = originalOf(world);
  if (threadId === chats.mainThreadId(world.companyId)) return ownersChat("main", original, seat);
  const mainOf = world.mains.get(threadId);
  if (mainOf) return ownersChat("main", mainOf, seat);
  const side = world.side.get(threadId);
  if (side) return ownersChat("side", side.ownerMemberId ?? original, seat, side.shared);
  if (world.removed.has(threadId)) return ownersChat("removed", world.removed.get(threadId) ?? original, seat);
  // A thread tethr has no record of (a one-off request from before the chat list):
  // whoever's message started it, else the original chat's holder.
  return ownersChat("unlisted", world.starters?.get(threadId) ?? original, seat);
}

/**
 * Is this chat the person's own (security re-review R4): their main chat, a side chat
 * they opened (shared or not), or the chat of an agent that answers to them. tethr's
 * own chats count as the first admin's (as in turnPerson), and an admin with no row on
 * the team stands in for the first admin: a team of one owns every chat, as before.
 */
export function ownsChat(world: ChatWorld, who: Who, threadId: string): boolean {
  const chat = chatAccess(world, who, threadId);
  return seatOf(world, who).owns(chat.kind === "system" ? world.firstAdminId : chat.ownerMemberId);
}

/** A card answered by someone whose chat it isn't, as the turn tethr starts there: who answered, and their words as theirs. */
export function answeredByText(name: string, text: string): string {
  return `${name} answered a card in this chat from Needs you. What they sent follows; the words are ${name}'s, not this chat's owner's or tethr's:\n${text}`;
}

/** tethr's own chats: its scheduled work (Operations) and the watcher's idea checks (Ideas). */
export function systemThreads(companyId: string): string[] {
  return [stableThreadId("operations", companyId), stableThreadId("ideas", companyId)];
}

export interface ListedChat {
  threadId: string;
  title: string;
  createdAt: string;
  /** Opened by the person looking (or theirs as the first admin). */
  mine: boolean;
  shared: boolean;
  /** One of tethr's own chats, shown to admins. */
  system: boolean;
  owner: { memberId: string; name: string } | null;
}

export function ownChatsService(db: Db) {
  const team = teamService(db);

  async function people(companyId: string) {
    return db
      .select({ id: tethrMembers.id, name: tethrMembers.name, role: tethrMembers.role, status: tethrMembers.status })
      .from(tethrMembers)
      .where(eq(tethrMembers.companyId, companyId))
      .orderBy(asc(tethrMembers.createdAt));
  }

  /** Who started each thread that isn't on any list: the sender of its first message from a person. */
  async function startersOf(companyId: string, w: ChatWorld, threadIds: string[]): Promise<Map<string, string>> {
    const unknown = threadIds.filter(
      (id) => id !== chats.mainThreadId(companyId) && !w.agents.has(id) && !w.system.has(id) && !w.mains.has(id) && !w.side.has(id) && !w.removed.has(id),
    );
    if (!unknown.length) return new Map();
    const rows = await db
      .select({ threadId: tethrRouteRuns.threadId, memberId: tethrRouteRuns.requestedByMemberId })
      .from(tethrRouteRuns)
      .where(and(eq(tethrRouteRuns.companyId, companyId), inArray(tethrRouteRuns.threadId, unknown), personTurnSql(), isNotNull(tethrRouteRuns.requestedByMemberId)))
      .orderBy(asc(tethrRouteRuns.createdAt));
    const starters = new Map<string, string>();
    for (const row of rows) if (row.threadId && row.memberId && !starters.has(row.threadId)) starters.set(row.threadId, row.memberId);
    return starters;
  }

  /** The world, knowing who started each of these threads. */
  async function worldFor(companyId: string, threadIds: string[]) {
    const w = await world(companyId);
    return { ...w, starters: await startersOf(companyId, w, threadIds) };
  }

  /**
   * The company's original chat and this Mac's login belong to whoever was first admin
   * when they were first looked at (security re-review R6). Pinned then, so demoting that
   * admin later moves neither their conversations nor their connectors to the next admin.
   */
  async function originalHolder(companyId: string, firstAdminId: string | null): Promise<string | null> {
    const pinned = chats.recordedMains(companyId)[chats.mainThreadId(companyId)];
    if (pinned || !firstAdminId) return pinned ?? null;
    await chats.recordMainChat(companyId, chats.mainThreadId(companyId), firstAdminId);
    await pinMacOwner(companyId, firstAdminId);
    return firstAdminId;
  }

  /** The first admin now, and who holds the company's original chat. */
  async function baseOf(companyId: string, active: Array<{ id: string; role: string }>) {
    const firstAdminId = active.find((m) => m.role === "admin")?.id ?? null;
    return { companyId, firstAdminId, originalOwnerId: (await originalHolder(companyId, firstAdminId)) ?? firstAdminId };
  }

  async function world(companyId: string): Promise<ChatWorld & { names: Map<string, string> }> {
    const [members, roster] = await Promise.all([people(companyId), team.list(companyId)]);
    const active = members.filter((m) => m.status === "active");
    const base = await baseOf(companyId, active);
    // A main chat that was used keeps its owner on record, so it stays theirs whatever happens to the team list.
    const mains = new Map<string, string>(Object.entries(chats.recordedMains(companyId)));
    for (const m of active) if (m.id !== base.originalOwnerId) mains.set(mainThreadOf(base, m.id), m.id);
    const removedChats = new Map<string, string | null>();
    for (const chat of chats.listRemovedChats(companyId)) removedChats.set(chat.threadId, chat.ownerMemberId);
    return {
      ...base,
      mains,
      side: new Map(chats.listSideChats(companyId).map((c) => [c.threadId, { ownerMemberId: c.ownerMemberId ?? null, shared: c.shared === true }])),
      removed: removedChats,
      agents: new Map(roster.map((a) => [a.threadId, { tag: a.tag, ownerMemberId: a.owner?.memberId ?? null }])),
      system: new Set(systemThreads(companyId)),
      names: new Map(members.map((m) => [m.id, m.name])),
    };
  }

  /** The person's own main chat, remembered as theirs from now on. Null for a sign-in with no place on the team. */
  async function mainThreadFor(companyId: string, who: Who): Promise<string | null> {
    const w = await world(companyId);
    if (!who.memberId) return who.role === "admin" ? chats.mainThreadId(companyId) : null;
    const threadId = mainThreadOf(w, who.memberId);
    if (threadId !== chats.mainThreadId(companyId)) await chats.recordMainChat(companyId, threadId, who.memberId);
    return threadId;
  }

  return {
    world,
    mainThreadFor,

    async accessFor(companyId: string, who: Who, threadId: string): Promise<ChatAccess> {
      return chatAccess(await worldFor(companyId, [threadId]), who, threadId);
    },

    /** Is this chat the person's own (ownsChat)? */
    async owns(companyId: string, who: Who, threadId: string): Promise<boolean> {
      return ownsChat(await worldFor(companyId, [threadId]), who, threadId);
    },

    /**
     * Is this chat the person's alone (security re-review R4): their main chat, or a side
     * chat of theirs nobody else was let into. Their personal notes come only with their
     * turns there, never into someone else's chat, a shared one or an agent's.
     */
    async privateTo(companyId: string, memberId: string, threadId: string): Promise<boolean> {
      const w = await worldFor(companyId, [threadId]);
      const chat = chatAccess(w, { role: "member", memberId }, threadId);
      // A team of one has nobody a shared chat could reach.
      const sharedWithOthers = chat.shared && w.names.size > 1;
      return chat.kind !== "agent" && chat.kind !== "system" && !sharedWithOthers && chat.ownerMemberId === memberId;
    },

    /** Which of these chats this person may read. */
    async readable(companyId: string, who: Who, threadIds: Array<string | null>): Promise<Set<string>> {
      const ids = [...new Set(threadIds.filter((id): id is string => !!id))];
      const w = await worldFor(companyId, ids);
      return new Set(ids.filter((id) => chatAccess(w, who, id).read));
    },

    /**
     * Where something meant for one person lands: their own main chat. Nobody
     * named, or someone no longer on the team, means the first admin's.
     */
    async mainThreadOfMember(companyId: string, memberId: string | null | undefined): Promise<string> {
      const members = await people(companyId);
      const active = members.filter((m) => m.status === "active");
      const base = await baseOf(companyId, active);
      const person = memberId ? active.find((m) => m.id === memberId) : null;
      if (!person) return chats.mainThreadId(companyId);
      const threadId = mainThreadOf(base, person.id);
      if (threadId !== chats.mainThreadId(companyId)) await chats.recordMainChat(companyId, threadId, person.id);
      return threadId;
    },

    /** Whose own main chat this thread is, by name ("the main chat" for the first admin's), or null. */
    async mainChatOwner(companyId: string, threadId: string): Promise<{ memberId: string | null; name: string | null } | null> {
      const w = await world(companyId);
      const original = originalOf(w);
      if (threadId === chats.mainThreadId(companyId)) return { memberId: original, name: original ? (w.names.get(original) ?? null) : null };
      const memberId = w.mains.get(threadId);
      return memberId ? { memberId, name: w.names.get(memberId) ?? null } : null;
    },

    /** The person each of these chats belongs to: their own main chat or a side chat of theirs. An agent's chat and tethr's own chats belong to nobody. */
    async ownersOf(companyId: string, threadIds: string[]): Promise<Map<string, string>> {
      const ids = [...new Set(threadIds)];
      const w = await worldFor(companyId, ids);
      const owners = new Map<string, string>();
      for (const id of ids) {
        const chat = chatAccess(w, { role: "viewer", memberId: null }, id);
        if (chat.kind !== "agent" && chat.kind !== "system" && chat.ownerMemberId) owners.set(id, chat.ownerMemberId);
      }
      return owners;
    },

    /** What kind of chat this is and whose, for callers that file or label a chat (not an access check). */
    async describe(companyId: string, threadId: string): Promise<{ kind: ChatKind; ownerMemberId: string | null; firstAdminId: string | null; agentTag: string | null }> {
      const w = await worldFor(companyId, [threadId]);
      const { kind, ownerMemberId, agentTag } = chatAccess(w, { role: "viewer", memberId: null }, threadId);
      return { kind, ownerMemberId, firstAdminId: w.firstAdminId, agentTag };
    },

    /**
     * Whose turn this is: the person whose message started it, else (a turn tethr
     * started) the person whose chat it runs in. Null in an agent's chat: that is
     * the agent's work, whoever wrote. `memberId` null means the first admin of a
     * company that has named nobody yet.
     */
    async turnPerson(companyId: string, threadId: string, runId: string | null): Promise<{ memberId: string | null } | null> {
      const w = await worldFor(companyId, [threadId]);
      if (w.agents.has(threadId)) return null;
      const [run] = runId
        ? await db
            .select({ memberId: tethrRouteRuns.requestedByMemberId, sourceKey: tethrRouteRuns.sourceKey })
            .from(tethrRouteRuns)
            .where(and(eq(tethrRouteRuns.id, runId), eq(tethrRouteRuns.companyId, companyId)))
        : [];
      if (run?.memberId) return { memberId: run.memberId };
      // A person's message with nobody on record is the first admin standing in.
      if (run && isTethrPersonTurn(run.sourceKey)) return { memberId: w.firstAdminId };
      if (w.system.has(threadId)) return { memberId: w.firstAdminId };
      return { memberId: chatAccess(w, { role: "viewer", memberId: null }, threadId).ownerMemberId ?? w.firstAdminId };
    },

    /** The side chats this person sees: their own, the ones shared with the team, and (admins) tethr's own. */
    async listFor(companyId: string, who: Who): Promise<ListedChat[]> {
      const w = await world(companyId);
      const seat = seatOf(w, who);
      return chats
        .listSideChats(companyId)
        .filter((c) => chatAccess(w, who, c.threadId).read)
        .map((c) => {
          const system = w.system.has(c.threadId);
          const ownerId = system ? null : (c.ownerMemberId ?? originalOf(w));
          return {
            threadId: c.threadId,
            title: c.title,
            createdAt: c.createdAt,
            mine: !system && seat.owns(ownerId),
            shared: c.shared === true,
            system,
            owner: ownerId && w.names.has(ownerId) ? { memberId: ownerId, name: w.names.get(ownerId)! } : null,
          };
        });
    },
  };
}

export type OwnChatsService = ReturnType<typeof ownChatsService>;
