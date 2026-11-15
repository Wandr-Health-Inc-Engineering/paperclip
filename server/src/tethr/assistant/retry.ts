import { and, eq } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrRouteRuns } from "@paperclipai/db";
import { isTethrPersonTurn, TETHR_CARD_ANSWER_SOURCE } from "@paperclipai/shared";
import * as chats from "../chats.js";
import { canRunAgain, type Who } from "../rights.js";
import { teamService } from "../team.js";

// The limit and sign-in cards' buttons (phase 32). A person's message that
// stopped on a usage limit or a sign-in problem can be run again: as it is (it
// goes to the next brain that person may use, since the one that ran out is on
// hold), or on a lighter model when only one model's weekly limit ran out. It
// runs as the person who sent it; only they, or an admin, may ask.

export class RetryError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}

export async function retryAfterLimit(
  db: Db,
  input: { companyId: string; runId: string; caller: Who; lighterModel: boolean },
): Promise<{ routeRunId: string; threadId: string }> {
  const { companyId } = input;
  const [row] = await db
    .select()
    .from(tethrRouteRuns)
    .where(and(eq(tethrRouteRuns.id, input.runId), eq(tethrRouteRuns.companyId, companyId)));
  if (!row) throw new RetryError("That message isn't in this company's chats.", 404);
  const limit = row.runMeta?.limit;
  const stoppedOnABrain = !!limit || !!row.runMeta?.signIn;
  if (!isTethrPersonTurn(row.sourceKey) || !stoppedOnABrain) throw new RetryError("That message didn't stop on a usage limit or a sign-in, so there is nothing to run again.");
  if (!canRunAgain(input.caller, { fromMemberId: row.requestedByMemberId })) throw new RetryError("Only the person who sent it, or an admin, can run it again.", 403);
  const threadId = row.threadId ?? row.id;
  if (input.lighterModel) {
    if (!limit?.lighterModel) throw new RetryError("There is no lighter model to offer for this limit.");
    const agent = await teamService(db).byThread(companyId, threadId);
    if (agent) throw new RetryError(`This is ${agent.tag}'s chat: it runs on ${agent.tag}'s own model. Change it in ${agent.tag}'s settings.`);
    await chats.setChoice(companyId, threadId, { ...(chats.getChoice(companyId, threadId) ?? {}), model: limit.lighterModel });
  }
  const { getAssistantRunner } = await import("./runner.js");
  return getAssistantRunner(db).send({ companyId, threadId, text: row.requestText, kind: row.sourceKey === TETHR_CARD_ANSWER_SOURCE ? "card" : "user", requestedByUserId: row.requestedByUserId, fromMemberId: row.requestedByMemberId });
}
