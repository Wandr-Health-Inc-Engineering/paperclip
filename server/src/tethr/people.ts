import type { OverseerRole } from "./overseers.js";

// Who each agent answers to (Mark, 2026-11-11: "add ability to change leadership and
// such, also agents should know who to report to"). The company's people
// (tethr_members, the Team page's level 1) are who tethr answers to; every agent
// answers to one of them. A person picked for an agent wins; a sub-agent answers to
// its lead's person; with nobody picked, the person whose position looks after that
// kind of work (its role, below), else the admin. A person who leaves hands their
// agents back to that same rule, with nothing to rewrite.

export interface PersonRow {
  id: string;
  name: string;
  title: string;
  position: string;
  role: string;
  status: string;
  slackUserId: string | null;
}

/** Positions that look after each kind of agent work, best first. */
export const ROLE_POSITIONS: Record<OverseerRole, string[]> = {
  tech: ["cto", "product", "coo", "founder"],
  growth: ["growth", "sales", "coo", "founder"],
  exec: ["founder", "coo"],
};

export interface AgentOwner {
  memberId: string;
  name: string;
  title: string;
  slackUserId: string | null;
  /** Picked for this agent (or its lead) by a person or tethr, not worked out from its job. */
  chosen: boolean;
}

/** The person an agent answers to: `from` is the agent, or its lead for a sub-agent. */
export function ownerFor(from: { ownerMemberId?: string | null; ownerRole: OverseerRole }, people: PersonRow[]): AgentOwner | null {
  const active = people.filter((p) => p.status === "active");
  const chosen = from.ownerMemberId ? active.find((p) => p.id === from.ownerMemberId) : undefined;
  const byRole = (ROLE_POSITIONS[from.ownerRole] ?? []).map((position) => active.find((p) => p.position === position)).find(Boolean);
  const person = chosen ?? byRole ?? active.find((p) => p.role === "admin") ?? active[0];
  return person ? { memberId: person.id, name: person.name, title: person.title, slackUserId: person.slackUserId, chosen: !!chosen } : null;
}

/**
 * A person named in a tool call (create_agent / update_agent `owner`): their id, their
 * full name, or a first name only one person has. null when nobody matches; a list of
 * names when a first name fits several.
 */
export function findPerson(raw: unknown, people: PersonRow[]): PersonRow | null | { ambiguous: string[] } {
  const text = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!text) return null;
  const active = people.filter((p) => p.status === "active");
  const exact = active.find((p) => p.id === text || p.name.trim().toLowerCase() === text);
  if (exact) return exact;
  const byFirst = active.filter((p) => p.name.trim().toLowerCase().split(/\s+/)[0] === text);
  if (byFirst.length === 1) return byFirst[0]!;
  if (byFirst.length > 1) return { ambiguous: byFirst.map((p) => p.name) };
  return null;
}

/** "Alec Rivera (Founder / CEO)". */
export function personWords(p: Pick<AgentOwner, "name" | "title">): string {
  return p.title ? `${p.name} (${p.title})` : p.name;
}
