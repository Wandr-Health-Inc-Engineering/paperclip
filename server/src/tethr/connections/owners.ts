import { and, eq } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { issues, tethrRouteRuns } from "@paperclipai/db";
import { isTethrPersonTurn, type TethrModelJob } from "@paperclipai/shared";
import { brainFromKey, getLogin, listLogins, loginOwner, MAC_LOGIN_ID, type Login } from "../assistant/logins.js";
import { firstAdmin, memberById, memberForUserId } from "../identity.js";
import { ownChatsService } from "../own-chats.js";
import { companyEntryFor } from "./company.js";
import { labelOfServer, providerOfServer, splitMcpTool } from "./labels.js";
import { impliedLoansRecorded, isPersonalLabel, labelsOnLogin, lentTo, loanFor, loansOf, recordImpliedLoans, setLoan, taskAskOf } from "./loans.js";

// Connections have an owner (phase 33). tethr's own tools and the connections
// it adds with a company key are the company's. Every other connector in a turn
// comes from the Claude login that turn runs on, so it belongs to that login's
// person (this Mac's login with nobody named is the first admin's). The gate
// asks here, for every call, whether this turn may use it:
// - a person's turn uses a personal connection only when the turn is theirs and
//   runs on their login. A turn tethr started in a person's own chat is theirs;
//   tethr's own chats (Operations) count as the first admin's;
// - an agent uses one only when the login's person lent it to that agent by name;
// - company work uses the company's connection, not a person's, when the company
//   has one of that name.
// A team of one person has nobody to keep apart: every call passes, as before.

/**
 * Boot: record the implied loans of every company (once each). Only a team of exactly
 * one person, its admin, implies them (security re-review R8): one admin among members
 * never does. A company nobody is on yet waits until someone is.
 */
export async function healImpliedLoans(db: Db): Promise<void> {
  const [{ companies, tethrMembers }, { teamService }, { eq }] = await Promise.all([import("@paperclipai/db"), import("../team.js"), import("drizzle-orm")]);
  for (const { id } of await db.select({ id: companies.id }).from(companies)) {
    if (impliedLoansRecorded(id)) continue;
    const people = (await db.select({ role: tethrMembers.role, status: tethrMembers.status }).from(tethrMembers).where(eq(tethrMembers.companyId, id))).filter((p) => p.status === "active");
    if (!people.length) continue;
    // The one person of a team of one is its admin; a sole person who isn't counts as nobody to lend for.
    const onTeam = people.length === 1 && people[0]!.role !== "admin" ? 0 : people.length;
    await recordImpliedLoans(id, await teamService(db).list(id), onTeam);
  }
}

// ---- the gate's person check ----------------------------------------------------------------

/** What the gate knows about the turn a call is made in. */
export interface TurnOf {
  threadId: string;
  runId: string | null;
  /** The brain it runs on ("login:mac", "login:<id>", "key"); left out, this Mac's login. */
  brain?: string;
  /** The kind of work; left out, a person's chat. */
  job?: TethrModelJob;
  /** The agent whose chat this is: its person, and the schedule tethr set for it. */
  agent: AgentOfTurn | null;
}

export interface AgentOfTurn {
  tag: string;
  agentId: string;
  owner?: { memberId: string } | null;
  routineId?: string | null;
  schedule?: { brief: string } | null;
  mission?: string;
}

export interface OwnedConnection {
  label: string;
  /** The login it comes from in this turn. */
  login: Login | null;
  /** The person that login belongs to; null when nobody is named on the team yet. */
  ownerMemberId: string | null;
  ownerName: string | null;
}

const BLOCKED = "Tethr approval gate: blocked.";

async function teamSize(db: Db, companyId: string): Promise<number> {
  return (await ownChatsService(db).world(companyId)).names.size;
}

/**
 * Whose connection a tool call would use, when it is a person's: the login the
 * turn runs on, and that login's person. Null for tethr's own tools, a company
 * connection, and anything that isn't a connector.
 */
