// How much a connector call spends, read from its input (spend/guard.ts uses it
// for connectors tethr can't read an account for). When there's no amount it can
// trust, the answer is null and the call asks.
//
// Known connections are read the way they state amounts (audit M9, 2026-11-11):
// Mercury in dollars; Stripe in the smallest currency unit, and a refund with no
// amount refunds the whole charge, so tethr can't tell. Anything else goes
// through the generic reader: a field that ends in _micros is millionths, one
// that ends in _cents is cents, the usual names (amount, budget, price) are in
// the account's currency, a daily budget counts for a month (× 30.4), and every
// amount in the call is added up. Notes and metadata are never read for an
// amount (a refund carrying `metadata.amount: "1"` is not a $1 refund).

export const DAYS_PER_MONTH = 30.4;

const MICROS = /micros$/i;
const CENTS = /cents$/i;
const AMOUNT = /^(amount|(\w+_)?amount|budget|daily_?budget|lifetime_?budget|total_?budget|spend_?cap|price|unit_?amount|value)$/i;
/** A bid limits what one click costs, not what a month commits: on its own it isn't an amount. */
const BID = /^(bid|bid_?amount|max_?cpc|cpc_?bid|bid_?micros|cpc_?bid_?micros)$/i;
const DAILY = /daily/i;
/** Free text and labels a caller can put anything in. */
const NEVER_READ = /^(metadata|meta|labels?|tags?|notes?|memo|external_?memo|description|statement_?descriptor|comment|custom_?fields?)$/i;
/** How deep the generic reader looks; an amount deeper than this can't be read, so the call asks. */
const MAX_DEPTH = 4;

function numberOf(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const n = Number(value.replace(/[$,\s]/g, ""));
    return value.trim() && Number.isFinite(n) ? n : null;
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** A currency other than US dollars: the cap is in dollars, so the amount can't be compared. */
function foreignCurrency(input: Record<string, unknown>): boolean {
  const currency = input.currency ?? input.currency_code ?? input.currencyCode;
  return typeof currency === "string" && currency.trim() !== "" && currency.trim().toLowerCase() !== "usd";
}

type Found = { total: number; amounts: number; unreadable: boolean };

function walk(value: unknown, depth: number, found: Found): void {
  if (Array.isArray(value)) {
    for (const item of value) walk(item, depth + 1, found);
    return;
  }
  if (!isRecord(value)) return;
  if (depth > MAX_DEPTH) {
    // Something this deep could still name an amount: tethr can't count it, so it asks.
    if (JSON.stringify(value).match(/"[^"]*(amount|budget|price|micros|cents)[^"]*"\s*:/i)) found.unreadable = true;
    return;
  }
  if (foreignCurrency(value)) found.unreadable = true;
  for (const [key, inner] of Object.entries(value)) {
    if (NEVER_READ.test(key)) continue;
    if (inner && typeof inner === "object") {
      walk(inner, depth + 1, found);
      continue;
    }
    if (BID.test(key)) continue;
    const raw = numberOf(inner);
    if (raw === null || raw < 0) continue;
    const amount = MICROS.test(key) ? raw / 1_000_000 : CENTS.test(key) ? raw / 100 : AMOUNT.test(key) ? raw : null;
    if (amount === null) continue;
    found.total += DAILY.test(key) ? amount * DAYS_PER_MONTH : amount;
    found.amounts += 1;
  }
}

/** The most a call commits in a month, in the account's currency, or null when it names no amount tethr can count. */
export function monthlyAmountOf(input: Record<string, unknown>): number | null {
  const found: Found = { total: 0, amounts: 0, unreadable: false };
  walk(input, 0, found);
  return found.unreadable || found.amounts === 0 ? null : found.total;
}

/** Stripe states amounts in the smallest currency unit (1000 = $10.00). Only top-level amounts are read. */
function stripeAmount(operation: string, params: Record<string, unknown>): number | null {
  if (foreignCurrency(params)) return null;
  let total = 0;
  let amounts = 0;
  for (const [key, value] of Object.entries(params)) {
    if (NEVER_READ.test(key)) continue;
    if (value && typeof value === "object") {
      // A line item or a nested price can carry its own amount: tethr can't add those up, so it asks.
      if (JSON.stringify(value).match(/"[^"]*(amount|price|cents)[^"]*"\s*:/i)) return null;
      continue;
    }
    if (!/^(amount|(\w+_)?amount)$/i.test(key) || /_decimal$/i.test(key)) continue;
    const raw = numberOf(value);
    if (raw === null || raw < 0) continue;
    total += raw / 100;
    amounts += 1;
  }
  // A refund with no amount refunds the whole charge, which tethr can't see from here.
  if (/refund/i.test(operation) && amounts === 0) return null;
  return amounts === 0 ? null : total;
}

/** Mercury's amounts are US dollars; an international wire adds Mercury's $15 fee. */
function mercuryAmount(input: Record<string, unknown>): number | null {
  const amount = numberOf(input.amount);
  if (amount === null || amount <= 0) return null;
  return amount + (input.paymentMethod === "internationalWire" ? 15 : 0);
}

/**
 * What one call commits a month, read the way its connection states amounts.
 * `tool` is the tool's own name (after mcp__<server>__). Null: tethr can't tell, so it asks.
 */
export function amountOfCall(connector: string | null, tool: string, input: Record<string, unknown>): number | null {
  if (connector === "Mercury") return /^request(Send|Transfer)Money$/.test(tool) ? mercuryAmount(input) : null;
  if (connector === "Stripe") {
    // The claude.ai connector: one write tool for every operation, its values under `parameters`.
    if (tool === "stripe_api_write") {
      const params = isRecord(input.parameters) ? input.parameters : null;
      return params ? stripeAmount(String(input.stripe_api_operation_id ?? ""), params) : null;
    }
    // The company's own Stripe server names each operation (create_refund…), values at the top.
    return stripeAmount(tool, input);
  }
  return monthlyAmountOf(input);
}

export function formatMoney(amount: number, currency = "USD"): string {
  const whole = Math.abs(amount - Math.round(amount)) < 0.005;
  const text = whole ? Math.round(amount).toLocaleString("en-US") : amount.toFixed(2);
  return currency === "USD" ? `$${text}` : `${text} ${currency}`;
}
