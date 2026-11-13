// Token → USD pricing for Tethr.
//
// Two users:
// - The classic engine's live runs (adapter.ts, routing.ts) price their token
//   usage with `priceUsd`, so real spend flows into core budget_policies +
//   cost_events and the per-agent hard stops can trip (Phase 3). An unknown
//   model there prices at a Sonnet-class rate, so cost is never silently zero.
// - The chat's cost meter (phase 29.1) records what each turn WOULD cost at API
//   rates with `apiCostUsd`, cache writes and reads included. That figure is
//   tethr's own estimate; a subscription-billed turn still records 0 cents in
//   core's cost events. An unknown model there has no price (null), never zero.
//
// Rates are USD per 1,000,000 tokens, Anthropic's published API prices as of
// 2026-11 (console.anthropic.com is the authority). Override per deploy, with
// no code change, with TETHR_PRICE_INPUT_PER_MTOK / TETHR_PRICE_OUTPUT_PER_MTOK
// (both needed), and optionally TETHR_PRICE_CACHE_WRITE_PER_MTOK /
// TETHR_PRICE_CACHE_READ_PER_MTOK. The org-level Anthropic spend limit remains
// the real backstop regardless of this estimate.

export interface ModelRate {
  inputPerMTok: number;
  outputPerMTok: number;
}

/** A model's four prices, per million tokens. Cache writes are the 5-minute kind. */
export interface ApiRate {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

interface ApiPrice extends ApiRate {
  /** Prompts longer than `overTokens` are charged at `rate`. */
  largePrompt?: { overTokens: number; rate: ApiRate };
}

export interface TokenUse {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

// Where a model has no published cache prices here, they follow the usual
// multiples of its input price.
const CACHE_WRITE_MULTIPLE = 1.25;
const CACHE_READ_MULTIPLE = 0.1;
const withCache = (input: number, output: number): ApiRate => ({ input, cacheWrite: input * CACHE_WRITE_MULTIPLE, cacheRead: input * CACHE_READ_MULTIPLE, output });

// Keyed by family and version ("sonnet-5.5").
const API_PRICES: Record<string, ApiPrice> = {
  "haiku-5.5": {
    input: 0.1,
    cacheWrite: 0.125,
    cacheRead: 0.01,
    output: 0.5,
    largePrompt: { overTokens: 100_000, rate: { input: 0.5, cacheWrite: 0.625, cacheRead: 0.05, output: 2.5 } },
  },
  "sonnet-5": { input: 2, cacheWrite: 2.5, cacheRead: 0.2, output: 10 },
  "sonnet-5.5": { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 },
  "opus-5.5": { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 },
  "fable-5.2": { input: 8, cacheWrite: 10, cacheRead: 0.2, output: 40 },
  // Earlier models the classic engine may still be pointed at.
  "sonnet-4.6": withCache(3, 15),
  "opus-4.8": withCache(5, 25),
  "haiku-4.5": withCache(1, 5),
};

// What the CLI's short names run today. The run itself reports the full id,
// which is used when there is one; these cover a run that reported none.
const ALIAS_PRICES: Record<string, string> = {
  haiku: "haiku-5.5",
  sonnet: "sonnet-5",
  opus: "opus-5.5",
  fable: "fable-5.2",
};

// Unknown live model on the classic engine → Sonnet-class rate, so its budget
// hard stop still trips.
const CLASSIC_FALLBACK: ModelRate = { inputPerMTok: 3, outputPerMTok: 15 };

const FULL_ID_RE = /claude-(haiku|sonnet|opus|fable)-(\d+)(?:-(\d{1,2})(?!\d))?/;

/** The price-table key for a model: a short name, or a full id (a date or [1m] suffix and a provider prefix are ignored). */
function priceKey(model: string): string | null {
  const id = (model ?? "").trim().toLowerCase().replace(/\[1m\]$/, "");
  if (ALIAS_PRICES[id]) return ALIAS_PRICES[id]!;
  const full = FULL_ID_RE.exec(id);
  if (!full) return null;
  const key = `${full[1]}-${full[2]}${full[3] ? `.${full[3]}` : ""}`;
  return API_PRICES[key] ? key : null;
}

function envNumber(name: string): number | null {
  const raw = process.env[name] ?? "";
  if (raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** The per-deploy override: input and output prices (both needed), cache prices optional. */
function envRate(): ApiRate | null {
  const input = envNumber("TETHR_PRICE_INPUT_PER_MTOK");
  const output = envNumber("TETHR_PRICE_OUTPUT_PER_MTOK");
  if (input === null || output === null) return null;
  return {
    input,
    output,
    cacheWrite: envNumber("TETHR_PRICE_CACHE_WRITE_PER_MTOK") ?? input * CACHE_WRITE_MULTIPLE,
    cacheRead: envNumber("TETHR_PRICE_CACHE_READ_PER_MTOK") ?? input * CACHE_READ_MULTIPLE,
  };
}

/**
 * A model's API prices, or null when tethr doesn't know the model. `promptTokens`
 * is the largest prompt of the run, for models priced higher on long prompts.
 */
export function apiRateFor(model: string, promptTokens = 0): ApiRate | null {
  const override = envRate();
  if (override) return override;
  const key = priceKey(model);
  if (!key) return null;
  const price = API_PRICES[key]!;
  const large = price.largePrompt;
  const { input, cacheWrite, cacheRead, output } = large && promptTokens > large.overTokens ? large.rate : price;
  return { input, cacheWrite, cacheRead, output };
}

/** What this token use would cost at API rates, in dollars. Null for a model with no known price. */
export function apiCostUsd(model: string, use: TokenUse, opts: { largestPromptTokens?: number } = {}): number | null {
  const rate = apiRateFor(model, opts.largestPromptTokens ?? 0);
  if (!rate) return null;
  const tokens = (n: number) => Math.max(0, n ?? 0);
  return (
    (tokens(use.input) * rate.input + tokens(use.cacheWrite) * rate.cacheWrite + tokens(use.cacheRead) * rate.cacheRead + tokens(use.output) * rate.output) /
    1_000_000
  );
}

/** The classic engine's input and output rate for a model (never unknown: see the header). */
export function rateForModel(model: string): ModelRate {
  const rate = apiRateFor(model);
  return rate ? { inputPerMTok: rate.input, outputPerMTok: rate.output } : CLASSIC_FALLBACK;
}

/** USD cost for a token-usage delta at a model's rate (the classic engine: input and output only). */
export function priceUsd(
  model: string,
  usage: { inputTokens: number; outputTokens: number },
): number {
  const rate = rateForModel(model);
  const input = Math.max(0, usage?.inputTokens ?? 0);
  const output = Math.max(0, usage?.outputTokens ?? 0);
  return (input * rate.inputPerMTok + output * rate.outputPerMTok) / 1_000_000;
}
