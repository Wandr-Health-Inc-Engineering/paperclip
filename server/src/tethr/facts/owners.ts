import { effectiveSettings, type AgentSettings } from "../agent-settings.js";
import { isAdPlatform, kindsForConnector } from "../assistant/policy.js";
import type { IntegrationsConfig } from "../integrations.js";

// Who owns what (phase 30). A connection agents can change has at most one
// owning agent: the one a person or tethr named (Integrations, update_agent
// `owns`), else the only lead or solo agent that has it and may change it.
// A change to an ad account by anyone else (tethr itself, another agent) never
// runs on its own: it becomes an approval card that says who owns the account.

/** The fields of a team agent ownership is worked out from. */
export interface OwnerCandidate {
  tag: string;
  name: string;
  threadId: string;
  connectors: string[];
  leadTag: string | null;
  sandbox: boolean;
  settings: AgentSettings;
}

export interface ConnectionOwner {
  tag: string;
  name: string;
  threadId: string;
  /** Named by a person or tethr, not worked out from who has the connection. */
  explicit: boolean;
}

/** A lead or solo agent that has the connection (a sub-agent works under its lead; the learner has none). */
export function canOwn(agent: OwnerCandidate, connector: string): boolean {
  return !agent.leadTag && !agent.sandbox && agent.connectors.includes(connector);
}

export function connectionOwner(cfg: IntegrationsConfig, roster: OwnerCandidate[], connector: string): ConnectionOwner | null {
  const asOwner = (a: OwnerCandidate, explicit: boolean): ConnectionOwner => ({ tag: a.tag, name: a.name, threadId: a.threadId, explicit });
  const named = cfg.connectors[connector]?.owner;
  const chosen = named ? roster.find((a) => a.tag === named && canOwn(a, connector)) : undefined;
  if (chosen) return asOwner(chosen, true);
  const writers = roster.filter((a) => canOwn(a, connector) && ["ask", "auto"].includes(effectiveSettings(cfg, a, connector).mode));
  return writers.length === 1 ? asOwner(writers[0]!, false) : null;
}

/** Does this agent own a connection that spends money? Then it may ask for that connection's budget (set_budget), like a lead. */
export function ownsSpendingConnection(cfg: IntegrationsConfig, roster: OwnerCandidate[], agent: OwnerCandidate): boolean {
  return agent.connectors.some((c) => kindsForConnector(c).includes("spend") && connectionOwner(cfg, roster, c)?.tag === agent.tag);
}

/** Does this actor act for the owner? The owner itself, or an agent on its sub-team. tethr (null) never does. */
export function actsForOwner(owner: ConnectionOwner, actor: { tag: string; leadTag: string | null } | null): boolean {
  return !!actor && (actor.tag === owner.tag || actor.leadTag === owner.tag);
}

/**
 * Why a change to this connection can't run on its own for this actor, or null.
 * Only ad accounts are held this way: several agents send mail or read Stripe,
 * but one agent runs an ad account.
 */
export function ownerHold(cfg: IntegrationsConfig, roster: OwnerCandidate[], connector: string | null, actor: { tag: string; leadTag: string | null } | null): string | null {
  if (!connector || !isAdPlatform(connector)) return null;
  const owner = connectionOwner(cfg, roster, connector);
  if (!owner || actsForOwner(owner, actor)) return null;
  return `${owner.tag} owns ${connector} and this change is by ${actor?.tag ?? "tethr"}, so it asks first`;
}
