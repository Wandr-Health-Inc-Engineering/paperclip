import { and, asc, eq, inArray } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrRouteRuns, tethrTurnSlackTargets } from "@paperclipai/db";
import { isTethrPersonTurn, TETHR_CARD_ANSWER_SOURCE } from "@paperclipai/shared";
import { logger } from "../../middleware/logger.js";
import { logFailure } from "../best-effort.js";
import { personTurnSql } from "../person-turns.js";
import { selfApiUrl } from "../self-url.js";
import { MINUTE, SECOND } from "../time.js";
import type { SlackReplyTarget } from "./gate.js";

// Work that survives a restart (phase 34). The runner's queue lives in memory,
// but each waiting message is already a row in tethr_route_runs. At boot:
// - a person's message that was still waiting goes back in its chat's queue, in
//   order, and runs;
// - a turn that was running is marked failed and says plainly it was cut off; a
//   person's own message can be sent again from the chat;
// - a turn that would have answered in Slack says so in that Slack conversation
//   (the reply target is kept in tethr_turn_slack_targets while a turn is open);
// - a turn tethr started itself (a task, a check-in, a private turn, a study
//   step) fails closed: its prompt or its waiter lived in memory only.

/** A person's message that was running when the server stopped. The chat offers "Send again". */
export const TURN_CUT_OFF_ERROR = "tethr restarted while it was working on this, so it was cut off. Send it again to carry on.";
/** A turn tethr started itself that a restart ended. Nothing to send again. */
export const TURN_CUT_OFF_SYSTEM_ERROR = "tethr restarted while this was running, so it was cut off.";
/** The cut-off message after its person sent it again. */
export const TURN_RESENT_ERROR = "tethr restarted while it was working on this. It was sent again.";
/** The classic engine's runs (and anything that isn't a chat turn). */
const RUN_INTERRUPTED_ERROR = "Interrupted — the server restarted while this run was in progress.";
const SLACK_CUT_OFF_LINE = "tethr restarted while it was working on this, so it was cut off. Send it again to carry on.";

const OPEN_STATUSES = ["routing", "working", "queued", "running"];

type RunRow = typeof tethrRouteRuns.$inferSelect;

/** A person's own chat message, typed or a card they answered (not a turn tethr started, not a card tethr posted). */
const isPersonMessage = (run: Pick<RunRow, "invocationSource" | "sourceKey">) => run.invocationSource === "chat" && isTethrPersonTurn(run.sourceKey);

/** The chat shows "Send again" on this run. */
export function isCutOffTurn(run: Pick<RunRow, "invocationSource" | "sourceKey" | "status" | "error">): boolean {
  return isPersonMessage(run) && run.status === "failed" && run.error === TURN_CUT_OFF_ERROR;
}

/** Keep where a Slack turn answers until the turn ends (best effort). */
export async function rememberSlackTarget(db: Db, companyId: string, runId: string, target: SlackReplyTarget): Promise<void> {
  await db
    .insert(tethrTurnSlackTargets)
    .values({ runId, companyId, target })
    .onConflictDoUpdate({ target: tethrTurnSlackTargets.runId, set: { target } })
    .catch(logFailure("keeping a Slack turn's reply target", { runId }));
}

export async function forgetSlackTarget(db: Db, runId: string): Promise<void> {
  await db.delete(tethrTurnSlackTargets).where(eq(tethrTurnSlackTargets.runId, runId)).catch(logFailure("dropping a Slack turn's reply target", { runId }));
}

async function slackTargetsOf(db: Db, runIds: string[]): Promise<Map<string, SlackReplyTarget>> {
  if (!runIds.length) return new Map();
  const rows = await db.select().from(tethrTurnSlackTargets).where(inArray(tethrTurnSlackTargets.runId, runIds));
  return new Map(rows.map((r) => [r.runId, r.target]));
}

export interface WaitingTurn {
  runId: string;
  companyId: string;
  threadId: string;
  slack?: SlackReplyTarget;
}

export interface RestartRecovery {
  /** People's messages that were still waiting: back in their queues, oldest first. */
  resumed: WaitingTurn[];
  /** People's messages that were running: marked cut off, with "Send again". */
  cutOff: string[];
  /** Everything else that was open: failed closed. */
  failed: string[];
  /** Slack conversations told their turn was cut off. */
  slackTold: number;
}

async function markFailed(db: Db, ids: string[], error: string): Promise<void> {
  if (!ids.length) return;
  await db
    .update(tethrRouteRuns)
    .set({ status: "failed", error, updatedAt: new Date() })
    .where(and(inArray(tethrRouteRuns.id, ids), inArray(tethrRouteRuns.status, OPEN_STATUSES)));
}

/**
 * Sort out the runs a restart left open. Returns the people's messages to put
 * back in their queues (the caller hands them to the runner once the server
 * listens). `tellSlack` posts the cut-off line; it never throws.
 */
