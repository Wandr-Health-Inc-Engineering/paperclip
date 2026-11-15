import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrRouteRuns } from "@paperclipai/db";
import { isTethrPersonTurn, TETHR_CARD_ANSWER_SOURCE } from "@paperclipai/shared";
import * as chats from "../chats.js";
import { ownChatsService } from "../own-chats.js";
import { canRunAgain, type Who } from "../rights.js";
import { teamService } from "../team.js";
import { brainOfRun, claimSentAgain, startWaitingWork } from "./brains.js";
import { clearHolds } from "./limits.js";
import { TURN_CUT_OFF_ERROR, TURN_RESENT_ERROR } from "./restart.js";

// Sending a person's message again (phases 32 and 34), one rule for every way in:
// - "Send again" on a message a restart cut off;
// - the limit and sign-in cards' buttons: as it is (it goes to the next brain
//   that person may use, since the one that ran out is on hold), or on a
//   lighter model when only one model's weekly limit ran out;
// - "Try now" on a limit card: that brain's hold ends early and the message
//   runs once more, to find out whether there is room.
// It always runs as the person who sent it (their sign-in and their place on the
// team), never as whoever tapped; only they, or an admin, may ask (the route also
// asks that the caller may write in that chat); and the row is claimed first, so
// a message is sent again once however many times its button is tapped.

export class RetryError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}

export type SendAgainHow = "cut_off" | "retry" | "try_now";

export const ALREADY_SENT_AGAIN = "This message was already sent again.";
const NOT_CUT_OFF = "Only a message a restart cut off can be sent again, and only once.";
const NOT_STOPPED = "That message didn't stop on a usage limit or an expired login, so there is nothing to send again.";

type RunRow = typeof tethrRouteRuns.$inferSelect;

/** Why this message can't be sent again this way (before anyone's rights are asked), or null. */
function notSendable(row: RunRow, how: SendAgainHow): RetryError | null {
  if (how === "cut_off") {
    if (row.invocationSource !== "chat" || !isTethrPersonTurn(row.sourceKey) || row.status !== "failed") return new RetryError(NOT_CUT_OFF);
    if (row.error === TURN_RESENT_ERROR) return new RetryError(ALREADY_SENT_AGAIN);
    return row.error === TURN_CUT_OFF_ERROR ? null : new RetryError(NOT_CUT_OFF);
  }
  const meta = row.runMeta;
  if (!isTethrPersonTurn(row.sourceKey) || !(meta?.limit || meta?.signIn)) return new RetryError(NOT_STOPPED);
  if (meta?.sentAgain) return new RetryError(ALREADY_SENT_AGAIN);
  if (how === "try_now" && !meta?.limit) return new RetryError("Only a message a usage limit stopped can be tried now.");
  if (how === "try_now" && meta?.limit?.personal) return new RetryError("Your share of the company key starts over next month; an admin can raise it in Integrations.");
  return null;
}

/** Claim the message: true for the one call that may send it again. */
async function claim(db: Db, row: RunRow, how: SendAgainHow): Promise<boolean> {
  if (how !== "cut_off") return claimSentAgain(db, row.id);
  const [claimed] = await db
    .update(tethrRouteRuns)
    .set({ error: TURN_RESENT_ERROR, updatedAt: new Date() })
    .where(and(eq(tethrRouteRuns.id, row.id), eq(tethrRouteRuns.error, TURN_CUT_OFF_ERROR)))
    .returning({ id: tethrRouteRuns.id });
  return !!claimed;
}

/** The send failed to start: the message can be sent again. */
async function unclaim(db: Db, row: RunRow, how: SendAgainHow): Promise<void> {
  if (how === "cut_off") {
    await db.update(tethrRouteRuns).set({ error: TURN_CUT_OFF_ERROR }).where(eq(tethrRouteRuns.id, row.id));
    return;
  }
  await db
    .update(tethrRouteRuns)
    .set({ runMeta: sql`${tethrRouteRuns.runMeta} - 'sentAgain'` })
    .where(eq(tethrRouteRuns.id, row.id));
}

/**
 * Send a person's message again, as the person who sent it. Throws a RetryError
 * (with its HTTP status) when it isn't theirs to send, can't be sent this way,
 * or was already sent again.
 */
export async function sendAgain(
  db: Db,
  input: { companyId: string; runId: string; caller: Who; how: SendAgainHow; lighterModel?: boolean },
): Promise<{ routeRunId: string; threadId: string }> {
  const { companyId } = input;
  const [row] = await db
    .select()
    .from(tethrRouteRuns)
    .where(and(eq(tethrRouteRuns.id, input.runId), eq(tethrRouteRuns.companyId, companyId)));
  if (!row) throw new RetryError("That message isn't in this company's chats.", 404);
  const refusal = notSendable(row, input.how);
  if (refusal) throw refusal;
  if (!canRunAgain(input.caller, { fromMemberId: row.requestedByMemberId })) throw new RetryError("Only the person who sent it, or an admin, can send it again.", 403);
  const threadId = row.threadId ?? row.id;
  const limit = row.runMeta?.limit;
  if (input.lighterModel) {
    if (!limit?.lighterModel) throw new RetryError("There is no lighter model to offer for this limit.");
    const agent = await teamService(db).byThread(companyId, threadId);
    if (agent) throw new RetryError(`This is ${agent.tag}'s chat: it runs on ${agent.tag}'s own model. Change it in ${agent.tag}'s settings.`);
  }
  // The chat's own model is its owner's (or an admin's) to change (security re-review R9); anyone
  // else's lighter model runs this message once and leaves the chat's setting as it is.
  const setsChat = !!input.lighterModel && (input.caller.role === "admin" || (await ownChatsService(db).owns(companyId, input.caller, threadId)));
  if (!(await claim(db, row, input.how))) throw new RetryError(ALREADY_SENT_AGAIN);
  try {
    if (setsChat) await chats.setChoice(companyId, threadId, { ...(chats.getChoice(companyId, threadId) ?? {}), model: limit!.lighterModel! });
    if (input.how === "try_now") await clearHolds(companyId, brainOfRun(row.runMeta));
    const { getAssistantRunner } = await import("./runner.js");
    const sent = await getAssistantRunner(db).send({
      companyId,
      threadId,
      text: row.requestText,
      kind: row.sourceKey === TETHR_CARD_ANSWER_SOURCE ? "card" : "user",
      requestedByUserId: row.requestedByUserId,
      fromMemberId: row.requestedByMemberId,
      ...(input.lighterModel && !setsChat ? { model: limit!.lighterModel! } : {}),
    });
    if (input.how === "try_now") await startWaitingWork(db, companyId);
    return sent;
  } catch (err) {
    await unclaim(db, row, input.how);
    throw err;
  }
}
