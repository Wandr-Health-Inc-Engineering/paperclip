import type { StatusTone } from "@/components/tethr/primitives";
import type { TethrTeamAgent } from "@/api/tethr";

// Phase 23: small, pure helpers for showing tethr's team in the chat.

/** One dot per agent: needs you > working > paused > idle. */
export function agentTone(agent: Pick<TethrTeamAgent, "paused" | "running" | "waitingOnYou"> & { waitingFor?: string[] }): StatusTone {
  if (agent.waitingOnYou > 0 || agent.waitingFor?.length) return "warn";
  if (agent.running) return "live";
  if (agent.paused) return "paused";
  return "ok";
}

/** What the dot means, in words (for the row's second line and screen readers). */
export function agentStatusWords(
  agent: Pick<TethrTeamAgent, "paused" | "running" | "waitingOnYou" | "schedule"> & { leadTag?: string | null; waitingFor?: string[] },
): string {
  // A missing connection says more than "needs you": it isn't running at all until that's sorted.
  if (agent.waitingFor?.length) return `Waiting for ${agent.waitingFor.join(", ")}`;
  if (agent.waitingOnYou > 0) return agent.waitingOnYou === 1 ? "Needs you" : `${agent.waitingOnYou} need you`;
  if (agent.running) return "Working now";
  if (agent.paused) return "Paused";
  return agent.schedule ? `Runs ${agent.schedule.short ?? agent.schedule.words}` : `Works when ${agent.leadTag ?? "tethr"} assigns it`;
}

export function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;
}

/** The team in drawer order: each lead followed by its sub-agents (depth 1). */
export function orderTeam<T extends Pick<TethrTeamAgent, "tag" | "leadTag">>(agents: T[]): Array<{ agent: T; depth: 0 | 1 }> {
  const tags = new Set(agents.map((a) => a.tag));
  const top = agents.filter((a) => !a.leadTag || !tags.has(a.leadTag));
  return top.flatMap((a) => [{ agent: a, depth: 0 as const }, ...agents.filter((s) => s.leadTag === a.tag).map((s) => ({ agent: s, depth: 1 as const }))]);
}

/** The agent whose chat a thread is, if any. */
export function agentForThread(agents: TethrTeamAgent[] | undefined, threadId: string | null): TethrTeamAgent | undefined {
  return threadId ? agents?.find((a) => a.threadId === threadId) : undefined;
}