export async function personalConnectionOf(db: Db, companyId: string, toolName: string, turn: Pick<TurnOf, "brain">): Promise<OwnedConnection | null> {
  const mcp = splitMcpTool(toolName);
  if (!mcp || providerOfServer(mcp.server) !== "login") return null;
  const brain = brainFromKey(turn.brain) ?? { kind: "login" as const, loginId: MAC_LOGIN_ID };
  const login = brain.kind === "login" ? getLogin(companyId, brain.loginId) : null;
  const admin = await firstAdmin(db, companyId);
  const ownerMemberId = login ? loginOwner(login, admin?.id ?? null) : null;
  const owner = ownerMemberId === admin?.id ? admin : await memberById(db, companyId, ownerMemberId);
  return { label: labelOfServer(mcp.server, mcp.name), login, ownerMemberId, ownerName: owner?.name ?? null };
}

/**
 * Why a turn may not use a person's connection (phase 36: as data, so a card can
 * say whose it is and who can lend it; the gate says it as one line).
 */
export type ConnectionBlock =
  | { kind: "company_work"; label: string }
  | { kind: "on_key"; label: string }
  | { kind: "not_theirs"; label: string; ownerName: string | null; loginId: string }
  | { kind: "not_lent"; label: string; ownerName: string | null; agentTag: string; loginId: string }
  | { kind: "lent_for_other"; label: string; ownerName: string | null; agentTag: string; loginId: string }
  | { kind: "asked_by_other"; label: string; ownerName: string | null; agentTag: string; loginId: string };

const whoseOf = (ownerName: string | null) => (ownerName ? `${ownerName}'s` : "someone else's");
const lenderOf = (ownerName: string | null) => ownerName ?? "its owner";

/** The gate's line for a block, after "Tethr approval gate: blocked." */
export function blockSentence(block: ConnectionBlock): string {
  const { label } = block;
  switch (block.kind) {
    case "company_work":
      return `Company work uses the company's own ${label} connection, not a person's. Use the company's ${label} tools.`;
    case "on_key":
      return `${label} comes from a person's Claude login, and this turn runs on the company key, so it isn't available here.`;
    case "not_theirs":
      return `${label} here is ${whoseOf(block.ownerName)}; only ${block.ownerName ? `${block.ownerName}'s` : "their"} own chats can use it.`;
    case "not_lent":
      return `${label} here is ${whoseOf(block.ownerName)}, and ${lenderOf(block.ownerName)} hasn't lent it to ${block.agentTag}. ${lenderOf(block.ownerName)} can lend it on the Integrations page; until then carry on without it, or call need_connection.`;
    case "lent_for_other":
      return `${lenderOf(block.ownerName)} lent ${label} to ${block.agentTag} for the person it answered to then, and it answers to someone else now. It waits until ${lenderOf(block.ownerName)} lends it again on the Integrations page; carry on without it.`;
    case "asked_by_other":
      return `${label} here is ${whoseOf(block.ownerName)}, lent to ${block.agentTag} for work ${lenderOf(block.ownerName)} or the person it answers to asks for, and this work came from someone else. Carry on without it.`;
  }
}

/**
 * What a person reads about a block: whose it is and who can fix it. `place` names
 * where loans are made: plain words on a card, a link in a chat answer
 * ("[Integrations](/tethr-settings)").
 */
export function blockCardText(block: ConnectionBlock, place = "the Integrations page"): string {
  const { label } = block;
  switch (block.kind) {
    case "not_lent":
      return `${label} here is ${whoseOf(block.ownerName)}, and ${lenderOf(block.ownerName)} hasn't lent it to ${block.agentTag}. ${lenderOf(block.ownerName)} can lend it on ${place}.`;
    case "lent_for_other":
      return `${lenderOf(block.ownerName)} lent ${label} to ${block.agentTag} for the person it answered to then, and it answers to someone else now. ${lenderOf(block.ownerName)} can lend it again on ${place}.`;
    case "asked_by_other":
      return `${label} here is ${whoseOf(block.ownerName)}, lent to ${block.agentTag} for work ${lenderOf(block.ownerName)} or the person it answers to asks for, and this work came from someone else. ${lenderOf(block.ownerName)} or the person ${block.agentTag} answers to can hand it this work from their own chat.`;
    default:
      return blockSentence(block);
  }
}

