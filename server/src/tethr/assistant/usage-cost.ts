import { and, eq, gte, isNotNull } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrAgentProfiles, tethrRouteRuns } from "@paperclipai/db";
import { TETHR_JOB_LABELS, tethrModelLabel, type TethrRunMeta, type TethrRunTokens } from "@paperclipai/shared";
import { DAY } from "../time.js";

// Phase 29.1: the cost meter. What the chat's turns would have cost on an API
// key, from each run's run_meta: in total, by agent, by kind of work and by
// model. An estimate at API rates; a subscription isn't charged per turn.

export const COST_DAYS_DEFAULT = 7;
export const COST_DAYS_MAX = 90;

export interface CostTotals {
  turns: number;
  tokens: TethrRunTokens;
  /** Dollars at API rates, over the turns whose model has a known price. */
  apiUsd: number;
  /** Turns on a model tethr has no price for: they aren't in `apiUsd`. */
  unpricedTurns: number;
}

export interface CostBucket extends CostTotals {
  key: string;
  label: string;
}

export interface UsageCost {
  days: number;
  since: string;
  total: CostTotals;
  byAgent: CostBucket[];
  byJob: CostBucket[];
  byModel: CostBucket[];
}

export interface CostRow {
  agentId: string | null;
  runMeta: TethrRunMeta;
}

const REMOVED_AGENT = "removed";

const emptyTotals = (): CostTotals => ({ turns: 0, tokens: { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }, apiUsd: 0, unpricedTurns: 0 });

function addRun(into: CostTotals, meta: TethrRunMeta): void {
  into.turns += 1;
  into.tokens.input += meta.tokens.input;
  into.tokens.cacheWrite += meta.tokens.cacheWrite;
  into.tokens.cacheRead += meta.tokens.cacheRead;
  into.tokens.output += meta.tokens.output;
  if (meta.apiUsd === null) into.unpricedTurns += 1;
  else into.apiUsd += meta.apiUsd;
}

/** Buckets, costliest first (unpriced ones by how much they used). */
function sorted(buckets: Map<string, CostBucket>): CostBucket[] {
  const size = (b: CostBucket) => b.tokens.input + b.tokens.cacheWrite + b.tokens.cacheRead + b.tokens.output;
  return [...buckets.values()].sort((a, b) => b.apiUsd - a.apiUsd || size(b) - size(a));
}

/** Add the runs up: in total and by agent, kind of work and model. Pure. */
export function summarizeCost(rows: CostRow[], agentLabel: (agentId: string) => string | undefined): Pick<UsageCost, "total" | "byAgent" | "byJob" | "byModel"> {
  const total = emptyTotals();
  const byAgent = new Map<string, CostBucket>();
  const byJob = new Map<string, CostBucket>();
  const byModel = new Map<string, CostBucket>();
  const bucket = (map: Map<string, CostBucket>, key: string, label: string) => {
    if (!map.has(key)) map.set(key, { key, label, ...emptyTotals() });
    return map.get(key)!;
  };
  for (const { agentId, runMeta } of rows) {
    addRun(total, runMeta);
    const agentName = agentId ? agentLabel(agentId) : undefined;
    addRun(bucket(byAgent, agentName ? agentId! : REMOVED_AGENT, agentName ?? "An agent no longer on the team"), runMeta);
    addRun(bucket(byJob, runMeta.job, TETHR_JOB_LABELS[runMeta.job]?.label ?? runMeta.job), runMeta);
    const model = runMeta.modelId ?? runMeta.model;
    addRun(bucket(byModel, model, tethrModelLabel(model)), runMeta);
  }
  return { total, byAgent: sorted(byAgent), byJob: sorted(byJob), byModel: sorted(byModel) };
}

/** How many days back to look, from a query value. */
export function costDays(raw: unknown): number {
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, COST_DAYS_MAX) : COST_DAYS_DEFAULT;
}

export async function usageCost(db: Db, companyId: string, days: number, now: Date = new Date()): Promise<UsageCost> {
  const since = new Date(now.getTime() - days * DAY);
  const [rows, profiles] = await Promise.all([
    db
      .select({ agentId: tethrRouteRuns.agentId, runMeta: tethrRouteRuns.runMeta })
      .from(tethrRouteRuns)
      .where(and(eq(tethrRouteRuns.companyId, companyId), gte(tethrRouteRuns.createdAt, since), isNotNull(tethrRouteRuns.runMeta))),
    db.select({ agentId: tethrAgentProfiles.agentId, tag: tethrAgentProfiles.tag }).from(tethrAgentProfiles).where(eq(tethrAgentProfiles.companyId, companyId)),
  ]);
  const tags = new Map(profiles.map((p) => [p.agentId, p.tag]));
  const counted = rows.filter((r): r is CostRow => r.runMeta !== null);
  return { days, since: since.toISOString(), ...summarizeCost(counted, (id) => tags.get(id)) };
}
