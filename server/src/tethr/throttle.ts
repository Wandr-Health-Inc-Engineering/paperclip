import { clearStoreLoss, editStore, lostFor, readStore, storeRef } from "./store-file.js";

// A global per-company "agents paused" switch — the usage throttle. When paused,
// every heartbeat and every routed request (Console / Slack / CLI / API) skips
// all LLM work and returns a short "paused" note instead. It's the operator's
// kill switch for subscription usage: flip it from the Tethr UI or from Slack
// ("pause agents" / "resume agents") when you're near your Claude limits.
//
// Stored as human-owned local config in the instance dir (same pattern as the
// overseer roster / drive mounts), so it survives restarts and no agent can flip
// it. Read is sync + cheap (tiny file), so the hot-path checks stay fast.
//
// Fails safe (phase 34): if the file can't be read and nothing restores it, the
// switch reads as PAUSED until a person resumes.

export interface ThrottleState {
  paused: boolean;
  reason?: string;
  /** ISO timestamp of the last change. */
  at?: string;
  /** Who flipped it (actor id / "slack" / tag). */
  by?: string;
}

export const THROTTLE_STORE = storeRef("TETHR_PAUSED_FILE", "tethr-paused.json");

/** Shown while the switch's own record is lost. */
export const PAUSE_UNKNOWN_REASON = "tethr couldn't read its pause setting, so it paused to be safe. Resume to carry on.";

function readFile(): Record<string, ThrottleState> {
  return readStore<ThrottleState>(THROTTLE_STORE);
}

/** Fast hot-path check used by routing + the heartbeat adapter. */
export function isAgentsPaused(companyId: string): boolean {
  return lostFor(THROTTLE_STORE, companyId) !== null || readFile()[companyId]?.paused === true;
}

/** Full state for the UI / status. */
export function getThrottleState(companyId: string): ThrottleState {
  const loss = lostFor(THROTTLE_STORE, companyId);
  if (loss) return { paused: true, reason: PAUSE_UNKNOWN_REASON, at: loss.at };
  return readFile()[companyId] ?? { paused: false };
}

/** Flip the switch. Returns the new state. */
export async function setThrottle(
  companyId: string,
  paused: boolean,
  opts: { reason?: string; by?: string } = {},
): Promise<ThrottleState> {
  const state: ThrottleState = {
    paused,
    reason: opts.reason,
    at: new Date().toISOString(),
    by: opts.by,
  };
  await editStore<ThrottleState, void>(THROTTLE_STORE, (data) => {
    data[companyId] = state;
    return { value: undefined, changed: true };
  });
  // Someone set the switch on purpose: the safe "paused" stand-in ends here.
  clearStoreLoss(THROTTLE_STORE, companyId);
  return state;
}

/** The one-line note returned to a caller whose request was throttled. */
export const PAUSED_MESSAGE =
  "Agents are paused (usage throttle). Resume in the Tethr UI (Integrations page) or say “resume agents” in Slack.";
