import { and, desc, eq, ne, sql } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { agents, tethrChanges } from "@paperclipai/db";
import { kindsForConnector } from "../assistant/policy.js";
import { autonomyFor, getIntegrations, modeFor, MONTHLY_CAP_LIMIT_USD, updateIntegrations, type IntegrationsConfig } from "../integrations.js";
import { formatMoney } from "../spend/amount.js";
import { recordChange, type Change, type ChangeHow } from "./changes.js";
import { TETHR, type ChangeBy } from "./who.js";

// An approved budget is a setting, in one place (phase 30). It is the
// connection's monthly cap in Integrations, the number the approval gate
// already enforces, and there is one per connection: tethr and every agent
// that uses the connection are held to it. It changes three ways: a person
// sets it (Integrations, or an agent's settings sheet), a person approves a
// set_budget card, or tethr or a lead lowers it (which applies at once).

export class BudgetInputError extends Error {}

/** Can this connection spend money at all (so a budget means something)? */
export function canSpend(connector: string): boolean {
  return kindsForConnector(connector).includes("spend");
}

/** The connection's approved monthly budget, or null when none is set. */
export function approvedBudget(cfg: IntegrationsConfig, connector: string): number | null {
  return autonomyFor(cfg, connector).spend.monthlyCapUsd;
}

/** A budget amount from a tool or a form: whole dollars, at least 1. */
export function parseMonthlyBudget(raw: unknown): number {
  const n = typeof raw === "string" ? Number(raw.replace(/[$,\s]/g, "")) : Number(raw);
  if (raw === null || raw === undefined || raw === "" || !Number.isFinite(n) || n < 1 || n > MONTHLY_CAP_LIMIT_USD) {
    throw new BudgetInputError(`monthly_usd is a dollar amount from 1 to ${MONTHLY_CAP_LIMIT_USD.toLocaleString("en-US")}.`);
  }
  return Math.round(n);
}

const perMonth = (amount: number) => `${formatMoney(amount)} a month`;

/** A budget change in words: "raised the approved Google Ads budget from $900 to $1,200 a month". */
export function budgetSummary(connector: string, from: number | null, to: number | null): string {
  if (to === null) return `cleared the approved ${connector} budget${from !== null ? ` (it was ${perMonth(from)})` : ""}`;
  if (from === null) return `set the approved ${connector} budget to ${perMonth(to)}`;
  return `${to > from ? "raised" : "lowered"} the approved ${connector} budget from ${formatMoney(from)} to ${perMonth(to)}`;
}

export interface BudgetChange {
  by: ChangeBy;
  how: ChangeHow;
  approvedBy?: string | null;
  threadId?: string | null;
  runId?: string | null;
  why?: string | null;
}

/** Write the connection's approved budget and put the change in the feed. No budget: spending there can't run on its own. */
export async function setApprovedBudget(db: Db, companyId: string, connector: string, monthlyUsd: number | null, change: BudgetChange): Promise<{ from: number | null; to: number | null; recorded: Change | null }> {
  const cfg = getIntegrations(companyId);
  const autonomy = autonomyFor(cfg, connector);
  const from = autonomy.spend.monthlyCapUsd;
  if (from === monthlyUsd) return { from, to: monthlyUsd, recorded: null };
  const spend = { mode: monthlyUsd === null ? ("ask" as const) : autonomy.spend.mode, monthlyCapUsd: monthlyUsd };
  await updateIntegrations(companyId, { connectors: { [connector]: { ...cfg.connectors[connector], mode: modeFor(cfg, connector), autonomy: { ...autonomy, spend } } } });
  const recorded = await recordChange(db, companyId, {
    by: change.by,
    kind: "budget",
    subject: connector,
    connector,
    from: from === null ? "none" : perMonth(from),
    to: monthlyUsd === null ? "none" : perMonth(monthlyUsd),
    summary: budgetSummary(connector, from, monthlyUsd),
    how: change.how,
    approvedBy: change.approvedBy ?? null,
    threadId: change.threadId ?? null,
    runId: change.runId ?? null,
    meta: change.why ? { why: change.why } : {},
  });
  return { from, to: monthlyUsd, recorded };
}

