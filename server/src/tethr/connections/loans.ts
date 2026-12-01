import crypto from "node:crypto";
import { getLogin, MAC_LOGIN_ID } from "../assistant/logins.js";
import { companyStore } from "../company-store.js";
import { companyEntryFor } from "./company.js";
import { isLoginConnectorServer, labelOfServer, splitMcpTool } from "./labels.js";

// What each Claude login has connected, and which of its connections its person
// lent to which agent (phase 33). One small store per company. Kept apart from
// the gate's person check (owners.ts) so the brain picker can read a loan
// without pulling in the team.

/** Who asked for a task tethr handed an agent, and a print of what was asked (assignee, title, brief). */
export interface TaskAsk {
  memberId: string;
  print: string;
  at: string;
}

/** Whom a loan is for: that agent (by id, so a tag used again later gets nothing) and the person it answered to then. */
export interface LoanFor {
  agentId: string;
  memberId: string | null;
}

/**
 * Whether a login's connection loaded when a turn started there, from the CLI's
 * startup line (phase 36): connected, needs signing in again, failed to start,
 * or missing (the turn could use it, and the login doesn't have it at all).
 */
export type LoadState = "connected" | "needs_auth" | "failed" | "missing";
export const LOAD_STATES: readonly LoadState[] = ["connected", "needs_auth", "failed", "missing"];

/** A connection's state on a login and when a turn there last said so. Names and states only. */
export interface LoadRecord {
  state: LoadState;
  at: string;
}

interface CompanyOwners {
  /** The connectors seen on each login in real turns: login id → label → tool names. */
  seen?: Record<string, Record<string, string[]>>;
  /** What each login's turns found loaded at their start: login id → label → its state and when. */
  loaded?: Record<string, Record<string, LoadRecord>>;
  /** Personal connections lent to agents: login id → label → agent tags. */
  lent?: Record<string, Record<string, string[]>>;
  /** Whom each loan is for: login id → label → agent tag → that agent and its person when it was lent. Missing: the lender. */
  lentFor?: Record<string, Record<string, Record<string, LoanFor>>>;
  /** Who asked for each task tethr handed an agent: core issue id → the ask. */
  asked?: Record<string, TaskAsk>;
  /** When the loans existing agents already relied on were recorded (once). */
  impliedAt?: string;
}

/** How many task asks are kept (the newest); a task older than that runs as asked by nobody. */
const ASKS_KEPT = 500;

const store = companyStore<CompanyOwners>("TETHR_CONNECTION_OWNERS_FILE", "tethr-connection-owners.json");
export const CONNECTION_OWNERS_STORE = store.ref;

/** tethr's own connections; every other label comes from a login unless the company has an entry for it. */
const TETHR_OWN: ReadonlySet<string> = new Set(["Tethr tools", "Google Ads"]);

/** Does this label come from a person's Claude login (as opposed to tethr or a company connection)? */
export function isPersonalLabel(label: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return !TETHR_OWN.has(label) && !companyEntryFor(label, env);
}

// ---- what each login has ---------------------------------------------------------------

/** Remember the login connectors a turn on this login used (per login, not for the whole company). */
export async function noteSeenOnLogin(companyId: string, loginId: string, toolNames: string[]): Promise<void> {
  const used = new Map<string, Set<string>>();
  for (const tool of toolNames) {
    const mcp = splitMcpTool(tool);
    // A claude.ai connector or a Claude Code server tethr knows by name (phase 36); no other server.
    if (!mcp || !isLoginConnectorServer(mcp.server)) continue;
    const label = labelOfServer(mcp.server, mcp.name);
    used.set(label, (used.get(label) ?? new Set()).add(mcp.name));
  }
  if (!used.size) return;
  const known = store.get(companyId).seen?.[loginId] ?? {};
  if ([...used].every(([label, names]) => [...names].every((name) => known[label]?.includes(name)))) return;
  await store.update(companyId, (s) => {
    const mine = { ...(s.seen?.[loginId] ?? {}) };
    for (const [label, names] of used) mine[label] = [...new Set([...(mine[label] ?? []), ...names])].sort();
    return { ...s, seen: { ...(s.seen ?? {}), [loginId]: mine } };
  });
}

/** The connection labels seen on a login. */
export function labelsOnLogin(companyId: string, loginId: string): string[] {
  return Object.keys(store.get(companyId).seen?.[loginId] ?? {}).sort();
}

