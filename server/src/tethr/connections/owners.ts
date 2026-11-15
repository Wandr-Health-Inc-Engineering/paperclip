import type { Db } from "@paperclipai/db";
import type { TethrModelJob } from "@paperclipai/shared";
import { brainFromKey, getLogin, listLogins, loginOwner, MAC_LOGIN_ID, type Login } from "../assistant/logins.js";
import { firstAdmin, memberById, memberForUserId } from "../identity.js";
import { ownChatsService } from "../own-chats.js";
import { companyEntryFor } from "./company.js";
import { labelOfServer, providerOfServer, splitMcpTool } from "./labels.js";
import { impliedLoansRecorded, isPersonalLabel, labelsOnLogin, lentTo, loansOf, recordImpliedLoans, setLoan } from "./loans.js";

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

/** Boot: record the implied loans of every company (once each). */
export async function healImpliedLoans(db: Db): Promise<void> {
  const [{ companies, tethrMembers }, { teamService }, { eq }] = await Promise.all([import("@paperclipai/db"), import("../team.js"), import("drizzle-orm")]);
  for (const { id } of await db.select({ id: companies.id }).from(companies)) {
    if (impliedLoansRecorded(id)) continue;
    const people = await db.select({ role: tethrMembers.role, status: tethrMembers.status }).from(tethrMembers).where(eq(tethrMembers.companyId, id));
    const admins = people.filter((p) => p.status === "active" && p.role === "admin").length;
    await recordImpliedLoans(id, await teamService(db).list(id), admins);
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
  /** The agent whose chat this is. */
  agent: { tag: string } | null;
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
 * Why this turn may not use the connection this call needs, in one plain line,
 * or null when it may. The hook handler and the tools endpoint both ask, so the
 * decision is the same wherever a call arrives.
 */
export async function connectionRefusal(db: Db, companyId: string, toolName: string, turn: TurnOf): Promise<string | null> {
  const connection = await personalConnectionOf(db, companyId, toolName, turn);
  if (!connection) return null;
  const { label } = connection;
  const companyWork = !!turn.agent || (turn.job !== undefined && turn.job !== "chat");
  // The company has its own connection of this name: its work uses that one.
  if (companyWork && companyEntryFor(label)) return `${BLOCKED} Company work uses the company's own ${label} connection, not a person's. Use the company's ${label} tools.`;
  // One person on the team: there is nobody to keep apart, so nothing changes for them.
  if ((await teamSize(db, companyId)) <= 1) return null;
  const whose = connection.ownerName ? `${connection.ownerName}'s` : "someone else's";
  if (!connection.login) return `${BLOCKED} ${label} comes from a person's Claude login, and this turn runs on the company key, so it isn't available here.`;
  if (turn.agent) {
    if (lentTo(companyId, connection.login.id, label).includes(turn.agent.tag)) return null;
    const lender = connection.ownerName ?? "its owner";
    return `${BLOCKED} ${label} here is ${whose}, and ${lender} hasn't lent it to ${turn.agent.tag}. ${lender} can lend it on the Integrations page; until then carry on without it, or call need_connection.`;
  }
  const person = await ownChatsService(db).turnPerson(companyId, turn.threadId, turn.runId);
  if (person && person.memberId === connection.ownerMemberId) return null;
  return `${BLOCKED} ${label} here is ${whose}; only ${connection.ownerName ? `${connection.ownerName}'s` : "their"} own chats can use it.`;
}

/** The logins of a company with whose each is, for Integrations. */
export async function loginsWithOwners(db: Db, companyId: string): Promise<Array<{ login: Login; ownerMemberId: string | null; labels: string[] }>> {
  const admin = await firstAdmin(db, companyId);
  return listLogins(companyId).map((login) => ({ login, ownerMemberId: loginOwner(login, admin?.id ?? null), labels: labelsOnLogin(companyId, login.id) }));
}

/**
 * A person gave an agent its tools (made it by hand, approved its card, or
 * changed its tools): the personal connections among them are lent from that
 * person's own login, since giving the tool is the yes. Someone who owns no
 * login lends nothing: the login's person lends it on Integrations.
 */
export async function lendOnGrant(db: Db, companyId: string, agent: { tag: string; connectors: string[] }, byUserId: string | null | undefined): Promise<string[]> {
  const personal = agent.connectors.filter((label) => isPersonalLabel(label));
  const giver = personal.length ? await memberForUserId(db, companyId, byUserId) : null;
  if (!giver) return [];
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
    if (lentTo(companyId, login.id, label).includes(agent.tag)) continue;
    await setLoan(companyId, { loginId: login.id, label, agentTag: agent.tag, lent: true });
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
