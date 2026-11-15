import { getLogin, MAC_LOGIN_ID } from "../assistant/logins.js";
import { companyStore } from "../company-store.js";
import { companyEntryFor } from "./company.js";
import { labelOfServer, splitMcpTool } from "./labels.js";

// What each Claude login has connected, and which of its connections its person
// lent to which agent (phase 33). One small store per company. Kept apart from
// the gate's person check (owners.ts) so the brain picker can read a loan
// without pulling in the team.

interface CompanyOwners {
  /** The connectors seen on each login in real turns: login id → label → tool names. */
  seen?: Record<string, Record<string, string[]>>;
  /** Personal connections lent to agents: login id → label → agent tags. */
  lent?: Record<string, Record<string, string[]>>;
  /** When the loans existing agents already relied on were recorded (once). */
  impliedAt?: string;
}

const store = companyStore<CompanyOwners>("TETHR_CONNECTION_OWNERS_FILE", "tethr-connection-owners.json");
export const CONNECTION_OWNERS_STORE = store.ref;

/** tethr's own connections; every other label comes from a login unless the company has an entry for it. */
const TETHR_OWN: ReadonlySet<string> = new Set(["Tethr tools", "Google Ads"]);

/** Does this label come from a person's Claude login (as opposed to tethr or a company connection)? */
export function isPersonalLabel(label: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return !TETHR_OWN.has(label) && !companyEntryFor(label, env);
}

// ---- what each login has ---------------------------------------------------------------

/** Remember the claude.ai connectors a turn on this login used (per login, not for the whole company). */
export async function noteSeenOnLogin(companyId: string, loginId: string, toolNames: string[]): Promise<void> {
  const used = new Map<string, Set<string>>();
  for (const tool of toolNames) {
    const mcp = splitMcpTool(tool);
    if (!mcp || !mcp.server.startsWith("claude_ai_")) continue;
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

export class LoanError extends Error {}

/** Lend a login's connection to an agent by name, or take it back. An agent borrows from one login at a time. */
export async function setLoan(companyId: string, input: { loginId: string; label: string; agentTag: string; lent: boolean }): Promise<string[]> {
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
    return { ...s, lent: { ...(s.lent ?? {}), [input.loginId]: mine } };
  });
  return next.lent?.[input.loginId]?.[input.label] ?? [];
}

/**
 * Agents made before connections had owners already use the connectors of this
 * Mac's login. On an install with one admin that stays so: each such agent's
 * personal connections are recorded as lent by that login, once. Nothing is
 * lent to an agent made later, and nothing at all where several admins could
 * each have meant something else.
 */
export async function recordImpliedLoans(companyId: string, team: Array<{ tag: string; connectors: string[] }>, admins: number): Promise<number> {
  if (store.get(companyId).impliedAt) return 0;
  const loans = admins <= 1 ? team.flatMap((agent) => agent.connectors.filter((label) => isPersonalLabel(label)).map((label) => ({ tag: agent.tag, label }))) : [];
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
