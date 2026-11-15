import { and, count, desc, eq, gte, inArray, max, or } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { issues, routineTriggers, tethrOutputs, tethrRouteRuns } from "@paperclipai/db";
import type { ActivityAgent, ActivityConnection, ActivityContext, ActivityNodes, ActivityPerson, ActivityTethr } from "@paperclipai/shared/tethr-activity";
import { effectiveSettings, SETTINGLESS_TOOLS, settingsOwner } from "../agent-settings.js";
import { openChecklists } from "../assistant/checklists.js";
import { openQuestions } from "../assistant/questions.js";
import { ROTATE_CONTEXT_TOKENS, STUDY_TURN_SOURCE } from "../assistant/runner.js";
import * as chats from "../chats.js";
import { approvedBudget } from "../facts/budget.js";
import { peekAccount, readAccount, spendingConnections } from "../facts/live.js";
import { connectionOwner } from "../facts/owners.js";
import { getIntegrations } from "../integrations.js";
import { personTurnSql } from "../person-turns.js";
import { logFailure } from "../best-effort.js";
import { spendAdapterFor } from "../spend/adapters.js";
import { spentThisMonth } from "../spend/log.js";
import { scheduleShort } from "../team-spec.js";
import { AGENT_REPORT_SOURCE } from "../team-report.js";
import { unmetOwnNeeds, type TeamAgent } from "../team.js";
import { DAY } from "../time.js";
import type { Actor, Cast, Member } from "./cast.js";

// The live team map's nodes (phase 30b): who is on the map and what state each
// is in right now, from tethr's own records. Names and counts only.

const OPEN_TASK_STATUSES = ["todo", "in_progress", "blocked", "in_review"];
const ACTIVE_RUN = ["queued", "running"];
const PENDING_CARD = ["gated", "changes_requested"];
/** A turn that failed keeps its agent marked for this long, unless it has run again since. */
const FAILURE_SHOWN_FOR = DAY;

/** "Sam Rivera" → "SR"; one name → its first two letters. */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return `${words[0]![0]}${words[words.length - 1]![0]}`.toUpperCase();
}

/** How full a chat's session is, against the size at which tethr starts a fresh one. */
export function contextOf(companyId: string, threadId: string): ActivityContext | null {
  const tokens = chats.getSession(companyId, threadId)?.contextTokens ?? 0;
  if (tokens <= 0) return null;
  return { tokens, limit: ROTATE_CONTEXT_TOKENS, fill: Math.min(1, tokens / ROTATE_CONTEXT_TOKENS) };
}

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim().slice(0, 60) : null);

/**
 * The model and effort a chat last ran on. Runs record that in a `run_meta`
 * column once model settings exist; until then there is nothing to read.
 */
export async function runsOnOf(db: Db, companyId: string, threadId: string): Promise<ActivityTethr["runsOn"]> {
  const [row] = await db
    .select()
    .from(tethrRouteRuns)
    .where(and(eq(tethrRouteRuns.companyId, companyId), eq(tethrRouteRuns.threadId, threadId), or(personTurnSql(), eq(tethrRouteRuns.sourceKey, "chat-system"))))
    .orderBy(desc(tethrRouteRuns.createdAt))
    .limit(1);
  const meta = (row as { runMeta?: unknown } | undefined)?.runMeta;
  if (!meta || typeof meta !== "object") return null;
  const { model, effort } = meta as { model?: unknown; effort?: unknown };
  return text(model) || text(effort) ? { model: text(model), effort: text(effort) } : null;
}

/** One thing that waits on a person: an approval card, a question, a checklist. */
interface Ask {
  by: Actor;
  at: Date;
  /** A connection card: the agent can't run until it's sorted. */
  connection: boolean;
}

interface Facts {
  running: Map<string, Date>;
  asks: Ask[];
  openTasks: Map<string, number>;
  nextRun: Map<string, Date>;
  lastReport: Map<string, Date>;
  failedAt: Map<string, Date>;
  runsToday: Map<string, number>;
  mainRunSince: Date | null;
}

