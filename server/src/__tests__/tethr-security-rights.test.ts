import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { AdapterExecutionContext, AdapterExecutionResult } from "@paperclipai/adapter-utils";
import { approvals, createDb, tethrAgentProfiles, tethrMembers, tethrOutputs, tethrRouteRuns } from "@paperclipai/db";
import { assistantRunner, resetAssistantRunnerForTests, setAssistantRunnerForTests } from "../tethr/assistant/runner.ts";
import { issueHookToken } from "../tethr/assistant/gate.ts";
import { handlePreToolUse } from "../tethr/assistant/hook-handler.ts";
import { runTethrTool } from "../tethr/assistant/tethr-tools.ts";
import { healInboxApprovedOutputs } from "../tethr/boot.ts";
import { gatingService } from "../tethr/gating.ts";
import { getIntegrations, updateIntegrations } from "../tethr/integrations.ts";
import { setSlackChatPosterForTests, setSlackEmailLookupForTests } from "../tethr/slack-chat.ts";
import { teamConnectorLabels, teamService } from "../tethr/team.ts";
import { validateTeamSpec } from "../tethr/team-spec.ts";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";

// Security audit, 2026-11-13 (review A, and C6): what a person may do holds on
// every path, not only on the route a person would normally use. A boot repair,
// a tool tethr runs for whoever is speaking, an agent's settings sheet, a money
// card, a word in Slack and an email nobody checked each used to be a way round.

const support = await getEmbeddedPostgresTestSupport();
const describePg = support.supported ? describe : describe.skip;

