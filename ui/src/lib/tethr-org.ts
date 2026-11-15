import type { StatusTone } from "@/components/tethr/primitives";
import type { TethrTeamAgent } from "@/api/tethr";

// The Team page as an org chart (Mark, 2026-11-11: "it should be formatted as an org
// structure and even show levels", then "tethr answers to us so it should have like the
// board / c-suite above tethr and a proper mapping"). Four levels:
//   1 Leadership: the company's people (setup step 1)
//   2 tethr: answers to them, runs the team
//   3 Agents: report to tethr (Sage among them)
//   4 Sub-agents: report to their lead
// Pure helpers here; the page draws them.

export type OrgLevel = 1 | 2 | 3 | 4;

export const LEVEL_NAMES: Record<OrgLevel, string> = {
  1: "Leadership",
  2: "tethr",
  3: "Agents",
  4: "Sub-agents",
};

type OrgAgent = Pick<TethrTeamAgent, "tag" | "leadTag" | "sandbox">;

export interface OrgChart<A extends OrgAgent> {
  /** Level 3: tethr's direct reports, in roster order, Sage last. */
  top: A[];
  /** Level 4: each lead's sub-agents, by the lead's tag. */
  subs: Record<string, A[]>;
  /** Whether level 4 has anyone. */
  hasSubs: boolean;
}

const agentsWords = (n: number) => (n === 1 ? "one agent" : `${n} agents`);
const LIVE_HOW = "A pulse is work moving: out when it starts, back when a report lands. Select anyone to see what they're doing.";

/**
 * The Live view's line under its title. In the preview (`?demo`) the map shows a
 * made-up team, so the line counts that team, not the real one.
 */
export function liveLine(agents: number, preview: { people: number; agents: number } | null = null): string {
  if (preview) return `A preview with made-up names: tethr, ${preview.people === 1 ? "one person" : `${preview.people} people`} and ${agentsWords(preview.agents)}. ${LIVE_HOW}`;
  return `tethr, your people and ${agentsWords(agents)}, live. ${LIVE_HOW}`;
}

/**
 * Who sits where. A sub-agent whose lead isn't on the roster any more (removed on the
 * Agents page) reports straight to tethr, as in the chat's drawer.
 */
export function orgChart<A extends OrgAgent>(agents: A[]): OrgChart<A> {
  const tags = new Set(agents.map((a) => a.tag));
  const isTop = (a: A) => !a.leadTag || !tags.has(a.leadTag);
  const top = [...agents.filter((a) => isTop(a) && !a.sandbox), ...agents.filter((a) => isTop(a) && a.sandbox)];
  const subs: Record<string, A[]> = {};
  for (const a of agents) {
    if (isTop(a)) continue;
    (subs[a.leadTag!] ??= []).push(a);
  }
  return { top, subs, hasSubs: top.some((a) => (subs[a.tag]?.length ?? 0) > 0) };
}

/** Where a node sits in its row, for the line that joins the row: from its centre to the next. */
export type Edge = "first" | "middle" | "last" | "only";

export function edgeOf(index: number, count: number): Edge {
  if (count <= 1) return "only";
  if (index === 0) return "first";
  return index === count - 1 ? "last" : "middle";
}

/** "Mark Karam" → "MK"; one name → its first two letters. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return `${words[0]![0]}${words[words.length - 1]![0]}`.toUpperCase();
}

/** Status worth a dot on the chart: anything but "idle, waiting for its next run". */
export function orgStatus(a: Pick<TethrTeamAgent, "paused" | "running" | "waitingOnYou" | "waitingFor">): { tone: StatusTone; words: string } | null {
  if (a.waitingFor?.length) return { tone: "warn", words: `Waiting for ${a.waitingFor.join(", ")}` };
  if (a.waitingOnYou > 0) return { tone: "warn", words: a.waitingOnYou === 1 ? "Needs you" : `${a.waitingOnYou} need you` };
  if (a.running) return { tone: "live", words: "Working now" };
  if (a.paused) return { tone: "paused", words: "Paused" };
  return null;
}

/** A node's last line: its status when there is news, else when it works, in a few words. */
export function orgLine(a: Pick<TethrTeamAgent, "paused" | "running" | "waitingOnYou" | "waitingFor" | "schedule">): { tone: StatusTone | null; words: string } {
  const status = orgStatus(a);
  if (status) return status;
  const when = a.schedule ? (a.schedule.short ?? a.schedule.words) : "On request";
  return { tone: null, words: when.charAt(0).toUpperCase() + when.slice(1) };
}

const ROLE_WORDS: Record<TethrTeamAgent["ownerRole"], string> = { tech: "the tech lead", exec: "the exec lead", growth: "the growth lead" };

/** Who it answers to (its approvals and questions go to them): the person, else the role. */
export function ownerWords(a: Pick<TethrTeamAgent, "ownerRole" | "ownerName" | "owner">): string {
  return a.owner?.name || a.ownerName?.trim() || ROLE_WORDS[a.ownerRole] || "the admin";
}
