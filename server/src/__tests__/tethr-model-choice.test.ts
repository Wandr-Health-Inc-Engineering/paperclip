import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { AdapterExecutionContext, AdapterExecutionResult } from "@paperclipai/adapter-utils";
import { createDb, tethrOutputs, tethrRouteRuns } from "@paperclipai/db";
import { TETHR_MODEL_JOBS, tethrChoiceWords, tethrModelLabel, tethrModelTier, type TethrRunMeta } from "@paperclipai/shared";
import { seedTethrCore } from "../tethr/seed/tethr-core.ts";
import { aboveChatLimits, ModelChoiceError, parseChoicePatch, resolveModelChoice, rowJob, turnJob } from "../tethr/assistant/model-choice.ts";
import { applyStreamLine, newTurnState, turnTokens } from "../tethr/assistant/events.ts";
import { summarizeCost } from "../tethr/assistant/usage-cost.ts";
import { assistantRunner, resetAssistantRunnerForTests, setAssistantRunnerForTests } from "../tethr/assistant/runner.ts";
import { runTethrTool } from "../tethr/assistant/tethr-tools.ts";
import { getChoice, getSession } from "../tethr/chats.ts";
import { gatingService } from "../tethr/gating.ts";
import { stableThreadId } from "../tethr/ids.ts";
import { DEFAULT_INTEGRATIONS, getIntegrations, sanitizeIntegrationsPatch, updateIntegrations } from "../tethr/integrations.ts";
import { apiCostUsd, apiRateFor, priceUsd } from "../tethr/llm/pricing.ts";
import { brainService, noteReport } from "../tethr/team-brain.ts";
import { teamSpecText, validateTeamSpec } from "../tethr/team-spec.ts";
import { teamConnectorLabels, teamContextText, teamService } from "../tethr/team.ts";
import { tethrRoutes } from "../routes/tethr.ts";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { settleBackgroundRuns } from "./helpers/settle-background.js";

// Phase 29.1: one place decides what a turn runs on (model and effort), every
// run records what it ran on and used, and a cost meter adds it up. No model is
// called here: the adapter's execute() is faked.

const DEFAULTS = { model: "sonnet", effort: "auto" as const, jobs: {} };

