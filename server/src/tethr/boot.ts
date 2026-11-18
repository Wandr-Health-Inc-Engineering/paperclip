import type { Db } from "@paperclipai/db";

// Tethr's startup work (auto-seed, boot heals, Slack Socket Mode), imported by
// server startup (src/index.ts). Keep this module's top level free of static
// imports beyond types: everything loads lazily inside maybeAutoSeed, so core
// tests that mock @paperclipai/db with a partial export list can import the
// server entry without knowing every table Tethr touches.

/**
 * Phase 34. Awaited by server startup BEFORE anything is served or scheduled:
 * the instance stores (and the built-in memory files) are restored from their
 * mirror in Postgres when a file is missing or unreadable, and every store file
 * is sent to the mirror. A file that can be read is never changed. Then the
 * schedules missed while the server was off are sorted (missed-schedules.ts),
 * before core's scheduler makes its first tick. Never throws: a failure here is
 * logged and the server starts anyway.
 */
export async function prepareTethr(db: Db): Promise<void> {
  if (process.env.VITEST || process.env.NODE_ENV === "test") return;
  const { logger } = await import("../middleware/logger.js");
  try {
    await restoreAndMirrorStores(db);
  } catch (err) {
    logger.error({ err }, "[tethr] preparing the stores at boot failed");
  }
  try {
    const { sortMissedSchedules } = await import("./missed-schedules.js");
    await sortMissedSchedules(db);
  } catch (err) {
    logger.error({ err }, "[tethr] sorting the schedules missed while the server was off failed");
  }
}

/** The stores' boot step (a test calls it to stand in for a restart). */
export async function restoreAndMirrorStores(db: Db): Promise<{ restored: string[]; lost: string[]; mirrored: string[]; memoryFilesRestored: number }> {
  const { instanceStores } = await import("./reset.js");
  const { prepareStores } = await import("./store-mirror.js");
  const prepared = await prepareStores(db, instanceStores());
  const { builtinMemoryRoot } = await import("./hermes/memory-layer.js");
  const { mirrorAllMemoryFiles, restoreMemoryFiles } = await import("./hermes/memory-mirror.js");
  const { companies } = await import("@paperclipai/db");
  const companyIds = new Set((await db.select({ id: companies.id }).from(companies)).map((c) => c.id));
  const memoryFilesRestored = await restoreMemoryFiles(builtinMemoryRoot(), (id) => companyIds.has(id));
  await mirrorAllMemoryFiles(builtinMemoryRoot(), (id) => companyIds.has(id));
  return { ...prepared, memoryFilesRestored };
}

/**
 * Startup auto-seed. The seed module is loaded lazily (and never under test)
 * so core tests that mock @paperclipai/db with a partial export list are not
 * forced to know about every table the seeder touches.
 */
export async function maybeAutoSeed(db: Db): Promise<void> {
  if (process.env.VITEST || process.env.NODE_ENV === "test") return;
  const seed = await import("./seed/seed.js");
  await seed.maybeAutoSeed(db);
  await reapOrphanedRouteRuns(db);
  await healInboxApprovedOutputs(db);
  const { healTethrRoutingCopy, healSystemAgentParents } = await import("./seed/tethr-core.js");
  await healTethrRoutingCopy(db);
  await healSystemAgentParents(db);
  // Phase 27: team agents made before icons followed the job.
  const { healTeamIcons } = await import("./team.js");
  await healTeamIcons(db).catch(() => 0);
  // Phase 30: a spending cap a person set in one agent's own settings becomes its
  // connection's one approved budget (the lowest, so nobody may spend more than before).
  const { healBudgets } = await import("./facts/budget.js");
  await healBudgets(db).catch(() => 0);
  // Phase 33: agents that already used this Mac's connectors keep them on a one-admin install (recorded once).
  const { healImpliedLoans } = await import("./connections/owners.js");
  await healImpliedLoans(db).catch(() => undefined);
  // The learner's rebuild (2026-11-10): an older @sage gets its new mission and
  // pace; a study a restart cut short is closed.
  const { healLearner } = await import("./learn/learner.js");
  await healLearner(db).catch(() => 0);
  const { healStudies } = await import("./learn/study.js");
  await healStudies(db).catch(() => 0);
  // Phase 30: a recorded change marks the notes it may have outdated, and counts as
  // evidence for replacing a note in the turn that made it.
  const { linkChangesToMemory } = await import("./facts/memory-link.js");
  linkChangesToMemory(db);
  // Memory without a ceiling: today's notes into the notes table, then the always-loaded set curated.
  const { healMemoryNotes } = await import("./memory/notes.js");
  await healMemoryNotes(db).catch(() => 0);
  // The goals interview now runs in the main chat; fold an older side-chat one in.
  const { foldInterviewsIntoMainChats } = await import("./main-chat.js");
  await foldInterviewsIntoMainChats(db).catch(() => {});
  // Phase 34: once an hour, the stores and memory files into one archive beside the
  // database backups, and a copy off the machine when TETHR_BACKUP_COPY_DIR is set.
  // A backup that didn't run reaches people (health/alerts.ts: one Slack post and one bell an hour).
  const { startBackups } = await import("./backup.js");
  const { backupCopyFailedAlert, backupFailedAlert, raiseAlert } = await import("./health/alerts.js");
  startBackups(db, (what) => void raiseAlert(db, what === "copy" ? backupCopyFailedAlert() : backupFailedAlert()));
  // Start Slack Socket Mode if configured (SLACK_APP_TOKEN) — lets tag/DM reach
  // a local server with no public URL. No-op when the token is unset.
  const { startSlackSocketMode } = await import("./slack.js");
  void startSlackSocketMode(db);
  // Phase 21: watch Slack conversations, goals and quiet stretches for ideas.
  const { startWatch } = await import("./watch.js");
  startWatch(db);
  // Phase 24: tethr acts on its own (check-ins, daily review) once switched on.
  const { startBrain } = await import("./team-brain.js");
  startBrain(db);
  // Phase 25: past chat turns into Hermes (only for companies that use it).
  const { startMemoryIndexer } = await import("./hermes/indexer.js");
  startMemoryIndexer(db);
  // Phase 26.3: tethr's Inbox (the Drive's 00 Inbox folder), once a minute.
  const { startInboxWatcher } = await import("./inbox/pipeline.js");
  startInboxWatcher(db);
  // Growth map level-ups: a bell notification, and the sidebar's Skills item marked (the
  // map is the Skills page since 2026-11-11).
  const { startLevelWatch } = await import("./growth-map/levels.js");
  startLevelWatch(db);
  // Phase 32: a brain that ran out of usage is held until its reset; holds lift once a minute.
  const { startLimitWatch } = await import("./assistant/brains.js");
  startLimitWatch(db);
  // Phase 34: once a minute tethr reads its own health; chat turns that keep failing and a check
  // that stays bad reach Slack and the bell.
  const { startHealthWatch } = await import("./health/watch.js");
  startHealthWatch(db);
  // Phase 35: one living "waiting on you" Slack message per person, kept current.
  const { startWaitingWatch } = await import("./slack-waiting.js");
  startWaitingWatch(db);
}