describePg("rights hold on every path", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let dir!: string;
  let companyId!: string;
  let tethrAgentId!: string;
  let mark!: typeof tethrMembers.$inferSelect;
  let alec!: typeof tethrMembers.$inferSelect;
  let bea!: typeof tethrMembers.$inferSelect;
  let adsTag!: string;
  let adsAgentId!: string;
  let booksAgentId!: string;
  const posts: Array<{ channel?: string; threadTs?: string; text: string }> = [];

  const execute = async (ctx: AdapterExecutionContext): Promise<AdapterExecutionResult> => {
    await ctx.onLog("stdout", JSON.stringify({ type: "result", result: "Done.", is_error: false, session_id: "s1" }) + "\n");
    return { exitCode: 0, signal: null, timedOut: false, sessionId: "s1", summary: "Done." };
  };

  const session = (userId: string, role: string, extra: Record<string, unknown> = {}) => ({
    type: "board",
    source: "session",
    userId,
    userName: `sign-in ${userId}`,
    userEmail: null,
    companyIds: [companyId],
    memberships: [{ companyId, membershipRole: role, status: "active" }],
    isInstanceAdmin: false,
    ...extra,
  });
  let apps!: Record<"local" | "admin" | "alec" | "bea" | "viewer" | "stranger" | "agent", express.Express>;
  const appFor = async (actor: Record<string, unknown>) => {
    const { tethrRoutes } = await import("../routes/tethr.ts");
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as unknown as { actor: unknown }).actor = actor;
      next();
    });
    app.use("/api", tethrRoutes(db));
    return app;
  };
  const api = (who: keyof typeof apps) => request(apps[who]);
  const url = (p: string) => `/api/tethr/${companyId}${p}`;

  const outputOf = async (id: string) => (await db.select().from(tethrOutputs).where(eq(tethrOutputs.id, id)))[0]!;
  const approvalOf = async (outputId: string) => (await db.select().from(approvals).where(eq(approvals.id, (await outputOf(outputId)).approvalId!)))[0]!;
  const pendingCards = (kind: string) => db.select().from(tethrOutputs).where(and(eq(tethrOutputs.companyId, companyId), eq(tethrOutputs.kind, kind), eq(tethrOutputs.status, "gated")));
  const clearCards = () => db.update(tethrOutputs).set({ status: "rejected" }).where(and(eq(tethrOutputs.companyId, companyId), eq(tethrOutputs.status, "gated")));

  /** A turn in a chat: a person's own message (from a member), or one tethr started. */
  const turnIn = async (threadId: string, from: { member?: typeof tethrMembers.$inferSelect; userId?: string; system?: boolean } = {}) => {
    const [run] = await db
      .insert(tethrRouteRuns)
      .values({
        companyId,
        requestText: "x",
        invocationSource: "chat",
        threadId,
        status: "running",
        hops: [],
        sourceKey: from.system ? "chat-system" : null,
        requestedByUserId: from.userId ?? from.member?.userId ?? null,
        requestedByMemberId: from.system ? null : (from.member?.id ?? null),
      })
      .returning();
    openTurns.add(run!.id);
    return run!;
  };
  /** A tool tethr runs in a turn, through the tools endpoint, as the chat's Claude session calls it. */
  const callTool = async (threadId: string, runId: string, name: string, args: Record<string, unknown>) => {
    const bearer = issueHookToken({ companyId, threadId, runId });
    return (await request(apps.local).post("/api/tethr/assistant/tools/call").set("authorization", `Bearer ${bearer}`).send({ name, arguments: args }).expect(200)).body as {
      isError: boolean;
      content: Array<{ text: string }>;
    };
  };

  const makeCard = (agentId: string, agentTag: string, over: { sensitivity?: "external" | "spend" | "pr"; meta?: Record<string, unknown>; kind?: "external_action" | "team_agent" | "blog_draft" } = {}) =>
    gatingService(db).createOutput({
      companyId,
      agentId,
      agentTag,
      kind: over.kind ?? "external_action",
      title: `Change a setting for ${agentTag}`,
      body: "What it would do.",
      sensitivity: over.sensitivity ?? "external",
      meta: { threadId: companyId, toolName: "mcp__claude_ai_Gmail__create_draft", toolInput: {}, ...over.meta },
    });

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tethr-security-rights-"));
    for (const [env, name] of [
      ["TETHR_CHATS_FILE", "chats.json"],
      ["TETHR_INTEGRATIONS_FILE", "integrations.json"],
      ["TETHR_SETUP_FILE", "setup.json"],
      ["TETHR_PAUSED_FILE", "paused.json"],
      ["TETHR_OVERSEERS_FILE", "overseers.json"],
      ["TETHR_MOUNTS_FILE", "mounts.json"],
      ["TETHR_MEMORY_FILE", "memory.json"],
      ["TETHR_QUESTIONS_FILE", "questions.json"],
      ["TETHR_CHECKLISTS_FILE", "checklists.json"],
      ["TETHR_CONNECTOR_CHANGES_FILE", "changes.json"],
      ["TETHR_LEARNING_FILE", "learning.json"],
    ] as const) {
      process.env[env] = path.join(dir, name);
    }
    process.env.TETHR_ASSISTANT_HOME = path.join(dir, "home");
    process.env.TETHR_WORKSPACE_DIR = path.join(dir, "workspace");
    delete process.env.SLACK_BOT_TOKEN;
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-tethr-security-rights-");
    db = createDb(tempDb.connectionString);
    const { seedTethrCore } = await import("../tethr/seed/tethr-core.ts");
    companyId = (await seedTethrCore(db)).companyId;
    const [profile] = await db.select().from(tethrAgentProfiles).where(eq(tethrAgentProfiles.companyId, companyId));
    tethrAgentId = profile!.agentId;

    [mark] = await db.insert(tethrMembers).values({ companyId, name: "Mark Karam", email: "mark@example.test", position: "founder", title: "Founder / CEO", role: "admin", userId: "u-mark", slackUserId: "UMARK0001" }).returning();
    [alec] = await db.insert(tethrMembers).values({ companyId, name: "Alec Rivera", email: "alec@example.test", position: "coo", title: "COO / Operations", role: "member", userId: "u-alec", slackUserId: "UALEC0001" }).returning();
    [bea] = await db.insert(tethrMembers).values({ companyId, name: "Bea Lind", email: "bea@example.test", position: "growth", title: "Growth / Marketing", role: "member", userId: "u-bea", slackUserId: "UBEA00001" }).returning();

    // Two agents: @ads answers to Alec, @books to Mark.
    resetAssistantRunnerForTests();
    setAssistantRunnerForTests(assistantRunner(db, { execute }));
    const team = teamService(db);
    const make = async (name: string, ownerMemberId: string) => {
      const spec = validateTeamSpec(
        { name, title: `${name} lead`, mission: `Looks after ${name}.`, instructions: `Do the ${name} work carefully and report.`, connectors: ["Gmail"] },
        { takenTags: await team.takenTags(companyId), connectors: teamConnectorLabels(companyId) },
      );
      const agent = await team.create(companyId, spec, { userId: "u-mark", via: "approval" });
      return team.update(companyId, agent.tag, { ownerMemberId }, { userId: "u-mark" });
    };
    const ads = await make("Ads", alec.id);
    adsTag = ads.tag;
    adsAgentId = ads.agentId;
    booksAgentId = (await make("Books", mark.id)).agentId;

    apps = {
      local: await appFor({ type: "board", source: "local_implicit", userId: "local-board", isInstanceAdmin: true }),
      admin: await appFor(session("u-mark", "owner")),
      alec: await appFor(session("u-alec", "operator")),
      bea: await appFor(session("u-bea", "operator")),
      viewer: await appFor(session("u-alec", "viewer")),
      stranger: await appFor(session("u-nobody", "operator")),
      agent: await appFor({ type: "agent", agentId: tethrAgentId, companyId }),
    };
    setSlackChatPosterForTests(async (p) => {
      posts.push(p);
      return { ok: true };
    });
  }, 120_000);

  /** Turns tethr started (an approval wakes the chat) finish before the database stops. */
  const settleTurns = async () => {
    for (let i = 0; i < 100; i++) {
      const busy = await db.select({ id: tethrRouteRuns.id }).from(tethrRouteRuns).where(and(eq(tethrRouteRuns.companyId, companyId), eq(tethrRouteRuns.status, "running")));
      if (busy.every((r) => openTurns.has(r.id))) return;
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  /** The turns a test opened by hand (they stay "running"; nothing will finish them). */
  const openTurns = new Set<string>();

  afterAll(async () => {
    await settleTurns();
    setSlackChatPosterForTests(null);
    setSlackEmailLookupForTests(null);
    resetAssistantRunnerForTests();
    await tempDb?.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
    for (const k of ["TETHR_PAUSED_FILE", "TETHR_OVERSEERS_FILE", "TETHR_MOUNTS_FILE", "TETHR_QUESTIONS_FILE", "TETHR_CHECKLISTS_FILE", "TETHR_CONNECTOR_CHANGES_FILE", "TETHR_LEARNING_FILE"]) delete process.env[k];
  });

  beforeEach(() => {
    resetAssistantRunnerForTests();
    setAssistantRunnerForTests(assistantRunner(db, { execute }));
    posts.length = 0;
  });

  // ---- A1: the boot repair --------------------------------------------------------

  /** What core's own approve route does to an approval row (it asks only for company access). */
  const approveCoreRow = async (outputId: string, userId: string) => {
    const approval = await approvalOf(outputId);
    await db.update(approvals).set({ status: "approved", decidedByUserId: userId, decidedAt: new Date() }).where(eq(approvals.id, approval.id));
  };

  it("A1: the boot repair applies a card approved through core only when that person may decide it", async () => {
    const tethrs = await makeCard(tethrAgentId, "@tethr");
    const newAgent = await makeCard(tethrAgentId, "@tethr", { kind: "team_agent", sensitivity: "external" });
    const marks = await makeCard(booksAgentId, "@books");
    // A member, a sign-in that isn't on the team, and core's nameless "board" flip rows they may not decide.
    await approveCoreRow(tethrs.id, "u-alec");
    await approveCoreRow(newAgent.id, "u-nobody");
    await approveCoreRow(marks.id, "board");
    await healInboxApprovedOutputs(db);
    for (const card of [tethrs, newAgent, marks]) {
      expect((await outputOf(card.id)).status, card.title).toBe("gated");
      // The core row waits again, so it can't be read as a decision later.
      expect(await approvalOf(card.id)).toMatchObject({ status: "pending", decidedByUserId: null, decidedAt: null });
    }

    // The agent's own person, and an admin, are applied as their decision would be, in their name.
    const mine = await makeCard(adsAgentId, adsTag);
    await approveCoreRow(mine.id, "u-alec");
    await approveCoreRow(tethrs.id, "u-mark");
    // The single user of a local install is the admin, as before.
    await approveCoreRow(marks.id, "local-board");
    await healInboxApprovedOutputs(db);
    expect(await outputOf(mine.id)).toMatchObject({ status: "approved", meta: { decidedBy: { memberId: alec.id, name: "Alec Rivera" } } });
    expect(await outputOf(tethrs.id)).toMatchObject({ status: "approved", meta: { decidedBy: { memberId: mark.id, name: "Mark Karam" } } });
    expect((await outputOf(marks.id)).status).toBe("approved");
    expect((await outputOf(newAgent.id)).status).toBe("gated");
    await clearCards();
  });

  // ---- A4: money approved past the budget ---------------------------------------------

  /** One tool call through the PreToolUse gate, in a turn tethr started in that chat. */
  const gate = async (threadId: string, tool: string, input: Record<string, unknown>) => {
    const run = await turnIn(threadId, { system: true });
    const reply = await handlePreToolUse(db, { companyId, threadId, runId: run.id }, { tool_name: tool, tool_input: input });
    return (JSON.parse(reply.stdout ?? "{}") as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }).hookSpecificOutput;
  };
  const META_BUDGET = "mcp__claude_ai_Meta_Ads__update_budget";
  const setMetaBudget = (monthlyCapUsd: number) =>
    updateIntegrations(companyId, { connectors: { "Meta Ads": { mode: "ask", autonomy: { spend: { mode: "ask", monthlyCapUsd }, outside: "ask", deletes: "ask" } } } });

  it("A4: money its agent's person approved counts against the budget until it runs, checked again when approved and when used", async () => {
    const team = teamService(db);
    // Mark gives @ads Meta Ads (lending his own) and the connection a $1,000 approved budget.
    await team.update(companyId, adsTag, { connectors: ["Gmail", "Meta Ads"] }, { userId: "u-mark" });
    await setMetaBudget(1000);
    const ads = (await team.get(companyId, adsTag))!;
    // $20 a day is $608 a month: each fits $1,000 alone, two don't.
    const budget = (n: number) => ({ campaign_id: `c${n}`, daily_budget: 20 });
    for (const n of [1, 2]) expect((await gate(ads.threadId, META_BUDGET, budget(n))).permissionDecision).toBe("deny");
    const [first, second] = (await pendingCards("external_action")).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    for (const card of [first!, second!]) expect(card).toMatchObject({ sensitivity: "spend", meta: { spend: { withinBudget: true } } });

    // Alec, @ads's person, approves the first. The second no longer fits beside it: an admin's now.
    await api("alec").post(url(`/outputs/${first!.id}/decide`)).send({ decision: "approve" }).expect(200);
    const refused = await api("alec").post(url(`/outputs/${second!.id}/decide`)).send({ decision: "approve" });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe("This one waits on Mark Karam: only they or an admin can decide it.");
    expect((await outputOf(second!.id)).status).toBe("gated");
    // A card made now counts the approved one from the start.
    expect((await gate(ads.threadId, META_BUDGET, budget(3))).permissionDecision).toBe("deny");
    const third = (await pendingCards("external_action")).find((c) => (c.meta as { toolInput?: { campaign_id?: string } }).toolInput?.campaign_id === "c3")!;
    expect(third.meta).toMatchObject({ spend: { withinBudget: false } });

    // An admin cuts the budget before the approved one runs: using that approval now sends it back to an admin.
    await setMetaBudget(500);
    const used = await gate(ads.threadId, META_BUDGET, budget(1));
    expect(used.permissionDecision).toBe("deny");
    expect(used.permissionDecisionReason).toMatch(/waits for an admin now/);
    expect(await outputOf(first!.id)).toMatchObject({ status: "gated", meta: { grant: { status: "pending" }, spend: { withinBudget: false } } });
    expect((await approvalOf(first!.id)).status).toBe("pending");
    expect((await api("alec").post(url(`/outputs/${first!.id}/decide`)).send({ decision: "approve" })).status).toBe(403);

    // An admin's yes runs whatever the budget says.
    await api("admin").post(url(`/outputs/${first!.id}/decide`)).send({ decision: "approve" }).expect(200);
    expect((await gate(ads.threadId, META_BUDGET, budget(1))).permissionDecision).toBe("allow");
    await clearCards();
  });
});