describe("what a turn runs on: the rules", () => {
  it("takes the first setting that names each part: the chat, the agent, its lead, the row, the default", () => {
    const assistant = { model: "sonnet", effort: "auto" as const, jobs: { agents: { model: "haiku", effort: "low" as const }, scheduled: { effort: "medium" as const } } };
    expect(resolveModelChoice({ job: "chat", assistant })).toEqual({ model: "sonnet", effort: "auto", why: { model: { from: "default" }, effort: { from: "default" } } });
    // The row for a kind of work; a part it leaves out is the chat's.
    expect(resolveModelChoice({ job: "scheduled", assistant })).toMatchObject({ model: "sonnet", effort: "medium", why: { model: { from: "default" }, effort: { from: "job", job: "scheduled" } } });
    const sub = { tag: "@keywords", model: null, effort: null };
    const lead = { tag: "@paid-ads", model: "opus", effort: null };
    // A sub-agent follows its lead before the row.
    expect(resolveModelChoice({ job: "agents", assistant, agent: sub, lead })).toMatchObject({
      model: "opus",
      effort: "low",
      why: { model: { from: "lead", tag: "@paid-ads" }, effort: { from: "job", job: "agents" } },
    });
    // Then its own.
    expect(resolveModelChoice({ job: "agents", assistant, agent: { ...sub, model: "haiku", effort: "high" }, lead })).toMatchObject({
      model: "haiku",
      effort: "high",
      why: { model: { from: "agent", tag: "@keywords" }, effort: { from: "agent", tag: "@keywords" } },
    });
    // A chat's own pick wins over everything, part by part.
    expect(resolveModelChoice({ job: "scheduled", assistant, chat: { model: "fable" } })).toMatchObject({ model: "fable", effort: "medium", why: { model: { from: "chat" } } });
    // The chat default is the "chat" row: a stray row for it is never read.
    expect(resolveModelChoice({ job: "chat", assistant: { ...DEFAULTS, jobs: { chat: { model: "opus" } } } }).model).toBe("sonnet");
  });

  it("lets scheduled work in a person's chat think like that chat, and keeps the scheduled row for tethr's own chats", () => {
    const assistant = { model: "sonnet", effort: "auto" as const, jobs: { scheduled: { model: "opus", effort: "high" as const } } };
    // A check-in or the daily review in the main chat: the chat's model, so its session carries on.
    expect(resolveModelChoice({ job: "scheduled", assistant, inPersonsChat: true })).toEqual({ model: "sonnet", effort: "auto", why: { model: { from: "default" }, effort: { from: "default" } } });
    expect(resolveModelChoice({ job: "scheduled", assistant, inPersonsChat: true, chat: { model: "haiku" } }).model).toBe("haiku");
    // The Monday plan in the Operations chat: the row.
    expect(resolveModelChoice({ job: "scheduled", assistant, inPersonsChat: false })).toMatchObject({ model: "opus", effort: "high" });
    expect([rowJob("scheduled", true), rowJob("scheduled", false), rowJob("agents", true), rowJob("quick", true)]).toEqual(["chat", "scheduled", "agents", "quick"]);
  });

  it("names the kind of work from where a turn runs", () => {
    expect(turnJob({})).toBe("chat");
    expect(turnJob({ agentThread: true })).toBe("agents");
    expect(turnJob({ asked: "scheduled" })).toBe("scheduled");
    expect(turnJob({ privateTurn: true, asked: "scheduled" })).toBe("quick");
    expect(turnJob({ studyRoom: "research", agentThread: true })).toBe("study_research");
  });

  it("keeps everything the same as the chat out of the box, except quick checks on Haiku at low effort", () => {
    expect(DEFAULT_INTEGRATIONS.assistant).toMatchObject({ model: "sonnet", effort: "auto", jobs: { quick: { model: "haiku", effort: "low" } } });
    for (const job of TETHR_MODEL_JOBS.filter((j) => j !== "quick")) {
      expect(resolveModelChoice({ job, assistant: DEFAULT_INTEGRATIONS.assistant })).toMatchObject({ model: "sonnet", effort: "auto" });
    }
    expect(resolveModelChoice({ job: "quick", assistant: DEFAULT_INTEGRATIONS.assistant })).toMatchObject({ model: "haiku", effort: "low", why: { model: { from: "job", job: "quick" } } });
  });

  it("cleans what the Integrations page sends: bad model ids and unknown efforts are dropped, [1m] is kept", () => {
    const clean = (assistant: Record<string, unknown>) => sanitizeIntegrationsPatch({ assistant }).assistant as Record<string, unknown>;
    expect(clean({ model: "claude-opus-5-5[1m]", effort: "xhigh" })).toEqual({ model: "claude-opus-5-5[1m]", effort: "xhigh" });
    expect(clean({ model: "--dangerously-skip-permissions", effort: "turbo" })).toEqual({});
    expect(clean({ model: "opus; rm -rf", effort: 3 })).toEqual({});
    expect(clean({ model: "opus[2m]" })).toEqual({});
    // A row per kind of work: unusable parts fall away, null is "the same as the chat", unknown kinds are ignored.
    expect(
      clean({ jobs: { scheduled: { model: "haiku", effort: "low" }, agents: { model: "-x", effort: "nope" }, quick: null, study_research: { model: "opus[1m]" }, nonsense: { model: "opus" } } }),
    ).toEqual({ jobs: { scheduled: { model: "haiku", effort: "low" }, agents: {}, quick: {}, study_research: { model: "opus[1m]" } } });
  });

  it("lets a person type any model id, and tethr pick only from the list", () => {
    expect(parseChoicePatch({ model: "claude-sonnet-5-5[1m]", effort: "max" }, { byPerson: true })).toEqual({ model: "claude-sonnet-5-5[1m]", effort: "max" });
    expect(parseChoicePatch({ model: null, effort: "follow" }, { byPerson: true })).toEqual({ model: null, effort: null });
    expect(parseChoicePatch({}, { byPerson: false })).toEqual({});
    expect(parseChoicePatch({ model: "Haiku", effort: "LOW" }, { byPerson: false })).toEqual({ model: "haiku", effort: "low" });
    expect(() => parseChoicePatch({ model: "claude-sonnet-5-5" }, { byPerson: false })).toThrow(/one of haiku, sonnet, opus, fable/);
    expect(() => parseChoicePatch({ model: "--model x" }, { byPerson: true })).toThrow(ModelChoiceError);
    expect(() => parseChoicePatch({ effort: "turbo" }, { byPerson: true })).toThrow(ModelChoiceError);
  });

  it("knows a model's tier and name from a listed name or a full id", () => {
    expect(tethrModelTier("claude-opus-5-5[1m]")).toBe("opus");
    expect(tethrModelTier("mystery-9")).toBeNull();
    expect(tethrModelLabel("claude-sonnet-5-5")).toBe("Sonnet 5.5");
    expect(tethrModelLabel("claude-sonnet-5-20260514")).toBe("Sonnet 5");
    expect(tethrModelLabel("opus[1m]")).toBe("Opus (1M)");
    expect(tethrModelLabel("mystery-9")).toBe("mystery-9");
    expect(tethrChoiceWords({ model: "sonnet", effort: "xhigh" })).toBe("Sonnet · Extra high");
  });

  it("shows a new agent's own model on its card, and on tethr's roster", () => {
    const base = { name: "Keyword Scout", title: "Keyword research", mission: "Finds keywords.", instructions: "Find the highest-intent search terms.", connectors: [] };
    const spec = validateTeamSpec({ ...base, model: "haiku", effort: "low" }, { takenTags: [], connectors: [] });
    expect(spec).toMatchObject({ model: "haiku", effort: "low" });
    expect(teamSpecText(spec)).toContain("Thinks on: Haiku, Low effort (its own; otherwise it follows the team's setting).");
    expect(validateTeamSpec(base, { takenTags: [], connectors: [] })).not.toHaveProperty("model");
    expect(() => validateTeamSpec({ ...base, model: "gpt-9" }, { takenTags: [], connectors: [] })).toThrow(/one of haiku/);
    const agent = { tag: "@keyword-scout", name: "Keyword Scout", title: "Keyword research", mission: "Finds keywords.", model: "haiku", effort: null, schedule: null, leadTag: null, lead: false, paused: false, sandbox: false };
    expect(teamContextText([agent as never], { settings: { newAgents: "ask", maxAgents: 9, monthlyBudgetUsd: 150 } })).toContain("Active. Thinks on Haiku (its own setting).");
  });
});

