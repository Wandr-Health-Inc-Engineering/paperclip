import type { TethrModelChoice, TethrModelJob, TethrRunMeta, TethrRunTokens } from "@paperclipai/shared";
import { apiCostUsd } from "../llm/pricing.js";
import { turnTokens, type TurnState } from "./events.js";

// Phase 29.1: what a finished turn ran on and what it used, for its run row
// (tethr_route_runs.run_meta). The token counts come from tethr's own reading
// of the stream (events.ts): core's adapter reports no cache writes.

const NO_TOKENS: TethrRunTokens = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };

/** What the adapter itself reported, when the stream carried no usage (it knows three of the four counts). */
function adapterTokens(usage: { inputTokens: number; cachedInputTokens?: number; outputTokens: number } | null | undefined): TethrRunTokens | null {
  if (!usage) return null;
  return { input: usage.inputTokens ?? 0, cacheWrite: 0, cacheRead: usage.cachedInputTokens ?? 0, output: usage.outputTokens ?? 0 };
}

export function buildRunMeta(input: {
  choice: TethrModelChoice;
  job: TethrModelJob;
  turn: TurnState;
  /** The adapter's result, as a fallback for the model id and the usage. */
  reported?: { model?: string | null; usage?: { inputTokens: number; cachedInputTokens?: number; outputTokens: number } | null } | null;
}): TethrRunMeta {
  const modelId = input.turn.model ?? input.reported?.model ?? null;
  const tokens = turnTokens(input.turn) ?? adapterTokens(input.reported?.usage) ?? NO_TOKENS;
  return {
    model: input.choice.model,
    modelId,
    effort: input.choice.effort,
    job: input.job,
    tokens,
    // Priced on the model the run said it used; an unknown one has no price, never zero.
    apiUsd: apiCostUsd(modelId ?? input.choice.model, tokens, { largestPromptTokens: input.turn.largestPromptTokens }),
  };
}
