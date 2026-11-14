import type { TethrIntegrationConnector, TethrSideChat, TethrTeamAgent } from "../api/tethr";

// Phase 33: your own chat, and connections with an owner. The wording and
// grouping the chats drawer, Needs you and Integrations share, kept pure.

/** The line under a side chat's title: whose it is when it isn't only yours, then when it was last used. */
export function sideChatByline(chat: Pick<TethrSideChat, "mine" | "shared" | "system" | "owner">, lastUsed: string): string {
  if (chat.system) return `tethr's own · ${lastUsed}`;
  if (chat.mine === false) return `${chat.owner?.name ?? "A teammate"}'s, shared with the team · ${lastUsed}`;
  return chat.shared ? `Shared with the team · ${lastUsed}` : lastUsed;
}

/** May the person looking share, start over or remove this side chat? (Chats listed before owners count as theirs.) */
export const ownsSideChat = (chat: Pick<TethrSideChat, "mine" | "system">): boolean => chat.mine !== false && !chat.system;

/** The agents whose chats the person looking may open (theirs, or all of them for an admin). */
export function openAgents<A extends Pick<TethrTeamAgent, "chatOpen">>(agents: A[] | undefined): A[] {
  return (agents ?? []).filter((agent) => agent.chatOpen !== false);
}

export interface ConnectorGroups<C> {
  /** tethr's own tools and what the company reaches with its own key. */
  company: C[];
  /** What comes from the caller's own Claude login. */
  yours: C[];
  /** Personal connections of other people's logins (admins see these, read-only). */
  others: C[];
}

type Owned = Pick<TethrIntegrationConnector, "provider" | "logins">;

/** Integrations' connectors as Company and Yours. A server that doesn't say (an older one) puts everything under Yours, as it was. */
export function groupConnectors<C extends Owned>(connectors: C[]): ConnectorGroups<C> {
  const groups: ConnectorGroups<C> = { company: [], yours: [], others: [] };
  for (const connector of connectors) {
    if (connector.provider === "company") groups.company.push(connector);
    else if (connector.provider !== "personal" || (connector.logins ?? []).some((login) => login.mine)) groups.yours.push(connector);
    else if ((connector.logins ?? []).length) groups.others.push(connector);
  }
  return groups;
}

/** "Lent to @ads and @scout", or null when it is lent to nobody. */
export function lentWords(tags: string[]): string | null {
  if (!tags.length) return null;
  return `Lent to ${tags.length <= 2 ? tags.join(" and ") : `${tags.slice(0, -1).join(", ")} and ${tags[tags.length - 1]}`}`;
}

/** Whose a connection lent to an agent is: "Gmail, lent by Alec Rivera (Alec's login)". */
export function loanWords(loan: { label: string; login: string | null; owner: string | null }): string {
  const from = loan.owner ? `lent by ${loan.owner}` : "lent";
  return `${loan.label}, ${from}${loan.login ? ` (${loan.login})` : ""}`;
}

/** The Needs you switch's two words, and the line that says what is on screen. */
export const NEEDS_YOU_SCOPES = [
  { key: "mine", label: "Yours" },
  { key: "everyone", label: "Everyone" },
] as const;
export type NeedsYouScope = (typeof NEEDS_YOU_SCOPES)[number]["key"];

export function needsYouScopeLine(scope: NeedsYouScope, counts: { count: number; total?: number }): string {
  if (scope === "everyone") return `Everything waiting on anyone on the team: ${counts.total ?? counts.count}.`;
  const elsewhere = Math.max(0, (counts.total ?? counts.count) - counts.count);
  return elsewhere ? `What waits on you. ${elsewhere} more wait${elsewhere === 1 ? "s" : ""} on other people.` : "What waits on you.";
}