async function gatherFacts(db: Db, cast: Cast, now: Date): Promise<Facts> {
  const { companyId } = cast;
  const ids = cast.roster.map((a) => a.agentId);
  const routineIds = cast.roster.map((a) => a.routineId).filter((id): id is string => !!id);
  const dayAgo = new Date(now.getTime() - DAY);
  const regularTurn = or(personTurnSql(), inArray(tethrRouteRuns.sourceKey, ["chat-system", STUDY_TURN_SOURCE]));
  const none = Promise.resolve([] as never[]);
  const [active, cards, tasks, triggers, reports, latest, today] = await Promise.all([
    db
      .select({ agentId: tethrRouteRuns.agentId, threadId: tethrRouteRuns.threadId, at: tethrRouteRuns.createdAt })
      .from(tethrRouteRuns)
      .where(and(eq(tethrRouteRuns.companyId, companyId), inArray(tethrRouteRuns.status, ACTIVE_RUN)))
      .orderBy(tethrRouteRuns.createdAt),
    db
      .select({ agentId: tethrOutputs.agentId, at: tethrOutputs.createdAt })
      .from(tethrOutputs)
      .where(and(eq(tethrOutputs.companyId, companyId), inArray(tethrOutputs.status, PENDING_CARD))),
    ids.length
      ? db
          .select({ agentId: issues.assigneeAgentId, n: count() })
          .from(issues)
          .where(and(inArray(issues.assigneeAgentId, ids), inArray(issues.status, OPEN_TASK_STATUSES)))
          .groupBy(issues.assigneeAgentId)
      : none,
    routineIds.length
      ? db
          .select({ routineId: routineTriggers.routineId, at: routineTriggers.nextRunAt })
          .from(routineTriggers)
          .where(and(inArray(routineTriggers.routineId, routineIds), eq(routineTriggers.kind, "schedule"), eq(routineTriggers.enabled, true)))
      : none,
    ids.length
      ? db
          .select({ agentId: tethrRouteRuns.agentId, at: max(tethrRouteRuns.createdAt) })
          .from(tethrRouteRuns)
          .where(and(inArray(tethrRouteRuns.agentId, ids), eq(tethrRouteRuns.sourceKey, AGENT_REPORT_SOURCE)))
          .groupBy(tethrRouteRuns.agentId)
      : none,
    ids.length
      ? db
          .selectDistinctOn([tethrRouteRuns.agentId], { agentId: tethrRouteRuns.agentId, status: tethrRouteRuns.status, at: tethrRouteRuns.updatedAt })
          .from(tethrRouteRuns)
          .where(and(eq(tethrRouteRuns.companyId, companyId), inArray(tethrRouteRuns.agentId, ids), gte(tethrRouteRuns.createdAt, new Date(now.getTime() - FAILURE_SHOWN_FOR)), regularTurn))
          .orderBy(tethrRouteRuns.agentId, desc(tethrRouteRuns.createdAt))
      : none,
    ids.length
      ? db
          .select({ agentId: tethrRouteRuns.agentId, n: count() })
          .from(tethrRouteRuns)
          .where(and(inArray(tethrRouteRuns.agentId, ids), eq(tethrRouteRuns.sourceKey, "chat-system"), gte(tethrRouteRuns.createdAt, dayAgo)))
          .groupBy(tethrRouteRuns.agentId)
      : none,
  ]);
  const running = new Map<string, Date>();
  let mainRunSince: Date | null = null;
  for (const run of active) {
    const agent = cast.agentByThread(run.threadId);
    if (agent && !running.has(agent.agentId)) running.set(agent.agentId, run.at);
    if (run.threadId === cast.mainThread) mainRunSince ??= run.at;
  }
  const asks: Ask[] = [
    ...cards.map((c) => ({ by: cast.agentById(c.agentId), at: c.at, connection: false })),
    ...openQuestions(companyId).map((q) => ({ by: cast.agentByTag(q.agentTag), at: new Date(q.askedAt), connection: !!q.connection })),
    ...openChecklists(companyId).map((c) => ({ by: cast.agentByTag(c.agentTag), at: new Date(c.createdAt), connection: false })),
  ];
  const byRoutine = new Map(triggers.flatMap((t) => (t.at ? [[t.routineId, t.at] as const] : [])));
  return {
    running,
    asks,
    openTasks: byAgent(tasks, (r) => Number(r.n)),
    nextRun: new Map(cast.roster.flatMap((a) => (a.routineId && a.schedule && !a.paused && byRoutine.has(a.routineId) ? [[a.agentId, byRoutine.get(a.routineId)!] as const] : []))),
    lastReport: byAgent(reports, (r) => r.at),
    failedAt: byAgent(
      latest.filter((r) => r.status === "failed"),
      (r) => r.at,
    ),
    runsToday: byAgent(today, (r) => Number(r.n)),
    mainRunSince,
  };
}

/** Rows keyed by their agent, with the value each carries (rows without an agent or a value are left out). */
function byAgent<R extends { agentId: string | null }, V>(rows: R[], value: (row: R) => V | null): Map<string, V> {
  const map = new Map<string, V>();
  for (const row of rows) {
    const v = value(row);
    if (row.agentId && v !== null) map.set(row.agentId, v);
  }
  return map;
}

/** The connections an agent can't run without that are missing: its own, and its lead's. */
function missingConnections(cast: Cast, agent: TeamAgent): string[] {
  const own = unmetOwnNeeds(cast.companyId, agent).map((n) => n.key);
  const lead = cast.agentByTag(agent.leadTag);
  const fromLead = lead ? unmetOwnNeeds(cast.companyId, lead).map((n) => n.key).filter((key) => !agent.waived.includes(key)) : [];
  return [...new Set([...own, ...fromLead])];
}

type Standing = Pick<ActivityAgent, "state" | "since" | "waitsOn" | "why">;
const iso = (at: Date | null | undefined) => at?.toISOString() ?? null;