describe("what a run would cost at API rates", () => {
  const use = { input: 1_000_000, cacheWrite: 1_000_000, cacheRead: 1_000_000, output: 1_000_000 };
  const saved: Record<string, string | undefined> = {};
  const PRICE_ENV = ["TETHR_PRICE_INPUT_PER_MTOK", "TETHR_PRICE_OUTPUT_PER_MTOK", "TETHR_PRICE_CACHE_WRITE_PER_MTOK", "TETHR_PRICE_CACHE_READ_PER_MTOK"];
  beforeEach(() => {
    for (const k of PRICE_ENV) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  });
  afterEach(() => {
    for (const k of PRICE_ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("prices the four token counts for the current models, by short name or full id", () => {
    expect(apiCostUsd("claude-sonnet-5", use)).toBeCloseTo(2 + 2.5 + 0.2 + 10, 6);
    expect(apiCostUsd("claude-sonnet-5-5", use)).toBeCloseTo(2 + 2.5 + 0.1 + 10, 6);
    expect(apiCostUsd("claude-opus-5-5", use)).toBeCloseTo(4 + 5 + 0.2 + 20, 6);
    expect(apiCostUsd("claude-fable-5-2", use)).toBeCloseTo(8 + 10 + 0.2 + 40, 6);
    expect(apiCostUsd("claude-haiku-5-5", use)).toBeCloseTo(0.1 + 0.125 + 0.01 + 0.5, 6);
    // Short names, a dated snapshot, the long-context suffix and a provider prefix all find the same price.
    expect(apiRateFor("sonnet")).toEqual({ input: 2, cacheWrite: 2.5, cacheRead: 0.2, output: 10 });
    expect(apiRateFor("opus[1m]")).toEqual(apiRateFor("claude-opus-5-5"));
    expect(apiRateFor("fable")).toEqual(apiRateFor("claude-fable-5-2"));
    expect(apiRateFor("claude-haiku-5-5-20261001")).toEqual(apiRateFor("haiku"));
    expect(apiRateFor("us.anthropic.claude-sonnet-5-5")).toEqual(apiRateFor("claude-sonnet-5-5"));
  });

  it("charges Haiku more once a prompt passes 100k tokens", () => {
    expect(apiCostUsd("haiku", use, { largestPromptTokens: 100_000 })).toBeCloseTo(0.735, 6);
    expect(apiCostUsd("haiku", use, { largestPromptTokens: 100_001 })).toBeCloseTo(0.5 + 0.625 + 0.05 + 2.5, 6);
    // Other models have one price.
    expect(apiCostUsd("sonnet", use, { largestPromptTokens: 900_000 })).toBeCloseTo(14.7, 6);
  });

  it("has no price for a model it doesn't know: null, never zero", () => {
    expect(apiCostUsd("mystery-9", use)).toBeNull();
    expect(apiCostUsd("claude-sonnet-9", use)).toBeNull();
    expect(apiRateFor("")).toBeNull();
    // The classic engine's budget stop still gets a Sonnet-class rate for an unknown model.
    expect(priceUsd("mystery-9", { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBeCloseTo(18, 6);
  });

  it("keeps the per-deploy price overrides working", () => {
    process.env.TETHR_PRICE_INPUT_PER_MTOK = "10";
    process.env.TETHR_PRICE_OUTPUT_PER_MTOK = "20";
    expect(apiRateFor("mystery-9")).toEqual({ input: 10, cacheWrite: 12.5, cacheRead: 1, output: 20 });
    process.env.TETHR_PRICE_CACHE_READ_PER_MTOK = "0.5";
    expect(apiCostUsd("sonnet", use)).toBeCloseTo(10 + 12.5 + 0.5 + 20, 6);
    // Half an override is no override.
    delete process.env.TETHR_PRICE_OUTPUT_PER_MTOK;
    expect(apiRateFor("sonnet")!.input).toBe(2);
  });

  it("reads all four token counts and the model from the stream", () => {
    const ctx = { policy: { workspaceDir: "/tmp/ws", readableRoots: ["/tmp/ws"], internalAddresses: [] }, mirrorRoot: null };
    const line = (o: unknown) => JSON.stringify(o);
    const turn = newTurnState();
    expect(turnTokens(turn)).toBeNull();
    applyStreamLine(turn, line({ type: "system", subtype: "init", session_id: "s1", model: "claude-haiku-5-5" }), ctx);
    // Two model calls: each start carries its prompt, each end its output.
    applyStreamLine(turn, line({ type: "stream_event", event: { type: "message_start", message: { usage: { input_tokens: 10, cache_creation_input_tokens: 400, cache_read_input_tokens: 2000, output_tokens: 1 } } } }), ctx);
    applyStreamLine(turn, line({ type: "stream_event", event: { type: "message_delta", usage: { output_tokens: 20 } } }), ctx);
    // A call's output count is a running total: a second report for the same call adds only the difference.
    applyStreamLine(turn, line({ type: "stream_event", event: { type: "message_delta", usage: { output_tokens: 50 } } }), ctx);
    applyStreamLine(turn, line({ type: "stream_event", event: { type: "message_start", message: { usage: { input_tokens: 5, cache_creation_input_tokens: 60, cache_read_input_tokens: 2400 } } } }), ctx);
    applyStreamLine(turn, line({ type: "stream_event", event: { type: "message_delta", usage: { output_tokens: 30 } } }), ctx);
    expect(turn.model).toBe("claude-haiku-5-5");
    // A turn stopped before its result still knows what it used so far.
    expect(turnTokens(turn)).toEqual({ input: 15, cacheWrite: 460, cacheRead: 4400, output: 80 });
    expect(turn.largestPromptTokens).toBe(2465);
    // The result event's totals are the final word.
    applyStreamLine(turn, line({ type: "result", result: "ok", is_error: false, usage: { input_tokens: 15, cache_creation_input_tokens: 460, cache_read_input_tokens: 4400, output_tokens: 95 } }), ctx);
    expect(turnTokens(turn)).toEqual({ input: 15, cacheWrite: 460, cacheRead: 4400, output: 95 });
  });

  it("adds runs up by agent, kind of work and model, and counts the ones with no price apart", () => {
    const meta = (over: Partial<TethrRunMeta>): TethrRunMeta => ({ model: "sonnet", modelId: "claude-sonnet-5", effort: "auto", job: "chat", tokens: { input: 10, cacheWrite: 20, cacheRead: 30, output: 40 }, apiUsd: 1, ...over });
    const sum = summarizeCost(
      [
        { agentId: "a-tethr", runMeta: meta({}) },
        { agentId: "a-tethr", runMeta: meta({ job: "scheduled", apiUsd: 0.5 }) },
        { agentId: "a-ads", runMeta: meta({ job: "agents", model: "haiku", modelId: "claude-haiku-5-5", apiUsd: 3 }) },
        { agentId: "a-ads", runMeta: meta({ job: "agents", model: "mystery-9", modelId: null, apiUsd: null }) },
        { agentId: null, runMeta: meta({ apiUsd: 0.25 }) },
      ],
      (id) => ({ "a-tethr": "@tethr", "a-ads": "@paid-ads" })[id],
    );
    expect(sum.total).toEqual({ turns: 5, tokens: { input: 50, cacheWrite: 100, cacheRead: 150, output: 200 }, apiUsd: 4.75, unpricedTurns: 1 });
    expect(sum.byAgent.map((b) => [b.label, b.turns, b.apiUsd, b.unpricedTurns])).toEqual([
      ["@paid-ads", 2, 3, 1],
      ["@tethr", 2, 1.5, 0],
      ["An agent no longer on the team", 1, 0.25, 0],
    ]);
    expect(sum.byJob.map((b) => [b.key, b.label, b.apiUsd])).toEqual([
      ["agents", "Agents", 3],
      ["chat", "Chats", 1.25],
      ["scheduled", "Scheduled work", 0.5],
    ]);
    expect(sum.byModel.map((b) => [b.key, b.label, b.turns])).toEqual([
      ["claude-haiku-5-5", "Haiku 5.5", 1],
      ["claude-sonnet-5", "Sonnet 5", 3],
      ["mystery-9", "mystery-9", 1],
    ]);
  });
});

const support = await getEmbeddedPostgresTestSupport();
const describePg = support.supported ? describe : describe.skip;

const line = (o: unknown) => JSON.stringify(o) + "\n";
/** What a short model name reports as its full id in the fake run. */
const FULL_ID: Record<string, string> = { sonnet: "claude-sonnet-5", haiku: "claude-haiku-5-5", opus: "claude-opus-5-5", fable: "claude-fable-5-2" };
const USAGE = { input_tokens: 120, cache_creation_input_tokens: 4_000, cache_read_input_tokens: 30_000, output_tokens: 600 };

describePg("model and effort on real turns", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let dir!: string;
  let companyId!: string;
  let app!: express.Express;
  let runner!: ReturnType<typeof assistantRunner>;
  const calls: AdapterExecutionContext[] = [];
  const PERSON = { type: "board", source: "local_implicit", userId: "mark", isInstanceAdmin: true };

  const fakeExecute = async (ctx: AdapterExecutionContext): Promise<AdapterExecutionResult> => {
    calls.push(ctx);
    const asked = String(ctx.config.model);
    const model = FULL_ID[asked] ?? asked;
    const sessionId = (ctx.runtime.sessionId as string | null) ?? `sess-${calls.length}`;
    await ctx.onLog("stdout", line({ type: "system", subtype: "init", session_id: sessionId, model }));
    await ctx.onLog("stdout", line({ type: "stream_event", event: { type: "message_start", message: { usage: { input_tokens: 120, cache_read_input_tokens: 30_000 } } } }));
    await ctx.onLog("stdout", line({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Done." } } }));
    await ctx.onLog("stdout", line({ type: "result", result: "Done.", is_error: false, session_id: sessionId, usage: USAGE }));
    return {
      exitCode: 0,
      signal: null,
      timedOut: false,
      sessionId,
      sessionParams: { sessionId, cwd: String(ctx.config.cwd) },
      // Core's adapter knows three of the four counts (no cache writes).
      usage: { inputTokens: 120, cachedInputTokens: 30_000, outputTokens: 600 },
      model,
      provider: "anthropic",
      biller: "anthropic",
      billingType: "subscription",
      summary: "Done.",
    };
  };

  const appFor = (actor: Record<string, unknown>) => {
    const a = express();
    a.use(express.json());
    a.use((req, _res, next) => {
      (req as unknown as { actor: unknown }).actor = actor;
      next();
    });
    a.use("/api", tethrRoutes(db));
    return a;
  };

  async function waitDone(runId: string) {
    for (let i = 0; i < 300; i++) {
      const [row] = await db.select().from(tethrRouteRuns).where(eq(tethrRouteRuns.id, runId));
      if (row && ["done", "failed", "stopped"].includes(row.status)) return row;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("turn never finished");
  }
  /** Run one turn and return what the fake Claude was given, and the run's row. */
  async function turn(start: () => Promise<{ routeRunId: string }>) {
    const { routeRunId } = await start();
    const row = await waitDone(routeRunId);
    const ctx = calls.find((c) => c.runId === routeRunId)!;
    return { row, ctx, config: ctx?.config as Record<string, unknown> | undefined };
  }
  const say = (threadId: string, text: string) => turn(() => runner.send({ companyId, threadId, text }));
  /** The session a chat saved (it lands just after its turn is marked done). */
  async function savedSession(threadId: string, sessionId: string) {
    for (let i = 0; i < 100 && getSession(companyId, threadId)?.sessionId !== sessionId; i++) await new Promise((r) => setTimeout(r, 20));
    return getSession(companyId, threadId);
  }
  const tool = (name: string, args: Record<string, unknown>, threadId = companyId) =>
    runTethrTool(name, args, { workspaceDir: path.join(dir, "workspace"), db, companyId, threadId });
  const cards = () => db.select().from(tethrOutputs).where(and(eq(tethrOutputs.companyId, companyId), eq(tethrOutputs.status, "gated")));

  async function newAgent(spec: Record<string, unknown>, lead: Awaited<ReturnType<ReturnType<typeof teamService>["get"]>> = null) {
    const team = teamService(db);
    const full = { title: "Research", mission: "Looks things up.", instructions: "Look things up carefully and report what you find.", connectors: [], ...spec };
    return team.create(
      companyId,
      validateTeamSpec(full, { takenTags: await team.takenTags(companyId), connectors: teamConnectorLabels(companyId), lead: lead ? { tag: lead.tag, connectors: lead.connectors } : null }),
      { userId: "mark", via: "approval" },
      { lead },
    );
  }

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tethr-model-choice-"));
    for (const [key, name] of [
      ["TETHR_CHATS_FILE", "chats.json"],
      ["TETHR_INTEGRATIONS_FILE", "integrations.json"],
      ["TETHR_PAUSED_FILE", "paused.json"],
      ["TETHR_SETUP_FILE", "setup.json"],
      ["TETHR_QUESTIONS_FILE", "questions.json"],
      ["TETHR_OVERSEERS_FILE", "overseers.json"],
      ["TETHR_BRAIN_FILE", "brain.json"],
      ["TETHR_LEARNING_FILE", "learning.json"],
      ["TETHR_STUDIES_FILE", "studies.json"],
      ["TETHR_MEMORY_FILE", "memory.json"],
      ["TETHR_GROWTH_MAP_FILE", "map.json"],
      ["TETHR_PACE_FILE", "pace.json"],
    ] as const) {
      process.env[key] = path.join(dir, name);
    }
    process.env.TETHR_ASSISTANT_HOME = path.join(dir, "home");
    process.env.TETHR_WORKSPACE_DIR = path.join(dir, "workspace");
    process.env.TETHR_MEMORY_DIR = path.join(dir, "memory");
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.SLACK_BOT_TOKEN;
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-tethr-model-choice-");
    db = createDb(tempDb.connectionString);
    companyId = (await seedTethrCore(db)).companyId;
    app = appFor(PERSON);
  }, 60_000);

  afterAll(async () => {
    await settleBackgroundRuns(db);
    setAssistantRunnerForTests(null);
    resetAssistantRunnerForTests();
    await tempDb?.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    resetAssistantRunnerForTests();
    runner = assistantRunner(db, { execute: fakeExecute });
    setAssistantRunnerForTests(runner);
    calls.length = 0;
  });

  it("runs a person's message on the chat default, records what it ran on, and prices all four token counts", async () => {
    const { row, config } = await say(companyId, "What's next?");
    expect(config).toMatchObject({ model: "sonnet" });
    // "auto" sends no effort at all.
    expect(config).not.toHaveProperty("effort");
    expect(row.llmProvider).toBe("claude-code:claude-sonnet-5");
    expect(row.runMeta).toEqual({
      model: "sonnet",
      modelId: "claude-sonnet-5",
      effort: "auto",
      job: "chat",
      tokens: { input: 120, cacheWrite: 4_000, cacheRead: 30_000, output: 600 },
      apiUsd: expect.closeTo((120 * 2 + 4_000 * 2.5 + 30_000 * 0.2 + 600 * 10) / 1_000_000, 9),
    });
    expect((await savedSession(companyId, "sess-1"))?.model).toBe("sonnet");
  });

  it("lets only a person pick a chat's model and effort; the pick wins from the next message", async () => {
    const side = stableThreadId("side-pick", companyId);
    const url = `/api/tethr/${companyId}/chats/${side}/model-choice`;
    expect((await request(app).get(url).expect(200)).body).toMatchObject({ agentTag: null, pick: { model: null, effort: null }, choice: { model: "sonnet", effort: "auto", why: { model: { from: "default" } } } });

    // People only: an agent's key can't choose what a chat runs on.
    const agentApp = appFor({ type: "agent", agentId: "00000000-0000-4000-8000-000000000001", companyId });
    expect((await request(agentApp).put(url).send({ model: "opus" }).expect(403)).body.error).toContain("Only a person");
    expect(getChoice(companyId, side)).toBeNull();
    await request(app).put(`/api/tethr/${companyId}/chats/not-a-uuid/model-choice`).send({ model: "opus" }).expect(400);
    await request(app).put(url).send({ model: "--x" }).expect(400);
    await request(app).put(url).send({ effort: "turbo" }).expect(400);

    const picked = (await request(app).put(url).send({ model: "opus", effort: "high" }).expect(200)).body;
    expect(picked).toMatchObject({ pick: { model: "opus", effort: "high" }, choice: { model: "opus", effort: "high", why: { model: { from: "chat" }, effort: { from: "chat" } } }, follows: { model: "sonnet", effort: "auto" } });
    const { row, config } = await say(side, "Think hard about this.");
    expect(config).toMatchObject({ model: "opus", effort: "high" });
    expect(row.runMeta).toMatchObject({ model: "opus", modelId: "claude-opus-5-5", effort: "high", job: "chat" });

    // A person may type an id that isn't on the list; one tethr has no price for costs "unknown", never zero.
    await request(app).put(url).send({ model: "mystery-model-9", effort: null }).expect(200);
    expect(getChoice(companyId, side)).toEqual({ model: "mystery-model-9" });
    const odd = await say(side, "And on this one?");
    expect(odd.config).toMatchObject({ model: "mystery-model-9" });
    expect(odd.row.runMeta).toMatchObject({ model: "mystery-model-9", modelId: "mystery-model-9", apiUsd: null, tokens: { input: 120, cacheWrite: 4_000, cacheRead: 30_000, output: 600 } });

    // null clears the pick: back to following the settings.
    expect((await request(app).put(url).send(null as never).expect(200)).body).toMatchObject({ pick: { model: null, effort: null }, choice: { model: "sonnet" } });
    expect(getChoice(companyId, side)).toBeNull();
  });

  it("starts a fresh session with the recap when the model changes, and resumes when only the effort does", async () => {
    const chat = stableThreadId("side-session", companyId);
    const url = `/api/tethr/${companyId}/chats/${chat}/model-choice`;
    const first = await say(chat, "Our budget is small.");
    expect(first.ctx.runtime.sessionId).toBeNull();
    const made = first.ctx.runtime.sessionId ?? `sess-${calls.length}`;
    await savedSession(chat, made);

    // Effort only: the same session carries on, with no recap.
    await request(app).put(url).send({ effort: "high" }).expect(200);
    const harder = await say(chat, "Think again.");
    expect(harder.ctx.runtime.sessionId).toBe(made);
    expect(harder.config).toMatchObject({ model: "sonnet", effort: "high" });
    expect(String(harder.ctx.context.tethrPrompt)).not.toContain("Earlier in this conversation");
    await savedSession(chat, made);

    // Another model: the old session isn't resumed; the new one gets the conversation so far.
    await request(app).put(url).send({ model: "opus" }).expect(200);
    const moved = await say(chat, "And now?");
    expect(moved.ctx.runtime.sessionId).toBeNull();
    expect(moved.config).toMatchObject({ model: "opus", effort: "high" });
    const prompt = String(moved.ctx.context.tethrPrompt);
    expect(prompt).toContain("Earlier in this conversation");
    expect(prompt).toContain(": Our budget is small.\ntethr: ");
    expect(prompt).toContain("This conversation continues from an earlier session");
    const fresh = `sess-${calls.length}`;
    expect(await savedSession(chat, fresh)).toMatchObject({ sessionId: fresh, model: "opus" });

    // Same model again: it resumes the new session.
    const next = await say(chat, "Go on.");
    expect(next.ctx.runtime.sessionId).toBe(fresh);
  });

  it("runs an agent on the team's setting, then its lead's, then its own; a sub-agent may have its own", async () => {
    const team = teamService(db);
    const lead = await newAgent({ name: "Paid Ads", lead: true });
    const sub = await newAgent({ name: "Keyword Scout" }, lead);
    const task = (threadId: string) => turn(() => runner.send({ companyId, threadId, text: "Task WD-1: look into it", kind: "system", task: true, job: "agents" }));
    const settings = (tag: string, body: Record<string, unknown>) => request(app).put(`/api/tethr/${companyId}/team/${tag}/settings`).send(body);

    // Nothing set: the chat's.
    expect((await task(sub.threadId)).config).toMatchObject({ model: "sonnet" });
    // The "Agents" row.
    await updateIntegrations(companyId, { assistant: { jobs: { agents: { model: "haiku", effort: "low" } } } as never });
    const onRow = await task(sub.threadId);
    expect(onRow.config).toMatchObject({ model: "haiku", effort: "low" });
    expect(onRow.row.runMeta).toMatchObject({ job: "agents", modelId: "claude-haiku-5-5" });
    // Its lead's setting comes before the row. Only a person may set it this way; a typed id is fine.
    await settings(lead.tag, { model: "opus" }).expect(200);
    await request(appFor({ type: "agent", agentId: lead.agentId, companyId })).put(`/api/tethr/${companyId}/team/${lead.tag}/settings`).send({ model: "fable" }).expect(403);
    await settings(lead.tag, { model: "--bad" }).expect(400);
    expect((await task(sub.threadId)).config).toMatchObject({ model: "opus", effort: "low" });
    // Then its own (a sub-agent's tool settings live on its lead; its model and effort don't).
    expect((await settings(sub.tag, { model: "claude-haiku-5-5[1m]", effort: "medium" }).expect(200)).body).toMatchObject({ model: "claude-haiku-5-5[1m]", effort: "medium" });
    const own = await task(sub.threadId);
    expect(own.config).toMatchObject({ model: "claude-haiku-5-5[1m]", effort: "medium" });
    // A person writing in the agent's chat gets the agent's setting too (one model per session).
    expect((await say(sub.threadId, "How is it going?")).config).toMatchObject({ model: "claude-haiku-5-5[1m]", effort: "medium" });

    // The roster and the settings sheet say what each runs on and where it comes from.
    const roster = (await request(app).get(`/api/tethr/${companyId}/team`).expect(200)).body.agents as Array<{ tag: string; modelChoice: Record<string, unknown> }>;
    expect(roster.find((a) => a.tag === lead.tag)!.modelChoice).toMatchObject({
      own: { model: "opus", effort: null },
      now: { model: "opus", effort: "low", why: { model: { from: "agent", tag: lead.tag }, effort: { from: "job", job: "agents" } } },
      follows: { model: "haiku", effort: "low" },
    });
    const pane = (await request(app).get(`/api/tethr/${companyId}/team/${sub.tag}/settings`).expect(200)).body;
    expect(pane.modelChoice).toMatchObject({ own: { model: "claude-haiku-5-5[1m]", effort: "medium" }, follows: { model: "opus", effort: "low", why: { model: { from: "lead", tag: lead.tag } } } });
    const listed = (await tool("team_list", {})).text;
    expect(listed).toContain(`Thinks on: Opus · Low (model from ${lead.tag}'s own setting, effort from the "Agents" row)`);
    // null goes back to following.
    await settings(sub.tag, { model: null, effort: null }).expect(200);
    expect(await team.get(companyId, sub.tag)).toMatchObject({ model: null, effort: null });

    // The agent's chat has no pick of its own: the per-chat route points at its settings.
    const chatUrl = `/api/tethr/${companyId}/chats/${sub.threadId}/model-choice`;
    expect((await request(app).put(chatUrl).send({ model: "opus" }).expect(409)).body.agentTag).toBe(sub.tag);
    expect((await request(app).get(chatUrl).expect(200)).body).toMatchObject({ agentTag: sub.tag, pick: { model: null, effort: null }, choice: { model: "opus" } });
    await updateIntegrations(companyId, { assistant: { jobs: { agents: {} } } as never });
  });

  it("lets tethr set a lighter model at once, and asks a person for a heavier one", async () => {
    const team = teamService(db);
    const agent = await newAgent({ name: "Price Watch" });
    expect(aboveChatLimits(companyId, { model: "sonnet", effort: "high" })).toEqual([]);
    expect(aboveChatLimits(companyId, { model: "opus", effort: "xhigh" })).toEqual(["Opus is a heavier model than the chat's Sonnet", "Extra high effort is above High"]);

    // At or below the chat's tier, effort up to High: applied at once, no card.
    const lighter = await tool("update_agent", { agent: agent.tag, model: "haiku", effort: "low" });
    expect(lighter.isError).toBeFalsy();
    expect(lighter.text).toContain(`${agent.tag} now thinks on Haiku · Low (${agent.tag}'s own setting)`);
    expect(await team.get(companyId, agent.tag)).toMatchObject({ model: "haiku", effort: "low" });
    expect(await cards()).toHaveLength(0);

    // Only the listed names.
    const typed = await tool("update_agent", { agent: agent.tag, model: "claude-opus-5-5" });
    expect(typed.isError).toBe(true);
    expect(typed.text).toContain("one of haiku, sonnet, opus, fable");

    // A heavier model, or effort above High, is a card on the money gate; nothing changes until a person says yes.
    const heavier = await tool("update_agent", { agent: agent.tag, model: "opus", effort: "medium", why: "The research is hard." });
    expect(heavier.text).toContain("for approval");
    // The part within the limits applied; the heavier model waits.
    expect(await team.get(companyId, agent.tag)).toMatchObject({ model: "haiku", effort: "medium" });
    const [card] = await cards();
    expect(card).toMatchObject({ kind: "team_change", sensitivity: "spend" });
    expect(card!.body).toContain("Model: Haiku → Opus");
    expect(card!.body).toContain("This asks you because Opus is a heavier model than the chat's Sonnet");
    await gatingService(db).decide({ companyId, outputId: card!.id, decision: "approve", reviewer: "mark" });
    expect(await team.get(companyId, agent.tag)).toMatchObject({ model: "opus", effort: "medium" });

    const most = await tool("update_agent", { agent: agent.tag, effort: "max" });
    expect(most.text).toContain("for approval");
    expect((await team.get(companyId, agent.tag))!.effort).toBe("medium");
    expect((await cards()).map((c) => c.sensitivity)).toEqual(["spend"]);

    // When the chat itself runs on Opus, Opus is no longer heavier.
    await updateIntegrations(companyId, { assistant: { model: "opus" } as never });
    expect(aboveChatLimits(companyId, { model: "opus" })).toEqual([]);
    expect(aboveChatLimits(companyId, { model: "fable" })).toHaveLength(1);
    await updateIntegrations(companyId, { assistant: { model: "sonnet" } as never });

    // A new agent that would think on a heavier model is a card even when new agents are automatic.
    await updateIntegrations(companyId, { team: { newAgents: "auto", maxAgents: 9, monthlyBudgetUsd: 400 } as never });
    const spec = { name: "Deep Diver", title: "Deep research", mission: "Digs into hard questions.", instructions: "Dig into the question until the answer is solid." };
    const proposed = await tool("create_agent", { ...spec, model: "fable" });
    expect(proposed.text).toContain("Sent @deep-diver for approval (Fable is a heavier model than the chat's Sonnet, which is the person's call)");
    expect(await team.get(companyId, "@deep-diver")).toBeNull();
    const made = await tool("create_agent", { ...spec, name: "Quick Check", model: "haiku", effort: "low" });
    expect(made.text).toContain("Created @quick-check");
    expect(await team.get(companyId, "@quick-check")).toMatchObject({ model: "haiku", effort: "low" });
    await updateIntegrations(companyId, { team: { newAgents: "ask" } as never });
  });

  it("gives scheduled work, quick checks and each of Sage's rooms their own row", async () => {
    await updateIntegrations(companyId, {
      assistant: { jobs: { scheduled: { model: "haiku" }, study_plan: { model: "haiku", effort: "low" }, study_research: { model: "opus", effort: "high" } } } as never,
    });

    // A scheduled run in the Operations chat (rhythm.ts names it "scheduled").
    const { operationsThreadId, runTaskInOperationsChat } = await import("../tethr/rhythm.ts");
    const issue = { id: "00000000-0000-4000-8000-0000000000f1", identifier: "WD-9", title: "Friday scorecard", description: "Measure the goals.", originId: null };
    const out = await runTaskInOperationsChat(db, { companyId, issue: issue as never, pollMs: 20 });
    expect(out.status).toBe("done");
    const scheduled = calls.at(-1)!;
    expect(scheduled.config).toMatchObject({ model: "haiku" });
    expect(scheduled.config).not.toHaveProperty("effort");
    const [scheduledRow] = await db.select().from(tethrRouteRuns).where(eq(tethrRouteRuns.id, scheduled.runId));
    expect(scheduledRow!.threadId).toBe(operationsThreadId(companyId));
    expect(scheduledRow!.runMeta).toMatchObject({ job: "scheduled", model: "haiku" });

    // tethr's own check-ins and daily review are scheduled work too.
    const sent: Array<Record<string, unknown>> = [];
    await updateIntegrations(companyId, { team: { autonomy: { actOnReports: true } } as never });
    const t0 = new Date("2026-11-09T15:00:00Z");
    await noteReport(companyId, { tag: "@paid-ads", title: "Plan", outcome: "done" }, t0);
    expect(await brainService(db, { send: async (input) => void sent.push(input) }).tickCompany(companyId, new Date(t0.getTime() + 10 * 60_000))).toBe("check-in");
    expect(sent[0]).toMatchObject({ kind: "system", job: "scheduled" });
    // In the main chat a check-in thinks on the chat's model (not the scheduled row's Haiku), so the
    // chat's conversation carries on instead of starting fresh each time.
    const opened = await say(companyId, "Morning.");
    const session = (await savedSession(companyId, String(opened.ctx.runtime.sessionId ?? `sess-${calls.length}`)))!.sessionId;
    const checkIn = await turn(() => runner.send({ companyId, threadId: companyId, kind: "system", text: "Check-in: one report", job: "scheduled" }));
    expect(checkIn.config).toMatchObject({ model: "sonnet" });
    expect(checkIn.ctx.runtime.sessionId).toBe(session);
    expect(checkIn.row.runMeta).toMatchObject({ job: "scheduled", model: "sonnet" });

    // A private one-off (the Slack idea check): Haiku at low effort out of the box.
    const quick = await turn(() => runner.sendPrivate({ companyId, threadId: stableThreadId("ideas", companyId), summary: "Idea check", prompt: "Slack excerpt: …" }));
    expect(quick.config).toMatchObject({ model: "haiku", effort: "low" });
    expect(quick.row.runMeta).toMatchObject({ job: "quick", modelId: "claude-haiku-5-5" });

    // Sage's rooms, each on its row (the apply room has none: the chat's).
    const { enableLearner } = await import("../tethr/learn/learner.ts");
    const sage = await enableLearner(db, companyId, { userId: "mark" });
    const room = (name: "plan" | "research" | "apply") =>
      turn(() => runner.sendStudyTurn({ companyId, threadId: sage.threadId, room: name, depth: "quick", studyId: "study-1", summary: `Study: ${name}`, prompt: "Do the step." }));
    const plan = await room("plan");
    expect(plan.config).toMatchObject({ model: "haiku", effort: "low" });
    expect(plan.row.runMeta).toMatchObject({ job: "study_plan" });
    const research = await room("research");
    expect(research.config).toMatchObject({ model: "opus", effort: "high" });
    expect(research.row.runMeta).toMatchObject({ job: "study_research", modelId: "claude-opus-5-5" });
    const apply = await room("apply");
    expect(apply.config).toMatchObject({ model: "sonnet" });
    expect(apply.config).not.toHaveProperty("effort");
    expect(apply.row.runMeta).toMatchObject({ job: "study_apply" });
    // A person writing to Sage is the agent's work, like any agent's chat.
    expect((await say(sage.threadId, "What did you learn?")).row.runMeta).toMatchObject({ job: "agents" });

    // A person can put a quick check back on the chat's setting: an empty row, not a missing one.
    await request(app).put(`/api/tethr/${companyId}/integrations`).send({ assistant: { jobs: { quick: null } } }).expect(200);
    expect(getIntegrations(companyId).assistant.jobs).toMatchObject({ quick: {}, scheduled: { model: "haiku" }, study_research: { model: "opus", effort: "high" } });
    const plain = await turn(() => runner.sendPrivate({ companyId, threadId: stableThreadId("ideas", companyId), summary: "Idea check", prompt: "Slack excerpt: …" }));
    expect(plain.config).toMatchObject({ model: "sonnet" });
    expect(plain.config).not.toHaveProperty("effort");
  });

  it("adds up what the week would cost on an API key, for people only", async () => {
    const url = `/api/tethr/${companyId}/usage/cost`;
    await request(appFor({ type: "agent", agentId: "00000000-0000-4000-8000-000000000001", companyId })).get(url).expect(403);

    const cost = (await request(app).get(`${url}?days=7`).expect(200)).body;
    const runs = (await db.select().from(tethrRouteRuns).where(eq(tethrRouteRuns.companyId, companyId))).filter((r) => r.runMeta);
    expect(cost.days).toBe(7);
    expect(cost.total.turns).toBe(runs.length);
    expect(cost.total.tokens.cacheWrite).toBe(runs.length * 4_000);
    // The turns on the model with no price are counted apart, not as zero dollars.
    expect(cost.total.unpricedTurns).toBe(runs.filter((r) => r.runMeta!.apiUsd === null).length);
    expect(cost.total.unpricedTurns).toBeGreaterThan(0);
    expect(cost.total.apiUsd).toBeCloseTo(runs.reduce((sum, r) => sum + (r.runMeta!.apiUsd ?? 0), 0), 9);

    const labels = (buckets: Array<{ label: string }>) => buckets.map((b) => b.label);
    expect(labels(cost.byAgent)).toEqual(expect.arrayContaining(["@tethr", "@keyword-scout", "@sage"]));
    expect(labels(cost.byJob)).toEqual(expect.arrayContaining(["Chats", "Agents", "Scheduled work", "Quick checks", "Sage: research"]));
    expect(labels(cost.byModel)).toEqual(expect.arrayContaining(["Sonnet 5", "Haiku 5.5", "Opus 5.5", "mystery-model-9"]));
    const sum = (buckets: Array<{ turns: number }>) => buckets.reduce((n, b) => n + b.turns, 0);
    expect([sum(cost.byAgent), sum(cost.byJob), sum(cost.byModel)]).toEqual([runs.length, runs.length, runs.length]);
    // Costliest first.
    const usd = cost.byModel.map((b: { apiUsd: number }) => b.apiUsd);
    expect([...usd].sort((a: number, b: number) => b - a)).toEqual(usd);

    // A window that holds nothing.
    await db.update(tethrRouteRuns).set({ createdAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000) }).where(eq(tethrRouteRuns.companyId, companyId));
    expect((await request(app).get(`${url}?days=1`).expect(200)).body.total).toMatchObject({ turns: 0, apiUsd: 0, unpricedTurns: 0 });
    expect((await request(app).get(`${url}?days=nonsense`).expect(200)).body.days).toBe(7);
  });
});
