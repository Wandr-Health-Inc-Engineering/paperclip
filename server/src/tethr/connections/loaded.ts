import type { Db } from "@paperclipai/db";
import { getLogin, MAC_LOGIN_ID } from "../assistant/logins.js";
import { openQuestions } from "../assistant/questions.js";
import type { StartupState } from "../assistant/events.js";
import { logFailure } from "../best-effort.js";
import { KNOWN_CONNECTORS, modeFor, type IntegrationsConfig } from "../integrations.js";
import { loginServersOfLabel } from "./labels.js";
import { isPersonalLabel, loadedOnLogin, noteLoadedOnLogin, type LoadState } from "./loans.js";

// What loaded on each Claude login (phase 36). The CLI's startup line lists
// every MCP server a turn has, with how it started (connected, needs signing in
// again, failed); tethr used to read none of it and took a connector for
// connected whenever its mode wasn't Off. Now each turn's line is kept for that
// turn (so need_connection can say the real cause while the turn runs), and on
// the login's record afterwards (names and states only, nothing from the tools).
// A later turn that finds a connection loaded closes the cards that waited on it.

/** A not-loaded state: what a card can be about. */
export type NotLoadedState = Exclude<LoadState, "connected">;

export function isNotLoaded(state: LoadState | null | undefined): state is NotLoadedState {
  return state === "missing" || state === "needs_auth" || state === "failed";
}

/**
 * The labels a turn could use from its login, so one the startup line doesn't
 * list at all is "missing": a login connection that isn't Off, and for an agent
 * only its own tools. A sealed room or a private turn uses none.
 */
export function turnLoginLabels(cfg: IntegrationsConfig, agent: { connectors: string[] } | null, opts: { sealed?: boolean } = {}): string[] {
  if (opts.sealed) return [];
  const labels = new Set([...KNOWN_CONNECTORS.map((c) => c.label), ...Object.keys(cfg.connectors)]);
  return [...labels].filter((label) => isPersonalLabel(label) && loginServersOfLabel(label).length > 0 && modeFor(cfg, label) !== "off" && (!agent || agent.connectors.includes(label))).sort();
}

/** The startup line's states for a turn: what it listed (still-connecting ones left out), and "missing" for a label it could use that wasn't listed. */
export function loadStates(startup: Map<string, StartupState>, couldUse: string[]): Record<string, LoadState> {
  const states: Record<string, LoadState> = {};
  for (const [label, state] of startup) if (state !== "pending") states[label] = state;
  for (const label of couldUse) if (!startup.has(label)) states[label] = "missing";
  return states;
}

// ---- the turn that is running ----------------------------------------------------------------

/** Each running turn's startup states and the login it runs on. In memory: a turn runs in this process. */
const byRun = new Map<string, { loginId: string; states: Record<string, LoadState> }>();

export function noteTurnStartup(runId: string, loginId: string, states: Record<string, LoadState>): void {
  byRun.set(runId, { loginId, states });
}

/** What this turn's startup line said, when it runs on a login and the line had a server list. */
export function turnStartupOf(runId: string | null | undefined): { loginId: string; states: Record<string, LoadState> } | null {
  return runId ? (byRun.get(runId) ?? null) : null;
}

export function forgetTurnStartup(runId: string): void {
  byRun.delete(runId);
}

/** How this connection stands on this login: the running turn's own line first, else the login's record. */
export function loadStateOn(companyId: string, loginId: string, label: string, runId?: string | null): LoadState | null {
  const turn = turnStartupOf(runId);
  if (turn && turn.loginId === loginId && turn.states[label]) return turn.states[label]!;
  return loadedOnLogin(companyId, loginId)[label]?.state ?? null;
}

// ---- words ---------------------------------------------------------------------------------

/** A login, as a card names it: this computer's is the one tethr runs on. */
export function loginWords(companyId: string, loginId: string): string {
  if (loginId === MAC_LOGIN_ID) return "tethr's Claude login";
  const label = getLogin(companyId, loginId)?.label;
  return label ? `the Claude login "${label}"` : "a Claude login that isn't set up here any more";
}

/** Why a connection didn't load on a login, and what to do, each a sentence. */
export function notLoadedWords(state: NotLoadedState): { cause: string; fix: string } {
  if (state === "needs_auth") {
    return { cause: "It's there but needs signing in again.", fix: "Sign in to it again on claude.ai (Settings → Connectors) or with /mcp in Claude Code, then tap I've connected it." };
  }
  if (state === "failed") {
    return { cause: "It's there but didn't start.", fix: "Check it on claude.ai (Settings → Connectors) or with /mcp in Claude Code, then tap I've connected it." };
  }
  return { cause: "It isn't connected there.", fix: "Connect it on claude.ai (Settings → Connectors) or in Claude Code, then tap I've connected it." };
}

// ---- after a turn --------------------------------------------------------------------------

/**
 * A turn on a login ended: keep what its startup line said on the login's
 * record, and when a connection a card waits on has loaded there now, close
 * that card and start what waited (team-needs.ts recheckConnections).
 */
export async function recordTurnStartup(db: Db, companyId: string, loginId: string, states: Record<string, LoadState>, now = new Date()): Promise<{ closed: number; startedTasks: number }> {
  await noteLoadedOnLogin(companyId, loginId, states, now);
  const loaded = Object.entries(states)
    .filter(([, state]) => state === "connected")
    .map(([label]) => label);
  const waits = openQuestions(companyId).some((q) => q.connection?.login?.id === loginId && loaded.includes(q.connection.key));
  if (!waits) return { closed: 0, startedTasks: 0 };
  const { recheckConnections } = await import("../team-needs.js");
  return recheckConnections(db, companyId).catch((err: unknown) => {
    logFailure("closing connection cards after a turn", { companyId, loginId })(err);
    return { closed: 0, startedTasks: 0 };
  });
}
