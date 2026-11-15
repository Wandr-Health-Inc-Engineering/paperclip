import { eq } from "drizzle-orm";
import { heartbeatRuns, type createDb } from "@paperclipai/db";
import { turnsInFlightForTests } from "../../tethr/assistant/runner.js";

type Db = ReturnType<typeof createDb>;

const POLL_MS = 50;
/** Polls in a row with nothing running: a run that just finished still releases its lease and starts the next queued one. */
const QUIET_POLLS = 4;

async function coreRunsExecuting(db: Db): Promise<boolean> {
  const running = await db.select({ id: heartbeatRuns.id }).from(heartbeatRuns).where(eq(heartbeatRuns.status, "running")).limit(1).catch(() => []);
  return running.length > 0;
}

/**
 * Wait until no core heartbeat run is still executing and no chat turn is running
 * or queued in this process, so a suite's teardown never stops Postgres under one.
 * tethr starts both without awaiting them (an assignment, a held task released, a
 * parent's roll-up wake a heartbeat run; an approval wakes a chat turn), and they
 * keep querying after the test that started them has passed: stopping the database
 * then logs "heartbeat execution setup failed … CONNECTION_CLOSED" or ECONNRESET
 * when suites run together. Call it first in `afterAll`, before the stand-in runner
 * is taken away (a run that is still going would otherwise reach for a real one).
 * Bounded by `timeoutMs`.
 */
export async function settleBackgroundRuns(db: Db | undefined, timeoutMs = 10_000): Promise<void> {
  if (!db) return;
  const deadline = Date.now() + timeoutMs;
  let quiet = 0;
  while (quiet < QUIET_POLLS && Date.now() < deadline) {
    const busy = turnsInFlightForTests() > 0 || (await coreRunsExecuting(db));
    quiet = busy ? 0 : quiet + 1;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}
