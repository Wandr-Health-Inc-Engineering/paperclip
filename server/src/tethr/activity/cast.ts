import { and, asc, eq } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrMembers } from "@paperclipai/db";
import { agentNodeId, personNodeId, stationNodeId, TETHR_NODE } from "@paperclipai/shared/tethr-activity";
import * as chats from "../chats.js";
import { teamService, type TeamAgent } from "../team.js";

// Who is on the map (phase 30b): the people, tethr and its agents, and how a
// run, a card or a name in tethr's records maps to one of them.

export type Member = typeof tethrMembers.$inferSelect;

/** Who a step, a card or a change is by: an agent on the team, or tethr itself. */
export type Actor = TeamAgent | null;

export interface Cast {
  companyId: string;
  mainThread: string;
  roster: TeamAgent[];
  /** Active people, oldest first. */
  people: Member[];
  /** Who hears what nobody else is picked for. */
  admin: Member | null;
  agentById(agentId: string | null | undefined): Actor;
  agentByTag(tag: string | null | undefined): Actor;
  agentByThread(threadId: string | null | undefined): Actor;
  /** The person behind a login, as far as tethr can tell (logins aren't tied to profiles yet). */
  personOfUser(userId: string | null | undefined): Member | null;
  personByName(name: string | null | undefined): Member | null;
  /** The person an actor's cards and questions go to: its own person, else the admin. */
  ownerOf(actor: Actor): Member | null;
}

export async function gatherCast(db: Db, companyId: string): Promise<Cast> {
  const [roster, people] = await Promise.all([
    teamService(db).list(companyId),
    db
      .select()
      .from(tethrMembers)
      .where(and(eq(tethrMembers.companyId, companyId), eq(tethrMembers.status, "active")))
      .orderBy(asc(tethrMembers.createdAt)),
  ]);
  const admins = people.filter((p) => p.role === "admin");
  const admin = admins[0] ?? people[0] ?? null;
  const byId = new Map(roster.map((a) => [a.agentId, a]));
  const byTag = new Map(roster.map((a) => [a.tag, a]));
  const byThread = new Map(roster.map((a) => [a.threadId, a]));
  const personById = new Map(people.map((p) => [p.id, p]));
  return {
    companyId,
    mainThread: chats.mainThreadId(companyId),
    roster,
    people,
    admin,
    agentById: (agentId) => (agentId ? (byId.get(agentId) ?? null) : null),
    agentByTag: (tag) => (tag ? (byTag.get(tag) ?? null) : null),
    agentByThread: (threadId) => (threadId ? (byThread.get(threadId) ?? null) : null),
    personOfUser(userId) {
      // A Slack approval is logged as "<name> (Slack)".
      const fromSlack = /^(.{1,80}) \(Slack\)$/.exec(userId ?? "")?.[1];
      if (fromSlack) return people.find((p) => p.name === fromSlack) ?? null;
      const linked = userId ? people.find((p) => p.userId === userId) : undefined;
      if (linked) return linked;
      if (people.length === 1) return people[0]!;
      return admins.length === 1 ? admins[0]! : null;
    },
    personByName: (name) => (name ? (people.find((p) => p.name === name) ?? null) : null),
    ownerOf: (actor) => (actor?.owner ? (personById.get(actor.owner.memberId) ?? admin) : admin),
  };
}

/** An actor's node on the map. */
export const nodeOf = (actor: Actor): string => (actor ? agentNodeId(actor.tag) : TETHR_NODE);
/** An actor's name in a sentence: its tag, or "tethr". */
export const nameOf = (actor: Actor): string => actor?.tag ?? "tethr";
/** A person's node, or the "you" station when tethr can't tell which person it was. */
export const personNode = (person: Member | null): string => (person ? personNodeId(person.id) : stationNodeId("you"));
export const personName = (person: Member | null): string => person?.name ?? "a person on the team";