/** What an agent is doing now: working, held (and why), waiting on a person, or idle. */
function standingOf(cast: Cast, agent: TeamAgent, facts: Facts): Standing {
  const startedAt = facts.running.get(agent.agentId);
  if (startedAt) return { state: "working", since: iso(startedAt), waitsOn: null, why: null };
  const missing = missingConnections(cast, agent);
  if (missing.length) return { state: "held", since: null, waitsOn: { kind: "connection", label: missing[0]! }, why: `Waiting on ${missing.join(", ")}` };
  if (agent.budgetMonthlyCents > 0 && agent.spentMonthlyCents >= agent.budgetMonthlyCents) return { state: "held", since: null, waitsOn: null, why: "Reached its monthly budget" };
  const failedAt = facts.failedAt.get(agent.agentId);
  if (failedAt) return { state: "held", since: iso(failedAt), waitsOn: null, why: "Its last turn failed" };
  const tasks = facts.openTasks.get(agent.agentId) ?? 0;
  if (tasks > 0 && (facts.runsToday.get(agent.agentId) ?? 0) >= agent.maxRunsPerDay) return { state: "held", since: null, waitsOn: null, why: "Reached its daily limit" };
  const asked = facts.asks.filter((a) => a.by?.agentId === agent.agentId);
  const person = cast.ownerOf(agent);
  if (asked.length && person) {
    const oldest = asked.reduce((first, a) => (a.at < first ? a.at : first), asked[0]!.at);
    return { state: "waiting", since: iso(oldest), waitsOn: { kind: "person", id: person.id }, why: null };
  }
  return { state: "idle", since: null, waitsOn: null, why: null };
}

function agentNode(cast: Cast, agent: TeamAgent, facts: Facts): ActivityAgent {
  return {
    tag: agent.tag,
    name: agent.name,
    title: agent.title,
    icon: agent.icon,
    // A sub-agent whose lead is gone reports straight to tethr, as on the chart.
    leadTag: cast.agentByTag(agent.leadTag) ? agent.leadTag : null,
    paused: agent.paused,
    learner: agent.sandbox,
    ...standingOf(cast, agent, facts),
    schedule: agent.schedule ? scheduleShort(agent.schedule.cron) : null,
    nextRunAt: iso(facts.nextRun.get(agent.agentId)),
    openTasks: facts.openTasks.get(agent.agentId) ?? 0,
    ownerId: agent.owner?.memberId ?? null,
    lastReportAt: iso(facts.lastReport.get(agent.agentId)),
    threadId: agent.threadId,
  };
}

function personNode(cast: Cast, person: Member, asks: Ask[]): ActivityPerson {
  return {
    id: person.id,
    name: person.name,
    initials: initialsOf(person.name),
    title: person.title,
    waiting: asks.filter((a) => cast.ownerOf(a.by)?.id === person.id).length,
  };
}

/** The connections an agent on the team may change, and the ones that can spend. */
function connectionLabels(cast: Cast): string[] {
  const cfg = getIntegrations(cast.companyId);
  const changeable = cast.roster
    .filter((a) => !a.sandbox)
    .flatMap((a) => {
      const owner = settingsOwner(a, cast.agentByTag(a.leadTag));
      return a.connectors.filter((label) => ["ask", "auto"].includes(effectiveSettings(cfg, owner, label).mode));
    });
  // Spending first: those are the ones with a budget to show.
  return [...new Set([...spendingConnections(cfg, cast.companyId), ...changeable])].filter((label) => !SETTINGLESS_TOOLS.has(label));
}

function connectionNode(cast: Cast, label: string, now: Date): ActivityConnection {
  const { companyId } = cast;
  const cfg = getIntegrations(companyId);
  const readsAccount = !!spendAdapterFor(label)?.snapshot;
  // Never wait on an account here: keep its read fresh in the background and show what's known.
  if (readsAccount) void readAccount(companyId, label, now).catch(logFailure("reading an account for the live map", { companyId, label }));
  const read = readsAccount ? peekAccount(companyId, label) : null;
  const spent = readsAccount ? null : spentThisMonth(companyId, label);
  return {
    label,
    owner: connectionOwner(cfg, cast.roster, label)?.tag ?? null,
    approvedMonthly: approvedBudget(cfg, label),
    planned: read?.ok ? read.snapshot.plannedMonthly : null,
    spent: spent && spent > 0 ? spent : null,
    currency: read?.ok ? read.snapshot.currency : "USD",
  };
}

export async function gatherNodes(db: Db, cast: Cast, now: Date): Promise<ActivityNodes> {
  const facts = await gatherFacts(db, cast, now);
  return {
    people: cast.people.map((p) => personNode(cast, p, facts.asks)),
    tethr: {
      running: !!facts.mainRunSince,
      since: iso(facts.mainRunSince),
      context: contextOf(cast.companyId, cast.mainThread),
      runsOn: await runsOnOf(db, cast.companyId, cast.mainThread),
    },
    agents: cast.roster.map((a) => agentNode(cast, a, facts)),
    connections: connectionLabels(cast).map((label) => connectionNode(cast, label, now)),
  };
}