/**
 * Why this turn may not use the connection this call needs, or null when it may.
 * The hook handler and the tools endpoint both ask (through connectionRefusal),
 * so the decision is the same wherever a call arrives.
 */
export async function connectionBlock(db: Db, companyId: string, toolName: string, turn: TurnOf): Promise<ConnectionBlock | null> {
  const connection = await personalConnectionOf(db, companyId, toolName, turn);
  if (!connection) return null;
  const { label } = connection;
  const companyWork = !!turn.agent || (turn.job !== undefined && turn.job !== "chat");
  // The company has its own connection of this name: its work uses that one.
  if (companyWork && companyEntryFor(label)) return { kind: "company_work", label };
  // One person on the team: there is nobody to keep apart, so nothing changes for them.
  if ((await teamSize(db, companyId)) <= 1) return null;
  if (!connection.login) return { kind: "on_key", label };
  if (turn.agent) return agentBlock(db, companyId, { ...connection, login: connection.login }, turn.agent, turn);
  const person = await ownChatsService(db).turnPerson(companyId, turn.threadId, turn.runId);
  if (person && person.memberId === connection.ownerMemberId) return null;
  return { kind: "not_theirs", label, ownerName: connection.ownerName, loginId: connection.login.id };
}

/**
 * Why this turn may not use the connection this call needs, in one plain line,
 * or null when it may.
 */
export async function connectionRefusal(db: Db, companyId: string, toolName: string, turn: TurnOf): Promise<string | null> {
  const block = await connectionBlock(db, companyId, toolName, turn);
  return block ? `${BLOCKED} ${blockSentence(block)}` : null;
}

/**
 * An agent uses a person's connection only on loan (security re-review R1, R3):
 * lent to it by name, for the person it answers to now, and for work its lender
 * or that person asked for. A task someone else handed it, or a message from
 * anyone else in its chat (an admin included: an admin never uses another
 * person's connection), gets nothing. Its schedule and the follow-ups tethr
 * starts in its chat work as before.
 */
async function agentBlock(db: Db, companyId: string, connection: OwnedConnection & { login: Login }, agent: AgentOfTurn, turn: TurnOf): Promise<ConnectionBlock | null> {
  const { label, login } = connection;
  const who = { label, ownerName: connection.ownerName, agentTag: agent.tag, loginId: login.id };
  if (!lentTo(companyId, login.id, label).includes(agent.tag)) return { kind: "not_lent", ...who };
  // A loan is for the agent it was made to and the person it answered to then (a loan from
  // before that was recorded is for its lender): another agent under the tag, or another person, gets nothing.
  const made = loanFor(companyId, login.id, label, agent.tag);
  const lentFor = made ? made.memberId : connection.ownerMemberId;
  if ((made && made.agentId !== agent.agentId) || lentFor !== (agent.owner?.memberId ?? null)) return { kind: "lent_for_other", ...who };
  const asker = await askerOfAgentTurn(db, companyId, agent, turn);
  if (asker === "own" || (asker !== null && (asker === connection.ownerMemberId || asker === lentFor))) return null;
  return { kind: "asked_by_other", ...who };
}

/**
 * Who asked for the work an agent's turn does: "own" for its schedule and the
 * follow-ups tethr starts in its chat, else the person (null: nobody tethr can
 * vouch for). A task counts as its asker's only while it is what they asked
 * (core's issue routes let anyone edit or reassign one); a scheduled run only
 * while it runs the brief tethr set for the agent.
 */
export async function askerOfAgentTurn(db: Db, companyId: string, agent: AgentOfTurn, turn: Pick<TurnOf, "runId">): Promise<"own" | string | null> {
  if (!turn.runId) return null;
  const { taskIssueForRun } = await import("../team-run.js");
  const issueId = taskIssueForRun(turn.runId);
  if (issueId) {
    const [issue] = await db.select().from(issues).where(and(eq(issues.id, issueId), eq(issues.companyId, companyId)));
    if (!issue) return null;
    if (issue.originKind === "routine_execution") {
      const brief = agent.schedule?.brief ?? agent.mission ?? null;
      return issue.originId === agent.routineId && issue.description === brief ? "own" : null;
    }
    return taskAskOf(companyId, issue)?.memberId ?? null;
  }
  const [run] = await db
    .select({ sourceKey: tethrRouteRuns.sourceKey, memberId: tethrRouteRuns.requestedByMemberId })
    .from(tethrRouteRuns)
    .where(and(eq(tethrRouteRuns.id, turn.runId), eq(tethrRouteRuns.companyId, companyId)));
  if (!run) return null;
  if (!isTethrPersonTurn(run.sourceKey)) return "own";
  // A person's message with nobody on record is the first admin standing in.
  return run.memberId ?? (await firstAdmin(db, companyId))?.id ?? null;
}

