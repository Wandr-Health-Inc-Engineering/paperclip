import type { Db } from "@paperclipai/db";
import { answerQuestion, answerText, getQuestion, QuestionInputError, type Question } from "./assistant/questions.js";
import { logFailure } from "./best-effort.js";
import { cardRightsService } from "./card-rights.js";
import { answeredByText, ownChatsService } from "./own-chats.js";
import { canAnswer, canChangeAgent, type Who } from "./rights.js";
import { reopenForWaiting, settleConnectionCard, stillMissing } from "./team-needs.js";

// Answering a question card, one path for every door (phase 35): the app's
// Needs you and chat cards, and a reply in Slack ("4037 yes"). The same rights,
// the same connection checks, and the answer goes into the chat that asked:
// in the answerer's own chat as their message, in anyone else's as a turn tethr
// starts there naming who answered (security re-review R4).

/** Who is answering: their rights, their row on the team, and how the record names them. */
export interface QuestionAnswerer extends Who {
  name: string | null;
  /** What the record keeps as "by": a sign-in id, or "<name> (Slack)". */
  by: string;
  /** Core's user id, when there is one (the turn records it). */
  userId: string | null;
}

/** Refused: the person may not answer this one (403), or it can't be answered like that (409). */
export class AnswerRefused extends Error {
  constructor(
    message: string,
    readonly status: 403 | 409,
  ) {
    super(message);
  }
}

/** Is this person allowed to answer it? Null when they are, else the refusal. */
export async function answerRefusal(db: Db, companyId: string, who: Who, item: Pick<Question, "agentTag" | "runId" | "threadId">): Promise<string | null> {
  if (who.role === "admin" || canAnswer(who, await cardRightsService(db).askFactsFor(companyId, item))) return null;
  return item.agentTag ? `Only an admin or ${item.agentTag}'s person can answer this.` : "Only an admin or the person this was put to can answer it.";
}

/**
 * Answer a question card as this person. Throws AnswerRefused. Returns the
 * answered question, how many held tasks started (a connection card), and the
 * turn its answer started in that chat (none when held work started instead).
 */
export async function answerQuestionAs(
  db: Db,
  companyId: string,
  answerer: QuestionAnswerer,
  questionId: string,
  input: { choice?: unknown; comment?: unknown },
): Promise<{ question: Question; startedTasks: number; ids: { routeRunId: string; threadId: string } | null }> {
  const asked = getQuestion(companyId, questionId);
  if (asked) {
    const refusal = await answerRefusal(db, companyId, answerer, asked);
    if (refusal) throw new AnswerRefused(refusal, 403);
  }
  const choice = typeof input.choice === "string" ? input.choice : "";
  let startedTasks = 0;
  let stillWaiting: string[] = [];
  let question: Question;
  try {
    // A connection card settles the need before it closes, so a "connected" that
    // isn't true yet leaves the card open and says what's still missing.
    if (asked?.status === "open" && asked.connection && (choice === "connected" || choice === "without" || choice === "grant" || choice === "grant_auto")) {
      // "Give it access" is for an agent's card about a connection that works.
      if ((choice === "grant" || choice === "grant_auto") && !asked.agentTag) throw new QuestionInputError("Only an agent's card can give access.");
      // Giving a tool changes the agent's settings: its person or an admin, not merely whoever was asked.
      if ((choice === "grant" || choice === "grant_auto") && !canChangeAgent(answerer, await cardRightsService(db).askFactsFor(companyId, asked))) {
        throw new AnswerRefused(`Only an admin or ${asked.agentTag}'s person can give it access.`, 403);
      }
      const missing = choice !== "without" ? stillMissing(companyId, asked.connection.key) : null;
      if (missing) throw new QuestionInputError(missing);
      // A card several agents wait on (phase 36): "carry on without it" settles the ones this person may change.
      const mayChange = (agent: { owner?: { memberId: string } | null }) => canChangeAgent(answerer, { ownerMemberId: agent.owner?.memberId ?? null });
      ({ startedTasks, stillWaiting } = await settleConnectionCard(db, companyId, asked, choice, { userId: answerer.userId, mayChange }));
    }
    question = await answerQuestion(companyId, questionId, { choice: input.choice, comment: input.comment, by: answerer.by, memberId: answerer.memberId, name: answerer.name });
    if (stillWaiting.length && asked?.connection) {
      await reopenForWaiting(db, companyId, asked.connection.key, stillWaiting).catch(logFailure("a connection card for the agents still waiting", { questionId }));
    }
  } catch (err) {
    if (err instanceof QuestionInputError) throw new AnswerRefused(err.message, 409);
    const { TeamInputError } = await import("./team-spec.js");
    if (err instanceof TeamInputError) throw new AnswerRefused(err.message, 409);
    throw err;
  }
  // Work that was waiting on it has started: the news rides along as a note, not as a second turn.
  if (startedTasks > 0) return { question, startedTasks, ids: null };
  const ids = await sendCardAnswer(db, companyId, answerer, question.threadId, answerText(question));
  return { question, startedTasks, ids };
}

/**
 * An answer given on a card goes into the chat that asked. In the answerer's own
 * chat it is their turn; in anyone else's it is a turn tethr starts there for
 * that chat's owner, naming who answered.
 */
export async function sendCardAnswer(db: Db, companyId: string, answerer: Pick<QuestionAnswerer, "role" | "memberId" | "name" | "userId">, threadId: string, text: string) {
  const { getAssistantRunner } = await import("./assistant/runner.js");
  const runner = getAssistantRunner(db);
  if (await ownChatsService(db).owns(companyId, answerer, threadId)) {
    return runner.send({ companyId, threadId, text, kind: "card", requestedByUserId: answerer.userId, fromMemberId: answerer.memberId });
  }
  return runner.send({ companyId, threadId, kind: "system", text: answeredByText(answerer.name ?? "Someone on the team", text) });
}