export async function recoverOpenRuns(db: Db, tellSlack: (target: SlackReplyTarget, text: string) => Promise<unknown>): Promise<RestartRecovery> {
  const open = await db.select().from(tethrRouteRuns).where(inArray(tethrRouteRuns.status, OPEN_STATUSES)).orderBy(asc(tethrRouteRuns.createdAt), asc(tethrRouteRuns.id));
  const targets = await slackTargetsOf(
    db,
    open.map((r) => r.id),
  );
  const waiting = open.filter((r) => r.status === "queued" && isPersonMessage(r));
  const cutOff = open.filter((r) => r.status === "running" && isPersonMessage(r));
  const chatSystem = open.filter((r) => r.invocationSource === "chat" && !isPersonMessage(r));
  const classic = open.filter((r) => r.invocationSource !== "chat");

  await markFailed(db, cutOff.map((r) => r.id), TURN_CUT_OFF_ERROR);
  await markFailed(db, chatSystem.map((r) => r.id), TURN_CUT_OFF_SYSTEM_ERROR);
  await markFailed(db, classic.map((r) => r.id), RUN_INTERRUPTED_ERROR);

  // A turn that would have answered in Slack says it was cut off, once, where it was asked.
  let slackTold = 0;
  for (const run of [...cutOff, ...chatSystem]) {
    const target = targets.get(run.id);
    if (!target) continue;
    await tellSlack(target, SLACK_CUT_OFF_LINE).catch(logFailure("telling Slack a turn was cut off", { runId: run.id }));
    await forgetSlackTarget(db, run.id);
    slackTold += 1;
  }

  return {
    resumed: waiting.map((r) => ({ runId: r.id, companyId: r.companyId, threadId: r.threadId ?? r.id, ...(targets.has(r.id) ? { slack: targets.get(r.id)! } : {}) })),
    cutOff: cutOff.map((r) => r.id),
    failed: [...chatSystem, ...classic].map((r) => r.id),
    slackTold,
  };
}

/** Wait until this server answers on its own address (a resumed turn's approval hook calls it). Gives up after a minute. */
async function serverListening(): Promise<void> {
  const deadline = Date.now() + MINUTE;
  while (Date.now() < deadline) {
    const up = await fetch(`${selfApiUrl()}/api/health`, { signal: AbortSignal.timeout(2 * SECOND) }).then(
      (res) => res.ok,
      () => false,
    );
    if (up) return;
    await new Promise((resolve) => setTimeout(resolve, SECOND));
  }
}

/**
 * Boot: close what a restart cut off and run what was still waiting. A test
 * passes `waitForServer: false` (its runner has a fake Claude and no hooks).
 */
export async function recoverTurnsAfterRestart(db: Db, opts: { waitForServer?: boolean } = {}): Promise<RestartRecovery> {
  const { postToSlackTarget } = await import("../slack-chat.js");
  const recovery = await recoverOpenRuns(db, postToSlackTarget);
  if (recovery.resumed.length || recovery.cutOff.length || recovery.failed.length) {
    logger.info(
      { resumed: recovery.resumed.length, cutOff: recovery.cutOff.length, failed: recovery.failed.length, slackTold: recovery.slackTold },
      "[tethr] open runs sorted out after a restart",
    );
  }
  if (recovery.resumed.length) {
    const { getAssistantRunner } = await import("./runner.js");
    const resume = async (wait: boolean) => {
      if (wait) await serverListening();
      await getAssistantRunner(db).resume(recovery.resumed);
    };
    // The rest of boot doesn't wait for the listener.
    if (opts.waitForServer === false) await resume(false);
    else void resume(true).catch(logFailure("running the messages that waited through a restart"));
  }
  return recovery;
}

/**
 * "Send again" on a cut-off message: the same words (and attached files) go to
 * the same chat as a new turn. Null when the run isn't a cut-off message of this
 * company, or was already sent again. The claim is one update, so two taps can't
 * both send.
 */
export async function resendCutOffTurn(
  db: Db,
  send: (input: { companyId: string; threadId: string; text: string; kind: "user" | "card"; requestedByUserId: string | null }) => Promise<{ routeRunId: string; threadId: string }>,
  input: { companyId: string; runId: string; userId: string | null },
): Promise<{ routeRunId: string; threadId: string } | null> {
  const cutOffMessage = and(
    eq(tethrRouteRuns.id, input.runId),
    eq(tethrRouteRuns.companyId, input.companyId),
    eq(tethrRouteRuns.invocationSource, "chat"),
    personTurnSql(),
    eq(tethrRouteRuns.status, "failed"),
  );
  const [claimed] = await db
    .update(tethrRouteRuns)
    .set({ error: TURN_RESENT_ERROR, updatedAt: new Date() })
    .where(and(cutOffMessage, eq(tethrRouteRuns.error, TURN_CUT_OFF_ERROR)))
    .returning();
  if (!claimed) return null;
  try {
    return await send({ companyId: input.companyId, threadId: claimed.threadId ?? claimed.id, text: claimed.requestText, kind: claimed.sourceKey === TETHR_CARD_ANSWER_SOURCE ? "card" : "user", requestedByUserId: input.userId });
  } catch (err) {
    // The new turn never started: the message can be sent again.
    await db.update(tethrRouteRuns).set({ error: TURN_CUT_OFF_ERROR }).where(cutOffMessage);
    throw err;
  }
}
