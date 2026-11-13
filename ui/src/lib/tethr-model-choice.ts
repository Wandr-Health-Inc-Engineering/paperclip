import {
  isTethrModelId,
  TETHR_EFFORT_HINTS,
  TETHR_MODELS,
  tethrChoiceWhyWords,
  tethrChoiceWords,
  tethrModelLabel,
  type TethrEffort,
  type TethrJobChoice,
  type TethrModelChoice,
  type TethrRunMeta,
} from "@paperclipai/shared";
import type { TethrChoicePick, TethrCostTotals, TethrUsageCost } from "@/api/tethr";

// Pure wording for model and effort (phase 29.1): the chat's chip and its
// popover, a finished turn's "ran on" line, the rows on Integrations, the
// agent's settings sheet and the cost card.

/** The chip's words: "Sonnet · Auto". */
export function choiceLabel(choice: { model: string; effort: TethrEffort }): string {
  return tethrChoiceWords(choice);
}

/** One line for the selected effort level. */
export function effortHint(effort: TethrEffort): string {
  return TETHR_EFFORT_HINTS[effort];
}

/** "Sonnet · Auto, from the default." */
export function whyLine(choice: TethrModelChoice): string {
  return `${choiceLabel(choice)}, from ${tethrChoiceWhyWords(choice.why)}.`;
}

/** Does this chat (or agent) have no setting of its own? */
export function followsSettings(pick: TethrChoicePick): boolean {
  return !pick.model && !pick.effort;
}

/** "Same as tethr (Sonnet · Auto)": what something runs on while it has no setting of its own. */
export function followsLabel(follows: { model: string; effort: TethrEffort }, whom = "tethr"): string {
  return `Same as ${whom} (${choiceLabel(follows)})`;
}

/** A kind of work's row in a few words: "Same as chat", or the parts it sets. */
export function jobRowSummary(row: TethrJobChoice | undefined, chat: { model: string; effort: TethrEffort }): string {
  if (!row?.model && !row?.effort) return "Same as chat";
  return choiceLabel({ model: row.model ?? chat.model, effort: row.effort ?? chat.effort });
}

/** The models to offer: the listed ones, and the current one when it was typed by hand. */
export function modelOptions(current: string | null): Array<{ id: string; label: string; hint: string }> {
  const listed = TETHR_MODELS.map((m) => ({ id: m.id, label: m.label, hint: m.hint }));
  if (!current || listed.some((m) => m.id === current)) return listed;
  return [...listed, { id: current, label: tethrModelLabel(current), hint: "A model id typed by hand." }];
}

/** Why a typed model id can't be used, or null. */
export function modelIdProblem(text: string): string | null {
  const id = text.trim();
  if (!id) return "Type a model id.";
  return isTethrModelId(id) ? null : "A model id is letters, digits, dots and dashes.";
}

/** How long a turn took: "42s", "3m 05s", "1h 02m". */
export function durationWords(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const two = (n: number) => String(n).padStart(2, "0");
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${two(seconds % 60)}s`;
  return `${Math.floor(minutes / 60)}h ${two(minutes % 60)}m`;
}

/** A finished turn's "ran on" words: "Sonnet · High · 42s". Older turns have only the time, or nothing. */
export function ranOnLine(meta: TethrRunMeta | null | undefined, durationMs: number | null | undefined): string | null {
  const time = typeof durationMs === "number" && durationMs > 0 ? durationWords(durationMs) : null;
  if (!meta) return time;
  return [choiceLabel(meta), time].filter(Boolean).join(" · ");
}

/** Dollars for the cost card: "$0", "under $0.01", "$0.42", "$41.20", "$1,204". */
export function usd(amount: number): string {
  if (amount <= 0) return "$0";
  if (amount < 0.01) return "under $0.01";
  if (amount < 100) return `$${amount.toFixed(2)}`;
  return `$${Math.round(amount).toLocaleString("en-US")}`;
}

/** A token count in short: "512", "77k", "62.6M". */
export function tokenWords(count: number): string {
  if (count < 1_000) return String(Math.round(count));
  if (count < 1_000_000) return `${Math.round(count / 1_000)}k`;
  return `${(count / 1_000_000).toFixed(1)}M`;
}

const totalTokens = (t: TethrCostTotals) => t.tokens.input + t.tokens.cacheWrite + t.tokens.cacheRead + t.tokens.output;

/** One bucket's detail: "12 turns · 3.4M tokens". */
export function bucketDetail(bucket: TethrCostTotals): string {
  const turns = `${bucket.turns} ${bucket.turns === 1 ? "turn" : "turns"}`;
  return `${turns} · ${tokenWords(totalTokens(bucket))} tokens`;
}

/** A bucket's amount: its dollars, or that its model has no price. */
export function bucketAmount(bucket: TethrCostTotals): string {
  if (bucket.unpricedTurns === bucket.turns && bucket.turns > 0) return "no price";
  return usd(bucket.apiUsd);
}

const periodWords = (days: number) => (days === 7 ? "This week" : days === 1 ? "The last day" : `The last ${days} days`);

/** The cost card's headline. */
export function costHeadline(cost: TethrUsageCost): string {
  if (!cost.total.turns) return `${periodWords(cost.days)}: no turns recorded yet.`;
  return `${periodWords(cost.days)} would cost about ${usd(cost.total.apiUsd)} on an API key.`;
}

/** Turns left out of the total because their model has no known price, or null. */
export function unpricedNote(total: TethrCostTotals): string | null {
  if (!total.unpricedTurns) return null;
  const turns = total.unpricedTurns === 1 ? "1 turn ran" : `${total.unpricedTurns} turns ran`;
  return `${turns} on a model tethr has no price for, so the total leaves ${total.unpricedTurns === 1 ? "it" : "them"} out.`;
}

/** Is this query a chat's "what it runs on"? (An agent's setting changes its chat's too.) */
export function isModelChoiceQuery(queryKey: readonly unknown[]): boolean {
  return queryKey[0] === "tethr" && queryKey[queryKey.length - 1] === "model-choice";
}

type AssistantSettings = { engine: "session" | "routing"; model: string; effort: TethrEffort; jobs: Partial<Record<string, TethrJobChoice>> };
type AssistantPatch = { engine?: "session" | "routing"; model?: string; effort?: TethrEffort; jobs?: Partial<Record<string, TethrJobChoice | null>> };

/** The assistant settings after a patch from the Integrations page (a null row is "same as chat"). */
export function applyAssistantPatch<T extends AssistantSettings>(assistant: T, patch: AssistantPatch): T {
  const jobs = { ...assistant.jobs };
  for (const [job, row] of Object.entries(patch.jobs ?? {})) jobs[job] = row ?? {};
  return { ...assistant, ...patch, jobs };
}

/** A kind of work's row after a change in its controls; null when nothing is left of its own. */
export function nextJobRow(row: TethrJobChoice | undefined, change: { model?: string | null; effort?: TethrEffort | null }): TethrJobChoice | null {
  const model = change.model === undefined ? row?.model : (change.model ?? undefined);
  const effort = change.effort === undefined ? row?.effort : (change.effort ?? undefined);
  return model || effort ? { ...(model ? { model } : {}), ...(effort ? { effort } : {}) } : null;
}
