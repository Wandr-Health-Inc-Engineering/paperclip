import { describe, expect, it } from "vitest";
import type { TethrModelChoice, TethrRunMeta } from "@paperclipai/shared";
import type { TethrCostTotals, TethrUsageCost } from "@/api/tethr";
import {
  applyAssistantPatch,
  bucketAmount,
  bucketDetail,
  choiceLabel,
  costHeadline,
  durationWords,
  effortHint,
  followsLabel,
  followsSettings,
  isModelChoiceQuery,
  jobRowSummary,
  modelIdProblem,
  modelOptions,
  nextJobRow,
  ranOnLine,
  tokenWords,
  unpricedNote,
  usd,
  whyLine,
} from "./tethr-model-choice";

const choice = (over: Partial<TethrModelChoice> = {}): TethrModelChoice => ({ model: "sonnet", effort: "auto", why: { model: { from: "default" }, effort: { from: "default" } }, ...over });
const totals = (over: Partial<TethrCostTotals> = {}): TethrCostTotals => ({ turns: 12, tokens: { input: 1_000, cacheWrite: 400_000, cacheRead: 3_000_000, output: 20_000 }, apiUsd: 1.8, unpricedTurns: 0, ...over });

describe("model and effort in words", () => {
  it("names a choice and where it came from", () => {
    expect(choiceLabel({ model: "sonnet", effort: "auto" })).toBe("Sonnet · Auto");
    expect(choiceLabel({ model: "claude-opus-5-5[1m]", effort: "xhigh" })).toBe("Opus 5.5 (1M) · Extra high");
    expect(whyLine(choice())).toBe("Sonnet · Auto, from the default.");
    expect(whyLine(choice({ model: "opus", effort: "high", why: { model: { from: "chat" }, effort: { from: "chat" } } }))).toBe("Opus · High, from this chat's own setting.");
    expect(whyLine(choice({ model: "haiku", effort: "low", why: { model: { from: "lead", tag: "@paid-ads" }, effort: { from: "job", job: "agents" } } }))).toBe(
      'Haiku · Low, from model from its lead @paid-ads\'s setting, effort from the "Agents" row.',
    );
  });

  it("gives one line for each effort level: low is quickest and lightest, max is slowest and heaviest", () => {
    expect(effortHint("low")).toBe("Quickest and lightest on your limit.");
    expect(effortHint("max")).toBe("Slowest and heaviest on your limit.");
    expect(effortHint("auto")).toBe("The model's own default.");
  });

  it("says when something follows the settings, and what it follows", () => {
    expect(followsSettings({ model: null, effort: null })).toBe(true);
    expect(followsSettings({ model: null, effort: "low" })).toBe(false);
    expect(followsLabel({ model: "sonnet", effort: "auto" })).toBe("Same as tethr (Sonnet · Auto)");
    expect(followsLabel({ model: "opus", effort: "low" }, "@paid-ads")).toBe("Same as @paid-ads (Opus · Low)");
  });

  it("sums up a kind of work's row", () => {
    const chat = { model: "sonnet", effort: "auto" as const };
    expect(jobRowSummary(undefined, chat)).toBe("Same as chat");
    expect(jobRowSummary({}, chat)).toBe("Same as chat");
    expect(jobRowSummary({ model: "haiku", effort: "low" }, chat)).toBe("Haiku · Low");
    // A part it leaves out is the chat's.
    expect(jobRowSummary({ effort: "high" }, chat)).toBe("Sonnet · High");
  });

  it("changes one part of a row and drops a row with nothing of its own", () => {
    expect(nextJobRow(undefined, { model: "haiku" })).toEqual({ model: "haiku" });
    expect(nextJobRow({ model: "haiku" }, { effort: "low" })).toEqual({ model: "haiku", effort: "low" });
    expect(nextJobRow({ model: "haiku", effort: "low" }, { model: null })).toEqual({ effort: "low" });
    expect(nextJobRow({ effort: "low" }, { effort: null })).toBeNull();
  });

  it("applies a patch to the page's copy at once (a null row is the same as chat)", () => {
    const before = { engine: "session" as const, model: "sonnet", effort: "auto" as const, jobs: { quick: { model: "haiku", effort: "low" as const }, scheduled: { model: "haiku" } } };
    expect(applyAssistantPatch(before, { effort: "high", jobs: { quick: null, agents: { model: "haiku" } } })).toEqual({
      engine: "session",
      model: "sonnet",
      effort: "high",
      jobs: { quick: {}, scheduled: { model: "haiku" }, agents: { model: "haiku" } },
    });
  });

  it("offers the listed models, plus a typed one that's in use", () => {
    expect(modelOptions("sonnet").map((m) => m.id)).toEqual(["haiku", "sonnet", "opus", "fable"]);
    expect(modelOptions(null)).toHaveLength(4);
    expect(modelOptions("claude-sonnet-5-5").at(-1)).toMatchObject({ id: "claude-sonnet-5-5", label: "Sonnet 5.5" });
    expect(modelIdProblem("claude-opus-5-5[1m]")).toBeNull();
    expect(modelIdProblem("  ")).toBe("Type a model id.");
    expect(modelIdProblem("--model x")).toBe("A model id is letters, digits, dots and dashes.");
  });

  it('writes a finished turn\'s "ran on" line', () => {
    const meta: TethrRunMeta = { model: "sonnet", modelId: "claude-sonnet-5", effort: "high", job: "chat", tokens: { input: 1, cacheWrite: 2, cacheRead: 3, output: 4 }, apiUsd: 0.01 };
    expect(ranOnLine(meta, 42_400)).toBe("Sonnet · High · 42s");
    expect(ranOnLine(meta, null)).toBe("Sonnet · High");
    // A turn from before this was recorded has only its time.
    expect(ranOnLine(null, 185_000)).toBe("3m 05s");
    expect(ranOnLine(undefined, 0)).toBeNull();
    expect(durationWords(3_725_000)).toBe("1h 02m");
  });

  it("writes money and token counts for the cost card", () => {
    expect([usd(0), usd(0.004), usd(0.416), usd(41.2), usd(1204.4)]).toEqual(["$0", "under $0.01", "$0.42", "$41.20", "$1,204"]);
    expect([tokenWords(512), tokenWords(77_400), tokenWords(62_600_000)]).toEqual(["512", "77k", "62.6M"]);
    expect(bucketDetail(totals())).toBe("12 turns · 3.4M tokens");
    expect(bucketDetail(totals({ turns: 1 }))).toBe("1 turn · 3.4M tokens");
    expect(bucketAmount(totals())).toBe("$1.80");
    // Every turn on a model with no price: say so, never "$0".
    expect(bucketAmount(totals({ apiUsd: 0, unpricedTurns: 12 }))).toBe("no price");
  });

  it("heads the cost card and owns up to what the total leaves out", () => {
    const cost = (total: TethrCostTotals, days = 7): TethrUsageCost => ({ days, since: "2026-11-05T00:00:00.000Z", total, byAgent: [], byJob: [], byModel: [] });
    expect(costHeadline(cost(totals({ apiUsd: 41.2 })))).toBe("This week would cost about $41.20 on an API key.");
    expect(costHeadline(cost(totals({ apiUsd: 3 }), 30))).toBe("The last 30 days would cost about $3.00 on an API key.");
    expect(costHeadline(cost(totals({ turns: 0, apiUsd: 0 })))).toBe("This week: no turns recorded yet.");
    expect(unpricedNote(totals())).toBeNull();
    expect(unpricedNote(totals({ unpricedTurns: 1 }))).toBe("1 turn ran on a model tethr has no price for, so the total leaves it out.");
    expect(unpricedNote(totals({ unpricedTurns: 3 }))).toBe("3 turns ran on a model tethr has no price for, so the total leaves them out.");
  });

  it("knows which queries are a chat's model choice", () => {
    expect(isModelChoiceQuery(["tethr", "c1", "chats", "t1", "model-choice"])).toBe(true);
    expect(isModelChoiceQuery(["tethr", "c1", "chats", "t1", "runs"])).toBe(false);
  });
});