/** The logins of a company with whose each is, for Integrations. */
export async function loginsWithOwners(db: Db, companyId: string): Promise<Array<{ login: Login; ownerMemberId: string | null; labels: string[] }>> {
  const admin = await firstAdmin(db, companyId);
  return listLogins(companyId).map((login) => ({ login, ownerMemberId: loginOwner(login, admin?.id ?? null), labels: labelsOnLogin(companyId, login.id) }));
}

/**
 * A person gave an agent its tools (made it by hand, approved its card, or
 * changed its tools): the personal connections among them are lent from that
 * person's own login, since giving the tool is the yes. Only when the agent
 * answers to that person (security re-review R3): an admin approving someone
 * else's agent lends nothing of theirs. Someone who owns no login lends nothing:
 * the login's person lends it on Integrations.
 */
export async function lendOnGrant(
  db: Db,
  companyId: string,
  agent: { tag: string; agentId: string; connectors: string[]; owner?: { memberId: string } | null },
  byUserId: string | null | undefined,
): Promise<string[]> {
  const personal = agent.connectors.filter((label) => isPersonalLabel(label));
  const giver = personal.length ? await memberForUserId(db, companyId, byUserId) : null;
  if (!giver || giver.id !== agent.owner?.memberId) return [];
  const admin = await firstAdmin(db, companyId);
  const own = listLogins(companyId).filter((login) => loginOwner(login, admin?.id ?? null) === giver.id);
  // An agent borrows from one login: the one it already borrows from, else the giver's own login for this Mac, else their first.
  const borrowsFrom = loansOf(companyId, agent.tag)[0]?.loginId;
  const login = own.find((l) => l.id === borrowsFrom) ?? (borrowsFrom ? null : (own.find((l) => l.id === MAC_LOGIN_ID) ?? own[0] ?? null));
  if (!login) return [];
  // On a team of one the loan goes without saying (it is kept for the day a second person joins): not news for the feed.
  const news = (await teamSize(db, companyId)) > 1;
  const lent: string[] = [];
  for (const label of personal) {
    const made = loanFor(companyId, login.id, label, agent.tag);
    if (lentTo(companyId, login.id, label).includes(agent.tag) && made?.agentId === agent.agentId && made.memberId === giver.id) continue;
    await setLoan(companyId, { loginId: login.id, label, agentTag: agent.tag, lent: true, for: { agentId: agent.agentId, memberId: giver.id } });
    if (news) await recordLoanChange(db, companyId, { loginId: login.id, label, agentTag: agent.tag, lent: true, byUserId });
    lent.push(label);
  }
  return lent;
}

/** A loan, or taking one back, goes into the change feed: tethr and the agent hear of it. */
export async function recordLoanChange(db: Db, companyId: string, input: { loginId: string; label: string; agentTag: string; lent: boolean; byUserId: string | null | undefined; byName?: string | null }): Promise<void> {
  const [{ recordChangeSafely }, { personBy }] = await Promise.all([import("../facts/changes.js"), import("../facts/who.js")]);
  const from = getLogin(companyId, input.loginId)?.label ?? "a login";
  await recordChangeSafely(db, companyId, {
    by: await personBy(db, companyId, input.byUserId, input.byName),
    kind: "setting",
    subject: input.agentTag,
    summary: input.lent ? `lent ${input.label} (from ${from}) to ${input.agentTag}` : `took ${input.label} (from ${from}) back from ${input.agentTag}`,
    how: "by_hand",
    connector: input.label,
    meta: { agentTag: input.agentTag },
  });
}
