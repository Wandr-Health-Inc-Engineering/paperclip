import { and, eq } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrRouteRuns } from "@paperclipai/db";
import { logFailure } from "../best-effort.js";
import { isUuid } from "../ids.js";

// Replace on evidence (phase 30). A note that says something else than an older
// note may take its place at once only when the turn saving it holds the
// evidence: a person said so in that chat (the turn was started by their own
// message), or a change was recorded in that turn (the change feed). Anything
// else waits for a person on a card.

/** Did a change get recorded in this turn? The change feed answers; until it's plugged in, no. */
export type TurnChangeLookup = (companyId: string, runId: string) => Promise<boolean>;

const noChangeFound: TurnChangeLookup = async () => false;
let turnChangeLookup: TurnChangeLookup = noChangeFound;

/** Plug in the change feed's "was a change recorded in this turn?" (called once at boot). */
export function setTurnChangeLookup(fn: TurnChangeLookup): void {
  turnChangeLookup = fn;
}

/** Back to "no change found" (tests). */
export function resetTurnChangeLookup(): void {
  turnChangeLookup = noChangeFound;
}

export interface TurnEvidence {
  /** The turn was started by a person's own message in that chat. */
  person: boolean;
  /** A change was recorded in that turn. */
  change: boolean;
}

export const NO_EVIDENCE: TurnEvidence = { person: false, change: false };

export interface TurnRef {
  companyId: string;
  threadId?: string | null;
  runId?: string | null;
  /** A one-off private turn (its prompt is other people's words). */
  privateTurn?: boolean;
  /** A turn in the learner's sealed rooms. */
  sealed?: boolean;
}

/**
 * What a turn holds as evidence. A system turn, a task turn, a private turn and
 * a turn in the learner's rooms never count as a person's message; a turn that
 * can't be looked up holds nothing (never the benefit of the doubt).
 */
export async function turnEvidence(db: Db, turn: TurnRef): Promise<TurnEvidence> {
  if (!turn.runId || !isUuid(turn.runId) || !turn.threadId || turn.privateTurn || turn.sealed) return NO_EVIDENCE;
  const [run] = await db
    .select({ threadId: tethrRouteRuns.threadId, source: tethrRouteRuns.invocationSource, sourceKey: tethrRouteRuns.sourceKey })
    .from(tethrRouteRuns)
    .where(and(eq(tethrRouteRuns.id, turn.runId), eq(tethrRouteRuns.companyId, turn.companyId)));
  if (!run || run.threadId !== turn.threadId || run.source !== "chat") return NO_EVIDENCE;
  const change = await turnChangeLookup(turn.companyId, turn.runId).catch((err: unknown) => {
    logFailure("asking the change feed about a turn", { runId: turn.runId })(err);
    return false;
  });
  // A person's message has no source key; "chat-system" is a turn tethr started (a task, a check-in, an approval's follow-up).
  return { person: run.sourceKey === null, change };
}