/** A state seen again this soon isn't written again (its time moves only when it is older than this). */
const LOAD_REFRESH_MS = 10 * 60_000;

/**
 * Record what a turn on this login found loaded at its start. Only what
 * changed, or a time older than ten minutes, is written. Returns the labels
 * whose state changed.
 */
export async function noteLoadedOnLogin(companyId: string, loginId: string, states: Record<string, LoadState>, now = new Date()): Promise<string[]> {
  const known = store.get(companyId).loaded?.[loginId] ?? {};
  const at = now.toISOString();
  const stale = (label: string, state: LoadState) => {
    const was = known[label];
    return !was || was.state !== state || now.getTime() - Date.parse(was.at) > LOAD_REFRESH_MS;
  };
  const due = Object.entries(states).filter(([label, state]) => (LOAD_STATES as readonly string[]).includes(state) && stale(label, state));
  if (!due.length) return [];
  const changed = due.filter(([label, state]) => known[label]?.state !== state).map(([label]) => label);
  await store.update(companyId, (s) => {
    const mine = { ...(s.loaded?.[loginId] ?? {}) };
    for (const [label, state] of due) mine[label] = { state, at };
    return { ...s, loaded: { ...(s.loaded ?? {}), [loginId]: mine } };
  });
  return changed.sort();
}

/** What a login's turns last found loaded, by label (empty until a turn there said). For Integrations, per login. */
export function loadedOnLogin(companyId: string, loginId: string): Record<string, LoadRecord> {
  return { ...(store.get(companyId).loaded?.[loginId] ?? {}) };
}

/**
 * Forget what a login's turns found loaded (phase 36): when this computer's login
 * moves to another Claude sign-in, what the old sign-in had says nothing about
 * the new one, so the next turn there is the evidence.
 */
export async function forgetLoadedOnLogin(companyId: string, loginId: string): Promise<void> {
  if (!store.get(companyId).loaded?.[loginId]) return;
  await store.update(companyId, (s) => {
    const loaded = { ...(s.loaded ?? {}) };
    delete loaded[loginId];
    return { ...s, loaded };
  });
}

// ---- loans -------------------------------------------------------------------------------

/** The agents a login's person lent this connection to. */
export function lentTo(companyId: string, loginId: string, label: string): string[] {
  return store.get(companyId).lent?.[loginId]?.[label] ?? [];
}

/** Every loan an agent holds: which login lent it which connections. */
export function loansOf(companyId: string, agentTag: string): Array<{ loginId: string; label: string }> {
  const lent = store.get(companyId).lent ?? {};
  return Object.entries(lent).flatMap(([loginId, byLabel]) => Object.entries(byLabel).filter(([, tags]) => tags.includes(agentTag)).map(([label]) => ({ loginId, label })));
}

/** The login an agent borrows from (its work runs there), or null. */
export function lenderOf(companyId: string, agentTag: string): string | null {
  return loansOf(companyId, agentTag)[0]?.loginId ?? null;
}

/**
 * Whom a loan is for: the agent and its person when it was lent. Undefined for a
 * loan from before this was recorded (it counts as lent for its lender's own work).
 */
export function loanFor(companyId: string, loginId: string, label: string, agentTag: string): LoanFor | undefined {
  return store.get(companyId).lentFor?.[loginId]?.[label]?.[agentTag];
}

export class LoanError extends Error {}

/**
 * Lend a login's connection to an agent by name, or take it back. An agent borrows
 * from one login at a time. A loan is to the agent for its person (`for`): when the
 * agent answers to someone else, it waits until the lender lends it again.
 */
