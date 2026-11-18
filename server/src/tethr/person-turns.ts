import { and, eq, isNull, or, type SQL } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrRouteRuns } from "@paperclipai/db";
import { TETHR_CARD_ANSWER_SOURCE } from "@paperclipai/shared";
import { isUuid } from "./ids.js";

// A chat turn a person started: a message they typed (no source key), or a card
// they answered (TETHR_CARD_ANSWER_SOURCE: a tap on a question, a finished
// checklist, a comment on a card). Both are the person's turn for who is
// speaking, recaps, the search index and the live map. Only a typed message is
// evidence of what they said (memory/evidence.ts, record_decision): tethr wrote
// a card answer's words, and they can quote the agent that asked.

/** isTethrPersonTurn, as a condition on tethr_route_runs. */
export function personTurnSql(): SQL {
  return or(isNull(tethrRouteRuns.sourceKey), eq(tethrRouteRuns.sourceKey, TETHR_CARD_ANSWER_SOURCE))!;
}

export interface ChatTurn {
  sourceKey: string | null;
  /** What started it (a typed message keeps the lines naming files they attached). */
  text: string;
  requestedByUserId: string | null;
  requestedByMemberId: string | null;
}

/** A chat turn of this company that runs in this chat, or null (another chat's, another company's, or none). */
export async function chatTurnOf(db: Db, turn: { companyId: string; threadId: string | null | undefined; runId: string | null | undefined }): Promise<ChatTurn | null> {
  if (!turn.runId || !isUuid(turn.runId) || !turn.threadId) return null;
  const [run] = await db
    .select({
      threadId: tethrRouteRuns.threadId,
      source: tethrRouteRuns.invocationSource,
      sourceKey: tethrRouteRuns.sourceKey,
      text: tethrRouteRuns.requestText,
      requestedByUserId: tethrRouteRuns.requestedByUserId,
      requestedByMemberId: tethrRouteRuns.requestedByMemberId,
    })
    .from(tethrRouteRuns)
    .where(and(eq(tethrRouteRuns.id, turn.runId), eq(tethrRouteRuns.companyId, turn.companyId)));
  if (!run || run.threadId !== turn.threadId || run.source !== "chat") return null;
  return { sourceKey: run.sourceKey, text: run.text, requestedByUserId: run.requestedByUserId, requestedByMemberId: run.requestedByMemberId };
}

/** A chat turn a person started with a message they typed: no source key (a card they answered has one). */
export const isTyped = (turn: ChatTurn | null): turn is ChatTurn => !!turn && turn.sourceKey === null;

/**
 * Phase 35: was something (a card, a question, a checklist) made in a turn a person
 * started, typed or a card they answered? Then they are looking at it in the chat:
 * it joins their Slack "waiting on you" list without a ping.
 */
export async function madeInPersonTurn(db: Db, runId: string | null | undefined): Promise<boolean> {
  if (!runId || !isUuid(runId)) return false;
  const [run] = await db
    .select({ sourceKey: tethrRouteRuns.sourceKey, source: tethrRouteRuns.invocationSource })
    .from(tethrRouteRuns)
    .where(eq(tethrRouteRuns.id, runId))
    .limit(1);
  return !!run && run.source === "chat" && (run.sourceKey === null || run.sourceKey === TETHR_CARD_ANSWER_SOURCE);
}
