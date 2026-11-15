import type { Db } from "@paperclipai/db";
import { logFailure } from "../best-effort.js";
import { chatTurnOf, isTyped } from "../person-turns.js";
import type { ChangeStated } from "./truth.js";

// Replace on evidence (phase 30; tightened by the security audit, 2026-11-13).
// A note that says something else than an older note may take its place at once
// only when the turn saving it holds the evidence, and only for what the
// evidence is about (notes.ts replaceBasis):
// - a person typed it in that chat: the words of the message that started the
//   turn. A card they answered is their turn, but tethr wrote its words, so it
//   is no evidence;
// - a change was recorded in that turn (the change feed), about the same thing
//   as the older note.
// Anything else waits for a person on a card.

/** The changes recorded in a turn, as memory checks them. The change feed answers; until it's plugged in, none. */
export type TurnChangeLookup = (companyId: string, runId: string) => Promise<ChangeStated[]>;

const noChangeFound: TurnChangeLookup = async () => [];
let turnChangeLookup: TurnChangeLookup = noChangeFound;

/** Plug in the change feed's "what was recorded in this turn?" (called once at boot). */
export function setTurnChangeLookup(fn: TurnChangeLookup): void {
  turnChangeLookup = fn;
}

/** Back to "no change found" (tests). */
export function resetTurnChangeLookup(): void {
  turnChangeLookup = noChangeFound;
}

/** Who is speaking, as memory checks it: an admin, and their row and name on the team. */
export interface NoteSpeaker {
  admin: boolean;
  memberId: string | null;
  name: string | null;
}

export interface TurnEvidence {
  /** What the person typed to start the turn in that chat; null for a card they answered or a turn tethr started. */
  said: string | null;
  /** Who typed it (security re-review R7): words back a change to a person's call only from an admin or its saver. */
  typedBy?: NoteSpeaker | null;
  /** The changes recorded in that turn. */
  changes: ChangeStated[];
}

export const NO_EVIDENCE: TurnEvidence = { said: null, typedBy: null, changes: [] };

/** The person whose own message started this turn, as memory checks it; null for a turn tethr started (identity.ts speakerOfTurn). */
export async function noteSpeakerOf(db: Db, companyId: string, runId: string | null | undefined): Promise<NoteSpeaker | null> {
  const { memberById, speakerOfTurn } = await import("../identity.js");
  const who = await speakerOfTurn(db, companyId, runId);
  if (!who) return null;
  return { admin: who.role === "admin", memberId: who.memberId, name: (await memberById(db, companyId, who.memberId))?.name ?? null };
}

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
 * What a turn holds as evidence. A private turn, a turn in the learner's rooms
 * and a turn that isn't this chat's hold none; a lookup that fails finds no
 * change (never the benefit of the doubt).
 */
export async function turnEvidence(db: Db, turn: TurnRef): Promise<TurnEvidence> {
  if (turn.privateTurn || turn.sealed) return NO_EVIDENCE;
  const run = await chatTurnOf(db, { companyId: turn.companyId, threadId: turn.threadId, runId: turn.runId });
  if (!run) return NO_EVIDENCE;
  const runId = turn.runId!;
  const changes = await turnChangeLookup(turn.companyId, runId).catch((err: unknown) => {
    logFailure("asking the change feed about a turn", { runId })(err);
    return [];
  });
  const typed = isTyped(run);
  return { said: typed ? run.text : null, typedBy: typed ? await noteSpeakerOf(db, turn.companyId, runId) : null, changes };
}