export async function setLoan(companyId: string, input: { loginId: string; label: string; agentTag: string; lent: boolean; for?: LoanFor }): Promise<string[]> {
  const login = getLogin(companyId, input.loginId);
  if (!login) throw new LoanError("That login isn't set up here any more.");
  if (!isPersonalLabel(input.label)) throw new LoanError(`${input.label} is the company's connection: an agent gets it in its own settings, not as a loan.`);
  const other = input.lent ? loansOf(companyId, input.agentTag).find((loan) => loan.loginId !== input.loginId) : undefined;
  if (other) {
    const from = getLogin(companyId, other.loginId)?.label ?? "another login";
    throw new LoanError(`${input.agentTag} already runs on ${from} for ${other.label}. An agent borrows from one login at a time: take that back first.`);
  }
  const next = await store.update(companyId, (s) => {
    const mine = { ...(s.lent?.[input.loginId] ?? {}) };
    const tags = new Set(mine[input.label] ?? []);
    if (input.lent) tags.add(input.agentTag);
    else tags.delete(input.agentTag);
    if (tags.size) mine[input.label] = [...tags].sort();
    else delete mine[input.label];
    const forLabel = { ...(s.lentFor?.[input.loginId]?.[input.label] ?? {}) };
    if (input.lent && input.for) forLabel[input.agentTag] = input.for;
    else if (!input.lent) delete forLabel[input.agentTag];
    const forLogin = { ...(s.lentFor?.[input.loginId] ?? {}), [input.label]: forLabel };
    return { ...s, lent: { ...(s.lent ?? {}), [input.loginId]: mine }, lentFor: { ...(s.lentFor ?? {}), [input.loginId]: forLogin } };
  });
  return next.lent?.[input.loginId]?.[input.label] ?? [];
}

/**
 * Take back every loan an agent holds, or only those of some connections (one it
 * no longer has as a tool). The agent was renamed, archived or lost the tool: a
 * loan is never carried over to whatever holds the tag next.
 */
export async function dropLoans(companyId: string, agentTag: string, labels?: string[]): Promise<Array<{ loginId: string; label: string }>> {
  const dropped = loansOf(companyId, agentTag).filter((loan) => !labels || labels.includes(loan.label));
  for (const loan of dropped) await setLoan(companyId, { ...loan, agentTag, lent: false });
  return dropped;
}

// ---- who asked for a task --------------------------------------------------------------

/** What was asked: which agent, and the task's words. Someone who edits or reassigns the task changes it. */
export function taskPrint(issue: { assigneeAgentId: string | null; title: string; description: string | null }): string {
  return crypto.createHash("sha256").update(JSON.stringify([issue.assigneeAgentId, issue.title, issue.description ?? ""])).digest("hex");
}

/** Remember who asked for a task tethr just handed an agent. */
export async function recordTaskAsk(companyId: string, issue: { id: string; assigneeAgentId: string | null; title: string; description: string | null }, memberId: string): Promise<void> {
  await store.update(companyId, (s) => {
    const asked = { ...(s.asked ?? {}), [issue.id]: { memberId, print: taskPrint(issue), at: new Date().toISOString() } };
    const kept = Object.entries(asked)
      .sort(([, a], [, b]) => b.at.localeCompare(a.at))
      .slice(0, ASKS_KEPT);
    return { ...s, asked: Object.fromEntries(kept) };
  });
}

/** Who asked for this task, while it is still what they asked for; null when tethr has no such record. */
export function taskAskOf(companyId: string, issue: { id: string; assigneeAgentId: string | null; title: string; description: string | null }): TaskAsk | null {
  const ask = store.get(companyId).asked?.[issue.id];
  return ask && ask.print === taskPrint(issue) ? ask : null;
}

/**
 * Agents made before connections had owners already use the connectors of this
 * Mac's login. On an install whose team is one person (`people`: how many are on
 * it, that one the admin) that stays so: each such agent's personal connections
 * are recorded as lent by that login, once. Nothing is lent to an agent made
 * later, and nothing at all on a team of several (security re-review R8): one
 * admin among members never lends members' agents the admin's connectors.
 */
export async function recordImpliedLoans(companyId: string, team: Array<{ tag: string; connectors: string[] }>, people: number): Promise<number> {
  if (store.get(companyId).impliedAt) return 0;
  const loans = people === 1 ? team.flatMap((agent) => agent.connectors.filter((label) => isPersonalLabel(label)).map((label) => ({ tag: agent.tag, label }))) : [];
  await store.update(companyId, (s) => {
    if (s.impliedAt) return s;
    const mac = { ...(s.lent?.[MAC_LOGIN_ID] ?? {}) };
    for (const { tag, label } of loans) mac[label] = [...new Set([...(mac[label] ?? []), tag])].sort();
    return { ...s, impliedAt: new Date().toISOString(), ...(loans.length ? { lent: { ...(s.lent ?? {}), [MAC_LOGIN_ID]: mac } } : {}) };
  });
  return loans.length;
}

/** Have this company's implied loans been recorded yet? */
export function impliedLoansRecorded(companyId: string): boolean {
  return !!store.get(companyId).impliedAt;
}