/** Who set a connection's approved budget and when: the latest budget change in the feed. */
export async function budgetSetBy(db: Db, companyId: string, connector: string): Promise<{ by: string; at: Date; how: string; approvedBy: string | null } | null> {
  const [row] = await db
    .select({ actor: tethrChanges.actor, at: tethrChanges.at, how: tethrChanges.how, approvedBy: tethrChanges.approvedBy })
    .from(tethrChanges)
    .where(and(eq(tethrChanges.companyId, companyId), eq(tethrChanges.kind, "budget"), eq(tethrChanges.connector, connector)))
    .orderBy(desc(tethrChanges.at))
    .limit(1);
  // An approved change is the approver's budget; the one who asked only proposed it.
  return row ? { by: row.how === "approved" && row.approvedBy ? row.approvedBy : row.actor, at: row.at, how: row.how, approvedBy: row.approvedBy } : null;
}

interface StoredToolSetting {
  autonomy?: { spend?: { mode?: string; monthlyCapUsd?: number | null } };
}

/** Connections whose approved budget was ever set or cleared (the feed keeps every budget change). */
async function budgetsDecided(db: Db, companyId: string): Promise<Set<string>> {
  const rows = await db
    .selectDistinct({ connector: tethrChanges.connector })
    .from(tethrChanges)
    .where(and(eq(tethrChanges.companyId, companyId), eq(tethrChanges.kind, "budget")));
  return new Set(rows.map((r) => r.connector).filter((c): c is string => !!c));
}

/**
 * Before there was one budget per connection, an agent's own settings could
 * carry a cap a person had set there. Where a connection has never had an
 * approved budget, the lowest such cap (so nobody is let loose further than a
 * person allowed) becomes the connection's, once, and the feed says so. A
 * connection whose budget was ever set or cleared is a person's decision and is
 * never filled again from an agent's settings: a budget an admin cleared stays
 * cleared (security audit Q1, 2026-11-13). Each agent stays held to the lower of
 * its own cap and the budget (agent-settings.ts underBudget), so this never lets
 * an agent spend more on its own than a person gave it. Returns how many moved.
 */
export async function healBudgets(db: Db): Promise<number> {
  const rows = await db
    .select({ companyId: agents.companyId, config: agents.adapterConfig })
    .from(agents)
    .where(and(ne(agents.status, "terminated"), sql`${agents.adapterConfig}->>'engine' = 'session'`));
  const lowest = new Map<string, Map<string, number>>();
  for (const row of rows) {
    const config = (row.config ?? {}) as { leadTag?: string | null; settings?: Record<string, StoredToolSetting> };
    if (config.leadTag || !config.settings) continue;
    for (const [connector, setting] of Object.entries(config.settings)) {
      const spend = setting?.autonomy?.spend;
      // Only a person could put spending on Automatic, so only those caps were a person's call.
      if (spend?.mode !== "auto" || typeof spend.monthlyCapUsd !== "number") continue;
      const perCompany = lowest.get(row.companyId) ?? new Map<string, number>();
      perCompany.set(connector, Math.min(perCompany.get(connector) ?? Infinity, spend.monthlyCapUsd));
      lowest.set(row.companyId, perCompany);
    }
  }
  let moved = 0;
  for (const [companyId, caps] of lowest) {
    const decided = await budgetsDecided(db, companyId);
    for (const [connector, cap] of caps) {
      if (decided.has(connector) || approvedBudget(getIntegrations(companyId), connector) !== null) continue;
      await setApprovedBudget(db, companyId, connector, cap, { by: TETHR, how: "auto", why: "Carried over from an agent's own settings: there is one budget per connection now." });
      moved += 1;
    }
  }
  return moved;
}
