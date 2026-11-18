// tethr watching itself. Deep health for an outside pinger and the Integrations
// page (phase 9, widened in phase 34 to see the chat), and server errors that
// reach people through the alerts (health/alerts.ts).
//
// The checks themselves are pure (health/checks.ts); this module gathers what
// they need: the database, the Claude CLI, recent chat turns, Slack, the Drive
// folder, the stores and their backup, the pause switch and the brains.

import { and, desc, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { companies, heartbeatRuns, tethrRouteRuns } from "@paperclipai/db";
import { TETHR_CARD_ANSWER_SOURCE } from "@paperclipai/shared";
import { logger } from "../middleware/logger.js";
import { raiseAlert, serverErrorAlert, shouldAlert, __resetAlertThrottle } from "./health/alerts.js";
import {
  agentsCheck,
  backupCheck,
  brainsCheck,
  chatCheck,
  CHAT_WINDOW_MINUTES,
  claudeCliCheck,
  databaseCheck,
  driveCheck,
  overallStatus,
  slackCheck,
  storesCheck,
  type BackupFacts,
  type BrainFacts,
  type HealthCheck,
  type HealthStatus,
  type SlackFacts,
  type TurnCounts,
} from "./health/checks.js";
import { MINUTE, SECOND } from "./time.js";

export { shouldAlert, __resetAlertThrottle };

/**
 * Report a server error to the people who run tethr: one Slack post and one
 * bell per hour for this kind of alert. The error's own text goes to the server
 * log only: it can quote what a person or a model wrote. Never throws.
 */
export async function reportServerError(
  db: Db,
  companyId: string,
  input: { errorClass: string; message: string; agentTag?: string },
): Promise<boolean> {
  logger.error({ companyId, errorClass: input.errorClass, agentTag: input.agentTag ?? null, detail: input.message.slice(0, 500) }, "[tethr] server error");
  return raiseAlert(db, serverErrorAlert(input.errorClass));
}

// ---- deep health -----------------------------------------------------------------

export interface DeepHealth {
  /** False when any check is bad: the route answers 503. */
  ok: boolean;
  /** The worst check. */
  status: HealthStatus;
  db: boolean;
  lastHeartbeatAgeSec: number | null;
  checkedAt: string;
  checks: HealthCheck[];
}

/** Everything the checks need, gathered once. */
export interface HealthFacts {
  database: boolean;
  claudeCli: boolean;
  /** Null when the database couldn't be asked. */
  chat: TurnCounts | null;
  slack: SlackFacts;
  drive: { configured: boolean; reachable: boolean };
  stores: { lost: number; mirrored: boolean };
  backup: BackupFacts;
  /** Null when the database couldn't be asked (the companies aren't known). */
  agents: { companies: number; paused: number } | null;
  brains: BrainFacts | null;
}

/** The checks, in the order people read them. What needs the database is left out while it is down. */
export function checksFrom(facts: HealthFacts, now: Date = new Date()): HealthCheck[] {
  return [
    databaseCheck(facts.database),
    claudeCliCheck(facts.claudeCli),
    ...(facts.brains ? [brainsCheck(facts.brains)] : []),
    ...(facts.chat ? [chatCheck(facts.chat)] : []),
    slackCheck(facts.slack),
    driveCheck(facts.drive),
    storesCheck(facts.stores),
    backupCheck(facts.backup, now),
    ...(facts.agents ? [agentsCheck(facts.agents)] : []),
  ];
}

/** The sources a model turn runs under (a card in a chat is a row too, and isn't a turn). */
const MODEL_TURN_SOURCES = ["chat-system", "tethr-study", TETHR_CARD_ANSWER_SOURCE];

/**
 * Chat turns that finished in the last `minutes`, in every company, and how
 * many failed. A turn a usage limit stopped has its own check, and one a restart
 * cut off isn't the chat failing: neither counts as failed.
 */
export async function chatTurnCounts(db: Db, minutes: number, now: Date = new Date()): Promise<TurnCounts> {
  const { TURN_CUT_OFF_ERROR, TURN_CUT_OFF_SYSTEM_ERROR, TURN_RESENT_ERROR } = await import("./assistant/restart.js");
  const [row] = await db
    .select({
      total: sql<number>`count(*)::int`,
      failed: sql<number>`(count(*) filter (where ${tethrRouteRuns.status} = 'failed' and (${tethrRouteRuns.runMeta} -> 'limit') is null and coalesce(${tethrRouteRuns.error}, '') not in (${TURN_CUT_OFF_ERROR}, ${TURN_CUT_OFF_SYSTEM_ERROR}, ${TURN_RESENT_ERROR})))::int`,
    })
    .from(tethrRouteRuns)
    .where(
      and(
        eq(tethrRouteRuns.invocationSource, "chat"),
        or(isNull(tethrRouteRuns.sourceKey), inArray(tethrRouteRuns.sourceKey, MODEL_TURN_SOURCES)),
        inArray(tethrRouteRuns.status, ["done", "failed", "stopped"]),
        gte(tethrRouteRuns.updatedAt, new Date(now.getTime() - minutes * MINUTE)),
      ),
    );
  return { total: row?.total ?? 0, failed: row?.failed ?? 0 };
}

/** Can the Claude CLI be started? Looks for the file the chat would run; never runs it. */
export async function claudeCliFound(): Promise<boolean> {
  const { ensureCommandResolvable, ensurePathInEnv } = await import("@paperclipai/adapter-utils/server-utils");
  return ensureCommandResolvable(process.env.TETHR_CLAUDE_CODE_BIN || "claude", process.cwd(), ensurePathInEnv({ ...process.env })).then(
    () => true,
    () => false,
  );
}

/** How long after a start the Slack connection may still be on its way. */
const SLACK_STARTING_MS = 2 * MINUTE;

async function slackFacts(): Promise<SlackFacts> {
  const slack = await import("./slack.js");
  const socket = slack.slackSocketState();
  return {
    botToken: Boolean(slack.slackBotToken()),
    // A token saved after the start counts too: Socket Mode is wanted, and it isn't up until a restart.
    socketMode: socket.enabled || Boolean(process.env.SLACK_APP_TOKEN?.trim()),
    socketConnected: socket.connected,
    starting: process.uptime() * SECOND < SLACK_STARTING_MS,
    signingSecret: Boolean(process.env.SLACK_SIGNING_SECRET?.trim()),
    filesBlocked: (await import("./slack-client.js")).slackFilesBlockedSince() !== null,
  };
}

async function driveFacts(): Promise<HealthFacts["drive"]> {
  const { mirrorDir } = await import("./mirror.js");
  return { configured: Boolean(process.env.TETHR_MIRROR_DIR?.trim()), reachable: mirrorDir() !== null };
}

async function storeFacts(companyIds: string[]): Promise<HealthFacts["stores"]> {
  const { instanceStores } = await import("./reset.js");
  const { lostFor, storeLoss, storeMirror } = await import("./store-file.js");
  // With the database down the companies aren't known: a marker beside a store still says it was lost.
  const isLost = (ref: { name: string; envVar: string }) => (companyIds.length ? companyIds.some((id) => lostFor(ref, id) !== null) : storeLoss(ref) !== null);
  return { lost: instanceStores().filter(isLost).length, mirrored: storeMirror() !== null };
}

async function backupFacts(): Promise<BackupFacts> {
  const { backupStatus } = await import("./backup.js");
  const status = backupStatus();
  const copy = !status.copyDir ? "none" : status.copyError || !status.lastCopy ? "failing" : "ok";
  return { lastAt: status.last?.at ?? null, copy };
}

async function agentFacts(companyIds: string[]): Promise<NonNullable<HealthFacts["agents"]>> {
  const { isAgentsPaused } = await import("./throttle.js");
  return { companies: companyIds.length, paused: companyIds.filter((id) => isAgentsPaused(id)).length };
}

async function brainFacts(db: Db, companyIds: string[], now: Date): Promise<BrainFacts> {
  const { companyKey, listLogins } = await import("./assistant/logins.js");
  const { activeHolds } = await import("./assistant/limits.js");
  const { keyBudgetHold, keyMonth } = await import("./assistant/brains.js");
  const { allBrainsOut } = await import("./assistant/usage.js");
  const facts: BrainFacts = { logins: 0, signedOut: 0, keySet: Boolean(companyKey()), onHold: 0, allOut: false };
  for (const companyId of companyIds) {
    const logins = listLogins(companyId);
    // The key at its monthly limit is worked out from the month's runs, not stored as a hold.
    const keyOut = keyBudgetHold(await keyMonth(db, companyId, now), now);
    facts.logins += logins.length;
    facts.signedOut += logins.filter((login) => login.status?.signedIn === false).length;
    facts.onHold += new Set(activeHolds(companyId, now).map((hold) => hold.brain)).size + (keyOut ? 1 : 0);
    if (allBrainsOut(companyId, { keyOut, now })) facts.allOut = true;
  }
  return facts;
}

async function databaseAnswers(db: Db): Promise<boolean> {
  return db.execute(sql`select 1`).then(
    () => true,
    () => false,
  );
}

/** A fact that couldn't be gathered is logged and read as its unknown value; one broken check never hides the rest. */
async function orElse<T>(what: string, gather: () => Promise<T>, unknown: T): Promise<T> {
  try {
    return await gather();
  } catch (err) {
    logger.warn({ err }, `[tethr] health: ${what} couldn't be checked`);
    return unknown;
  }
}

export async function gatherHealthFacts(db: Db, now: Date = new Date()): Promise<HealthFacts> {
  const database = await databaseAnswers(db);
  const companyIds = database ? await orElse("the companies", async () => (await db.select({ id: companies.id }).from(companies)).map((c) => c.id), [] as string[]) : [];
  return {
    database,
    claudeCli: await orElse("the Claude CLI", claudeCliFound, false),
    chat: database ? await orElse("chat turns", () => chatTurnCounts(db, CHAT_WINDOW_MINUTES, now), null) : null,
    slack: await slackFacts(),
    drive: await driveFacts(),
    stores: await orElse("the stores", () => storeFacts(companyIds), { lost: 0, mirrored: false }),
    backup: await orElse("the backups", backupFacts, { lastAt: null, copy: "none" as const }),
    agents: database ? await orElse("the pause switch", () => agentFacts(companyIds), null) : null,
    brains: database ? await orElse("the brains", () => brainFacts(db, companyIds, now), null) : null,
  };
}

async function lastHeartbeatAgeSec(db: Db, now: Date): Promise<number | null> {
  const [row] = await db.select({ createdAt: heartbeatRuns.createdAt }).from(heartbeatRuns).orderBy(desc(heartbeatRuns.createdAt)).limit(1);
  return row?.createdAt ? Math.round((now.getTime() - new Date(row.createdAt).getTime()) / 1000) : null;
}

/** An answer is kept this long: the address is public, and a pinger asks once a minute at most. */
const HEALTH_CACHE_MS = 10 * SECOND;
let cached: { at: number; health: DeepHealth } | null = null;

/** Test-only: forget the kept answer. */
export function __resetHealthCache(): void {
  cached = null;
}

/**
 * Deep health: every check, the worst status, and whether an outside pinger
 * should read tethr as up (`ok` is false when any check is bad). `fresh` skips
 * the kept answer (the watcher asks that way).
 */
export async function deepHealthCheck(db: Db, opts: { fresh?: boolean; now?: Date } = {}): Promise<DeepHealth> {
  const now = opts.now ?? new Date();
  if (!opts.fresh && cached && now.getTime() - cached.at < HEALTH_CACHE_MS) return cached.health;
  const facts = await gatherHealthFacts(db, now);
  const checks = checksFrom(facts, now);
  const status = overallStatus(checks);
  const health: DeepHealth = {
    ok: status !== "bad",
    status,
    db: facts.database,
    lastHeartbeatAgeSec: facts.database ? await orElse("the last heartbeat", () => lastHeartbeatAgeSec(db, now), null) : null,
    checkedAt: now.toISOString(),
    checks,
  };
  cached = { at: now.getTime(), health };
  return health;
}
