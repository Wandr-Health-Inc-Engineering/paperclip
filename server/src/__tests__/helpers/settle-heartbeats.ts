import { eq } from "drizzle-orm";
import { heartbeatRuns, type createDb } from "@paperclipai/db";

type Db = ReturnType<typeof createDb>;

const POLL_MS = 50;
/** Polls in a row with nothing running: a run that just finished still releases its lease and starts the next queued one. */
const QUIET_POLLS = 4;

/**
 * Wait until no core heartbeat run is still executing, so a suite's teardown never
 * stops Postgres under one. tethr wakes core runs without awaiting them (an
 * assignment, a held task released, a parent's roll-up), and they keep querying
 * after the test that started them has passed: stopping the database then logs
 * "heartbeat execution setup failed … CONNECTION_CLOSED" when suites run together.
 * Call it first in `afterAll`, before the stand-in runner is taken away (a run
 * that is still going would otherwise reach for a real one). Bounded by `timeoutMs`.
 */
export async function settleHeartbeatRuns(db: Db | undefined, timeoutMs = 10_000): Promise<void> {
  if (!db) return;
  const deadline = Date.now() + timeoutMs;
  let quiet = 0;
  while (quiet < QUIET_POLLS && Date.now() < deadline) {
    const running = await db
      .select({ id: heartbeatRuns.id })
      .from(heartbeatRuns)
      .where(eq(heartbeatRuns.status, "running"))
      .limit(1)
      .catch(() => []);
    quiet = running.length ? 0 : quiet + 1;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}