/**
 * A route run only makes progress inside a live process. Any run still open at
 * boot was interrupted by a restart or crash. Phase 34 (assistant/restart.ts):
 * a person's message that was still waiting runs again, a turn that was running
 * is marked cut off (with "Send again" for a person's own message), and the
 * rest fail with a clear reason. Best-effort — never blocks boot.
 */
/**
 * Heal outputs approved through the (now retired) core Inbox. Its Approve
 * button flipped the core `approvals` row to "approved" without ever calling
 * gating.decide — so the human's decision landed in the DB but the output
 * stayed "gated" and never published/applied. Re-run the decision through the
 * real path. Idempotent: a healed output leaves "gated", so it never matches
 * again. Best-effort — never blocks boot.
 *
 * Core's approve route asks only for access to the company, so an approved row
 * proves nothing by itself (security audit 2026-11-13, A1). The repair applies
 * one only when the person who approved it there may decide that card by
 * tethr's own rights (card-rights.ts), and in their name; any other row goes
 * back to pending and the card keeps waiting.
 */
export async function healInboxApprovedOutputs(db: Db): Promise<void> {
  try {
    const { approvals, tethrOutputs } = await import("@paperclipai/db");
    const { and, eq, isNotNull } = await import("drizzle-orm");
    const desynced = await db
      .select({ output: tethrOutputs, decidedByUserId: approvals.decidedByUserId })
      .from(tethrOutputs)
      .innerJoin(approvals, eq(approvals.id, tethrOutputs.approvalId))
      .where(
        and(
          eq(tethrOutputs.status, "gated"),
          isNotNull(tethrOutputs.approvalId),
          eq(approvals.status, "approved"),
        ),
      );
    if (!desynced.length) return;
    const { gatingService } = await import("./gating.js");
    const { cardRightsService } = await import("./card-rights.js");
    const { whoIsUser } = await import("./identity.js");
    const { logger } = await import("../middleware/logger.js");
    const gating = gatingService(db);
    const rights = cardRightsService(db);
    for (const { output, decidedByUserId } of desynced) {
      try {
        const decider = decidedByUserId ? await whoIsUser(db, output.companyId, decidedByUserId) : null;
        const may = decider ? (await rights.decideViews(output.companyId, decider.who, [output], { deciding: true })).get(output.id)?.can === true : false;
        if (!decider || !decidedByUserId || !may) {
          await db
            .update(approvals)
            .set({ status: "pending", decidedByUserId: null, decisionNote: null, decidedAt: null, updatedAt: new Date() })
            .where(eq(approvals.id, output.approvalId!));
          logger.warn({ outputId: output.id, title: output.title }, "tethr: a card approved through core by someone who may not decide it waits again");
          continue;
        }
        await gating.decide({
          companyId: output.companyId,
          outputId: output.id,
          decision: "approve",
          reviewer: decidedByUserId,
          decidedBy: decider.member ? { memberId: decider.member.id, name: decider.member.name } : null,
          note: "Approved earlier via the core Inbox (which never applied); re-run through gating.",
        });
        logger.info({ outputId: output.id, title: output.title }, "tethr: healed inbox-approved output");
      } catch (err) {
        logger.warn({ err, outputId: output.id }, "tethr: inbox-heal failed for output");
      }
    }
  } catch {
    // best-effort cleanup — a failure here must not block startup
  }
}

async function reapOrphanedRouteRuns(db: Db): Promise<void> {
  try {
    const { processStartedAt, recoverTurnsAfterRestart } = await import("./assistant/restart.js");
    await recoverTurnsAfterRestart(db, { startedBefore: processStartedAt() });
  } catch {
    // best-effort cleanup — a failure here must not block startup
  }
}
