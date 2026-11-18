import { parseMcpTool, type Classified } from "../assistant/policy.js";
import type { ConnectorAutonomy } from "../integrations.js";
import { spendAdapterFor } from "./adapters.js";
import { amountOfCall, formatMoney } from "./amount.js";
import { spendCountUnknown, spentThisMonth } from "./log.js";

// The spending check the gate makes before deciding (hook-handler.ts, and the
// tools endpoint for tethr's own tools). It settles whether a call spends more
// (a connector with an adapter knows: a budget cut isn't spending), whether it
// stays under that connector's monthly cap, and a line for the approval card.

export interface SpendCheck {
  /** The call, re-classed when the account shows it does (money) or doesn't (write) spend more. */
  classified: Classified;
  withinCap: boolean;
  /** For the card: where spending would stand, or why it can't run on its own. */
  spendNote: string | null;
  /** What it commits a month (money only), for the change log. */
  amount: number | null;
}

function toolOf(c: Classified): string {
  return parseMcpTool(c.tool)?.name ?? c.tool;
}

/** Why spending asks while tethr's own record of the month is lost. */
export const SPEND_COUNT_UNKNOWN_NOTE = "tethr lost its record of what it spent this month, so spending asks until an admin clears that on the Integrations page";

/**
 * `committedUsd`: money approved on cards for this connection and not yet run
 * (grants.ts committedByApprovals). It counts against the cap like money already
 * planned or spent, so several cards can't each fit the same room (audit A4).
 */
export async function checkSpend(companyId: string, c: Classified, input: Record<string, unknown>, autonomy: ConnectorAutonomy, committedUsd = 0): Promise<SpendCheck> {
  const check = await assessSpend(companyId, c, input, autonomy, committedUsd);
  // Fail safe: with the month's count unknown, nothing that spends runs on its own.
  if (check.classified.cls !== "money" || !spendCountUnknown(companyId)) return check;
  return { ...check, withinCap: false, spendNote: SPEND_COUNT_UNKNOWN_NOTE };
}

async function assessSpend(companyId: string, c: Classified, input: Record<string, unknown>, autonomy: ConnectorAutonomy, committedUsd: number): Promise<SpendCheck> {
  const cap = autonomy.spend.monthlyCapUsd;
  const capText = (currency: string) => (cap !== null ? `the approved budget is ${formatMoney(cap, currency)} a month` : "no approved budget is set");
  const counting = (currency: string) => (committedUsd > 0 ? `, counting ${formatMoney(committedUsd, currency)} approved and not yet run` : "");
  const adapter = spendAdapterFor(c.connector);
  if (adapter && (c.cls === "money" || c.cls === "write")) {
    try {
      const assessment = await adapter.assess(companyId, toolOf(c), input);
      if (assessment.monthlyDelta <= 0) return { classified: { ...c, cls: c.cls === "money" ? "write" : c.cls }, withinCap: true, spendNote: null, amount: null };
      const planned = await adapter.plannedMonthly();
      const after = planned.amount + assessment.monthlyDelta + committedUsd;
      const where = `${formatMoney(after, planned.currency)} a month planned after this${counting(planned.currency)}; ${capText(planned.currency)}`;
      return {
        classified: { ...c, cls: "money" },
        withinCap: cap !== null && after <= cap && !assessment.personEdit,
        spendNote: assessment.personEdit ? `${assessment.personEdit}, so tethr asks before changing it back. ${where}` : where,
        amount: assessment.monthlyDelta,
      };
    } catch {
      // The account couldn't be read: anything that might spend asks.
      return { classified: { ...c, cls: "money" }, withinCap: false, spendNote: `couldn't read the ${c.connector} account to check spending`, amount: null };
    }
  }
  if (c.cls !== "money") return { classified: c, withinCap: false, spendNote: null, amount: null };
  const amount = amountOfCall(c.connector, toolOf(c), input);
  if (amount === null) return { classified: c, withinCap: false, spendNote: "tethr can't tell how much this spends, so it asks", amount: null };
  const after = spentThisMonth(companyId, c.connector ?? "") + amount + committedUsd;
  return {
    classified: c,
    withinCap: cap !== null && after <= cap,
    spendNote: `${formatMoney(after)} through tethr this month after this${counting("USD")}; ${capText("USD")}`,
    amount,
  };
}

const spendLocks = new Map<string, Promise<unknown>>();

/**
 * One spending decision at a time per connection (audit M9, 2026-11-11). The cap is
 * checked, then the call is recorded (or, for tethr's own tools, run and recorded);
 * without this, turns running side by side could each read the same month's total,
 * each fit under the cap, and go over it together. tethr is one process per
 * instance folder, so a lock in memory covers every turn.
 */
export async function withSpendLock<T>(companyId: string, connector: string, work: () => Promise<T>): Promise<T> {
  const key = `${companyId}\u0000${connector}`;
  const before = spendLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => (release = resolve));
  const chain = before.then(() => mine);
  spendLocks.set(key, chain);
  await before.catch(() => {});
  try {
    return await work();
  } finally {
    release();
    if (spendLocks.get(key) === chain) spendLocks.delete(key);
  }
}
