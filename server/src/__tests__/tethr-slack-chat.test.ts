import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { AdapterExecutionContext, AdapterExecutionResult } from "@paperclipai/adapter-utils";
import { createDb, tethrMembers, tethrNotifications, tethrOutputs, tethrRouteRuns } from "@paperclipai/db";
import { seedTethrCore } from "../tethr/seed/tethr-core.ts";
import { assistantRunner, getAssistantRunner, resetAssistantRunnerForTests, setAssistantRunnerForTests } from "../tethr/assistant/runner.ts";
import { resolveHookToken } from "../tethr/assistant/gate.ts";
import { handlePreToolUse } from "../tethr/assistant/hook-handler.ts";
import * as chats from "../tethr/chats.ts";
import { updateIntegrations } from "../tethr/integrations.ts";
import { tethrRoutes } from "../routes/tethr.ts";
import { getSetup } from "../tethr/setup.ts";
import { interpretSlackEvent, routeInboundKickoff } from "../tethr/slack.ts";
import {
  postToSlackTarget,
  questionChoiceFrom,
  saveSlackFiles,
  setSlackChatClientForTests,
  setSlackChatFileDepsForTests,
  SLACK_PLACEHOLDER,
  slackAnswerReply,
  slackReplyTargetOf,
} from "../tethr/slack-chat.ts";
import { askQuestion, getQuestion } from "../tethr/assistant/questions.ts";
import { resetSlackFilesStateForTests, slackFilesBlockedSince } from "../tethr/slack-client.ts";
import { gatherHealthFacts } from "../tethr/observability.ts";
import { slackCheck } from "../tethr/health/checks.ts";
import { fakeSlack } from "./helpers/fake-slack.js";
import { slackCardCode } from "../tethr/slack-codes.ts";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { settleBackgroundRuns } from "./helpers/settle-background.js";

// Phase 26.1: one brain behind every door. An admin in Slack reaches the chat
// brain (a DM is the main chat, a channel thread its own side chat) and the
// answer comes back where it was asked. The terminal client and the bell reach
// the chat brain too. Phase 27: someone tethr doesn't recognise is told so and
// never reaches the old engine while the chat brain is the company's engine.

const support = await getEmbeddedPostgresTestSupport();
const describePg = support.supported ? describe : describe.skip;

const ADMIN = "UADMIN01";
const OTHER = "UOTHER02";

describe("Slack files", () => {
  it("takes every file type Slack sends, and keeps images for the classic engine", () => {
    const interp = interpretSlackEvent({
      type: "event_callback",
      event: {
        type: "message",
        channel_type: "im",
        channel: "D1",
        user: ADMIN,
        ts: "1.1",
        text: "file these",
        files: [
          { name: "invoice.pdf", mimetype: "application/pdf", url_private_download: "https://files.slack.com/a/invoice.pdf", size: 2000 },
          { name: "photo.heic", mimetype: "image/heic", url_private: "https://files.slack.com/a/photo.heic" },
        ],
      },
    });
    expect(interp).toMatchObject({ type: "kickoff", isDM: true, userId: ADMIN });
    if (interp.type !== "kickoff") throw new Error("not a kickoff");
    expect(interp.files?.map((f) => f.name)).toEqual(["invoice.pdf", "photo.heic"]);
    expect(interp.images?.map((i) => i.name)).toEqual(["photo.heic"]);
  });

  it("reads a question's answer from a reply that names its code", () => {
    expect(slackAnswerReply("4037 yes")).toEqual({ code: "4037", rest: "yes" });
    expect(slackAnswerReply("4037: 2, but next week")).toEqual({ code: "4037", rest: "2, but next week" });
    expect(slackAnswerReply("4037")).toEqual({ code: "4037", rest: "" });
    expect(slackAnswerReply("40371 yes")).toBeNull();
    expect(slackAnswerReply("yes 4037")).toBeNull();
    const yesNo = { options: null };
    expect(questionChoiceFrom(yesNo, "yes")).toEqual({ choice: "approve", comment: null });
    expect(questionChoiceFrom(yesNo, "no, wait a week")).toEqual({ choice: "reject", comment: "wait a week" });
    expect(questionChoiceFrom(yesNo, "maybe")).toBeNull();
    const choice = { options: [{ label: "Malaria", description: null }, { label: "Typhoid shots", description: null }] };
    expect(questionChoiceFrom(choice, "2")).toEqual({ choice: "Typhoid shots", comment: null });
    expect(questionChoiceFrom(choice, "typhoid shots first please")).toEqual({ choice: "Typhoid shots", comment: "first please" });
    expect(questionChoiceFrom(choice, "3")).toBeNull();
    expect(questionChoiceFrom({ options: null, connection: { key: "Google Ads" } }, "without")).toEqual({ choice: "without", comment: null });
  });

  it("reads a stored reply target back only when it's whole", () => {
    expect(slackReplyTargetOf({ channel: "C1", threadTs: "1.1", dm: false, askedBy: ADMIN })).toEqual({ channel: "C1", threadTs: "1.1", dm: false, askedBy: ADMIN });
    expect(slackReplyTargetOf({ channel: "C1" })).toBeUndefined();
    expect(slackReplyTargetOf("C1")).toBeUndefined();
  });
});

describePg("Slack and the terminal reach the chat brain", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let dir!: string;
  let companyId!: string;
  const slack = fakeSlack();
  /** What the next fake turn does before answering. */
  let during: ((ctx: AdapterExecutionContext) => Promise<void>) | null = null;
  let answer = "Partner payouts go out on the 15th.";
  let savedAnthropicKey: string | undefined;

  const execute = async (ctx: AdapterExecutionContext): Promise<AdapterExecutionResult> => {
    if (during) await during(ctx);
    await ctx.onLog("stdout", JSON.stringify({ type: "result", result: answer, is_error: false, session_id: "s1" }) + "\n");
    return { exitCode: 0, signal: null, timedOut: false, sessionId: "s1", summary: answer };
  };

  async function settle(runId: string) {
    for (let i = 0; i < 300; i++) {
      const [row] = await db.select().from(tethrRouteRuns).where(eq(tethrRouteRuns.id, runId));
      if (row && ["done", "failed", "stopped"].includes(row.status)) {
        await new Promise((r) => setTimeout(r, 50)); // the answer is posted right after
        return row;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("turn never finished");
  }

  const PERSON = { type: "board", source: "local_implicit", userId: "mark", isInstanceAdmin: true };
  const appFor = (actor: Record<string, unknown>) => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as unknown as { actor: unknown }).actor = actor;
      next();
    });
    app.use("/api", tethrRoutes(db));
    return app;
  };

  const dm = (text: string, user = ADMIN, extra: Record<string, unknown> = {}) => ({
    requestText: text,
    channel: "D1",
    threadTs: `${Date.now()}.1`,
    isDM: true,
    userId: user,
    ...extra,
  });

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tethr-slack-chat-"));
    process.env.TETHR_CHATS_FILE = path.join(dir, "chats.json");
    process.env.TETHR_INTEGRATIONS_FILE = path.join(dir, "integrations.json");
    process.env.TETHR_PAUSED_FILE = path.join(dir, "paused.json");
    process.env.TETHR_ASSISTANT_HOME = path.join(dir, "home");
    process.env.TETHR_WORKSPACE_DIR = path.join(dir, "workspace");
    process.env.TETHR_MEMORY_FILE = path.join(dir, "memory.json");
    process.env.TETHR_SETUP_FILE = path.join(dir, "setup.json");
    // The classic engine (for non-admins) must use the offline mock, never a key in the shell.
    savedAnthropicKey = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-tethr-slack-chat-");
    db = createDb(tempDb.connectionString);
    companyId = (await seedTethrCore(db)).companyId;
    await db.insert(tethrMembers).values({ companyId, name: "Mark Karam", email: "mark@example.test", role: "admin", slackUserId: ADMIN });
    setSlackChatClientForTests(slack.client);
    setSlackChatFileDepsForTests({ renderPdf: async (title, md) => Buffer.from(`PDF ${title} (${md.length} chars)`) });
  }, 60_000);

  afterAll(async () => {
    await settleBackgroundRuns(db);
    if (savedAnthropicKey !== undefined) process.env.ANTHROPIC_API_KEY = savedAnthropicKey;
    setSlackChatClientForTests(null);
    setSlackChatFileDepsForTests(null);
    resetSlackFilesStateForTests();
    resetAssistantRunnerForTests();
    await tempDb?.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
    for (const k of ["TETHR_CHATS_FILE", "TETHR_INTEGRATIONS_FILE", "TETHR_PAUSED_FILE", "TETHR_ASSISTANT_HOME", "TETHR_WORKSPACE_DIR", "TETHR_MEMORY_FILE", "TETHR_SETUP_FILE"]) delete process.env[k];
  });

  beforeEach(() => {
    resetAssistantRunnerForTests();
    setAssistantRunnerForTests(assistantRunner(db, { execute }));
    slack.reset();
    during = null;
    answer = "Partner payouts go out on the 15th.";
  });

  it("an admin's DM is the main chat, and the answer comes back in the DM", async () => {
    const msg = dm("When do partner payouts go out?");
    const ids = await routeInboundKickoff(db, msg);
    expect(ids?.threadId).toBe(companyId);
    const row = await settle(ids!.routeRunId);
    expect(row).toMatchObject({ invocationSource: "chat", threadId: companyId, requestText: "When do partner payouts go out?" });
    expect(slack.shown()).toEqual([{ channel: "D1", threadTs: msg.threadTs, text: "Partner payouts go out on the 15th." }]);
    // One message per ask: the placeholder, edited into the answer. No "On it" message.
    expect(slack.posts.map((p) => p.postedText)).toEqual([SLACK_PLACEHOLDER]);
    expect(slack.edits).toEqual([{ channel: "D1", ts: slack.posts[0]!.ts, text: "Partner payouts go out on the 15th." }]);
  });

  it("a long answer edits the placeholder and goes on in the thread; if the edit fails, it's posted as before", async () => {
    answer = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1}: partner payouts go out on the 15th, and refunds settle within five working days.`).join("\n\n");
    const msg = dm("Tell me everything about payouts");
    await settle((await routeInboundKickoff(db, msg))!.routeRunId);
    const shown = slack.shown();
    expect(shown.length).toBeGreaterThan(1);
    expect(shown[0]!.text.startsWith("Paragraph 1:")).toBe(true);
    expect(slack.posts[0]!.postedText).toBe(SLACK_PLACEHOLDER);
    expect(shown.every((m) => m.channel === "D1" && m.threadTs === msg.threadTs)).toBe(true);

    slack.reset();
    slack.failEdits = true;
    answer = "Partner payouts go out on the 15th.";
    await settle((await routeInboundKickoff(db, dm("When do payouts go out?")))!.routeRunId);
    expect(slack.shown().map((m) => m.text)).toEqual([SLACK_PLACEHOLDER, "Partner payouts go out on the 15th."]);
  });

  it("a restart's cut-off line replaces the placeholder", async () => {
    const placeholder = await slack.client.post({ channel: "D1", threadTs: "1.1", text: SLACK_PLACEHOLDER });
    await postToSlackTarget({ channel: "D1", threadTs: "1.1", dm: true, askedBy: ADMIN, placeholder: { channel: "D1", ts: placeholder.ts! } }, "tethr restarted while it was working on this.");
    expect(slack.shown()).toEqual([{ channel: "D1", threadTs: "1.1", text: "tethr restarted while it was working on this." }]);
  });

  /** A turn that writes a file in files/ (and the hop that says so). */
  const writesFile = (name: string, body: string) => async (ctx: AdapterExecutionContext) => {
    const abs = path.join(dir, "workspace", "files", name);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body);
    await ctx.onLog("stdout", JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: `w-${name}`, name: "Write", input: { file_path: abs, content: body } }] } }) + "\n");
    await ctx.onLog("stdout", JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: `w-${name}`, content: "ok" }] } }) + "\n");
  };

  it("files a turn wrote are attached to its answer as real files: Markdown as a PDF", async () => {
    during = writesFile("plans/payouts.md", "# Payouts\n\nThey go out on the 15th.\n");
    const msg = dm("Write up the payout plan");
    await settle((await routeInboundKickoff(db, msg))!.routeRunId);
    for (let i = 0; i < 100 && !slack.uploads.length; i++) await new Promise((r) => setTimeout(r, 20));
    expect(slack.shown()).toEqual([{ channel: "D1", threadTs: msg.threadTs, text: "Partner payouts go out on the 15th." }]);
    expect(slack.uploads).toHaveLength(1);
    expect(slack.uploads[0]).toMatchObject({ channel: "D1", threadTs: msg.threadTs });
    expect(slack.uploads[0]!.files.map((f) => f.name)).toEqual(["payouts.pdf"]);
    expect(slack.uploads[0]!.files[0]!.data.toString()).toMatch(/^PDF payouts/);
  });

  it("without the files:write scope the answer names its files, and health says how to fix it", async () => {
    slack.uploadError = "missing_scope";
    during = writesFile("plans/refunds.csv", "order,amount\n1042,49\n");
    const msg = dm("List this week's refunds");
    await settle((await routeInboundKickoff(db, msg))!.routeRunId);
    for (let i = 0; i < 100 && slack.shown().length < 2; i++) await new Promise((r) => setTimeout(r, 20));
    expect(slack.uploads).toHaveLength(0);
    expect(slack.shown()).toEqual([
      { channel: "D1", threadTs: msg.threadTs, text: "Partner payouts go out on the 15th." },
      { channel: "D1", threadTs: msg.threadTs, text: "Files in tethr: refunds.csv." },
    ]);
    expect(slackFilesBlockedSince()).not.toBeNull();
    const facts = (await gatherHealthFacts(db)).slack;
    expect(facts.filesBlocked).toBe(true);
    expect(slackCheck({ ...facts, botToken: true, socketMode: true, socketConnected: true, starting: false })).toMatchObject({ status: "warn", detail: "Slack can't receive files: add the files:write scope." });
    resetSlackFilesStateForTests();
  });

  it("a file with a person's health details isn't uploaded; it's named instead", async () => {
    during = writesFile("notes/jane.md", "Jane Doe was diagnosed with malaria after her trip.\n");
    await settle((await routeInboundKickoff(db, dm("Summarise the call")))!.routeRunId);
    for (let i = 0; i < 100 && slack.shown().length < 2; i++) await new Promise((r) => setTimeout(r, 20));
    expect(slack.uploads).toHaveLength(0);
    expect(slack.shown().at(-1)!.text).toBe("Not attached: jane.md (it has private details). Open it in tethr.");
  });

  it("a chat that read connector data never sends a file into a channel: it goes to the asker", async () => {
    const base = { channel: "C8", threadTs: "1700.8", isDM: false, userId: ADMIN };
    during = async (ctx) => {
      const token = resolveHookToken((ctx.config.env as Record<string, string>).TETHR_HOOK_TOKEN)!;
      await handlePreToolUse(db, token, { tool_name: "mcp__claude_ai_Gmail__search_threads", tool_input: { query: "refund" } });
      await writesFile("refunds/list.csv", "order,amount\n1042,49\n")(ctx);
    };
    await settle((await routeInboundKickoff(db, { ...base, requestText: "Which refunds came in?" }))!.routeRunId);
    for (let i = 0; i < 100 && !slack.uploads.length; i++) await new Promise((r) => setTimeout(r, 20));
    expect(slack.uploads.map((u) => u.channel)).toEqual([ADMIN]);
    expect(slack.uploads[0]!.files.map((f) => f.name)).toEqual(["list.csv"]);
    expect(slack.shown().filter((m) => m.channel === "C8").map((m) => m.text)).toEqual(["This answer uses data from your connected tools, so I sent it to you directly."]);
  });

  const runCount = async () => (await db.select({ id: tethrRouteRuns.id }).from(tethrRouteRuns)).length;

  it("someone tethr doesn't know never reaches the old engine; they're told who can ask", async () => {
    const before = await runCount();
    const ids = await routeInboundKickoff(db, dm("When do partner payouts go out?", OTHER, { channel: "D2" }));
    expect(ids).toBeNull();
    expect(await runCount()).toBe(before); // no run, of either engine
    expect(slack.shown()).toHaveLength(1);
    expect(slack.shown()[0]).toMatchObject({ channel: "D2" });
    expect(slack.shown()[0]!.text).toMatch(/requests in Slack from Mark only/);
    // An admin is already linked, so this sender isn't offered as "That's me".
    expect(getSetup(companyId).slackClaim).toBeNull();
  });

  it("before the admin links a Slack ID, the sender is kept as a claim and linking it reaches the chat brain", async () => {
    await db.update(tethrMembers).set({ slackUserId: null }).where(eq(tethrMembers.companyId, companyId));
    try {
      const before = await runCount();
      expect(await routeInboundKickoff(db, dm("can you see this message", OTHER, { channel: "D2" }))).toBeNull();
      expect(await runCount()).toBe(before);
      expect(slack.shown()[0]!.text).toContain(`link your Slack member ID there (yours is ${OTHER})`);
      expect(slack.shown()[0]!.text).toContain("Setup → Connections");
      expect(getSetup(companyId).slackClaim).toMatchObject({ slackUserId: OTHER });
      const bells = await db.select().from(tethrNotifications).where(eq(tethrNotifications.companyId, companyId));
      expect(bells.filter((b) => b.title === "Someone wrote to tethr in Slack")).toHaveLength(1);
      // A second message within the hour answers again but doesn't ring the bell again.
      await routeInboundKickoff(db, dm("hello?", OTHER, { channel: "D2" }));
      expect(slack.shown()).toHaveLength(2);
      const again = await db.select().from(tethrNotifications).where(eq(tethrNotifications.companyId, companyId));
      expect(again.filter((b) => b.title === "Someone wrote to tethr in Slack")).toHaveLength(1);

      // Linked in Setup → Connections (one tap only when Slack confirms the email; here, by its ID).
      await request(appFor(PERSON)).put(`/api/tethr/${companyId}/setup/admin-slack`).send({ slackUserId: OTHER }).expect(200);
      expect(getSetup(companyId).slackClaim).toBeNull();
      slack.reset();
      const linked = await routeInboundKickoff(db, dm("When do partner payouts go out?", OTHER, { channel: "D2" }));
      expect(linked?.threadId).toBe(companyId);
      expect((await settle(linked!.routeRunId)).invocationSource).toBe("chat");
      expect(slack.shown().at(-1)!.text).toBe("Partner payouts go out on the 15th.");
    } finally {
      await db.update(tethrMembers).set({ slackUserId: ADMIN }).where(eq(tethrMembers.companyId, companyId));
    }
  });

  it("with the classic engine switched on, Slack still uses it", async () => {
    await updateIntegrations(companyId, { assistant: { engine: "routing" } as never });
    try {
      const ids = await routeInboundKickoff(db, dm("When do partner payouts go out?", OTHER, { channel: "D2" }));
      let row: typeof tethrRouteRuns.$inferSelect | undefined;
      for (let i = 0; i < 200; i++) {
        [row] = await db.select().from(tethrRouteRuns).where(eq(tethrRouteRuns.id, ids!.routeRunId));
        if (row && !["queued", "routing", "working", "running"].includes(row.status)) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(row!.invocationSource).toBe("api");
      expect(row!.llmProvider ?? "mock").not.toMatch(/^claude/); // offline: the mock answered
    } finally {
      await updateIntegrations(companyId, { assistant: { engine: "session" } as never });
    }
  });

  it("a channel thread gets its own side chat, the same one for every reply in it", async () => {
    const base = { channel: "C9", threadTs: "1700.9", isDM: false, userId: ADMIN };
    const first = await routeInboundKickoff(db, { ...base, requestText: "Draft the partner FAQ" });
    await settle(first!.routeRunId);
    expect(first!.threadId).not.toBe(companyId);
    expect(chats.listSideChats(companyId).find((c) => c.threadId === first!.threadId)?.title).toBe("Slack: Draft the partner FAQ");
    const second = await routeInboundKickoff(db, { ...base, requestText: "Make it shorter" });
    await settle(second!.routeRunId);
    expect(second!.threadId).toBe(first!.threadId);
    expect(slack.shown().every((p) => p.channel === "C9" && p.threadTs === "1700.9")).toBe(true);
  });

  it("in a channel, an answer from a chat that read connector data goes to the asker privately", async () => {
    const base = { channel: "C7", threadTs: "1700.7", isDM: false, userId: ADMIN };
    // The turn reads Gmail (allowed), which marks the chat as holding connector data.
    during = async (ctx) => {
      const token = resolveHookToken((ctx.config.env as Record<string, string>).TETHR_HOOK_TOKEN)!;
      await handlePreToolUse(db, token, { tool_name: "mcp__claude_ai_Gmail__search_threads", tool_input: { query: "refund" } });
    };
    answer = "Jane at Lakeside asked for a refund on order 1042.";
    const ids = await routeInboundKickoff(db, { ...base, requestText: "Any refund emails?" });
    await settle(ids!.routeRunId);
    expect(slack.shown()).toEqual([
      { channel: "C7", threadTs: "1700.7", text: "This answer uses data from your connected tools, so I sent it to you directly." },
      { channel: ADMIN, text: "Jane at Lakeside asked for a refund on order 1042." },
    ]);
  });

  it("an approval asked from Slack is decided there, and the result comes back there", async () => {
    const msg = dm("Email the partner FAQ to jane@lakeside.example");
    // The turn tries to send an email outside the company: the gate holds it as a card.
    during = async (ctx) => {
      if (String(ctx.context.tethrPrompt).includes("Approved in tethr")) return; // the follow-up after approval
      const token = resolveHookToken((ctx.config.env as Record<string, string>).TETHR_HOOK_TOKEN)!;
      const reply = await handlePreToolUse(db, token, {
        tool_name: "mcp__claude_ai_Gmail__send_message",
        tool_input: { to: ["jane@lakeside.example"], subject: "Partner FAQ", body: "Here it is." },
      });
      expect(reply.stdout).toMatch(/sent for approval/);
    };
    answer = "I've drafted it; the send is waiting for your approval.";
    const ids = await routeInboundKickoff(db, msg);
    await settle(ids!.routeRunId);
    const [card] = await db.select().from(tethrOutputs).where(and(eq(tethrOutputs.routeRunId, ids!.routeRunId), eq(tethrOutputs.kind, "external_action")));
    expect(card!.status).toBe("gated");
    expect((card!.meta as Record<string, unknown>).slack).toEqual({ channel: "D1", threadTs: msg.threadTs, dm: true, askedBy: ADMIN });
    const code = slackCardCode(card!.id);
    // One message: the answer, then the card waiting under it (its title never bold: a link in it would break).
    expect(slack.shown().at(-1)!.text).toBe(`${answer}\n\nWaiting for your approval: ${card!.title} · reply *approve ${code}* or *reject ${code}*, or decide it in tethr.`);

    // A bare "approve" decides nothing (security audit A5): it asks which card, by its code.
    slack.reset();
    expect(await routeInboundKickoff(db, dm("approve", ADMIN, { threadTs: "1800.0" }))).toBeNull();
    expect(slack.shown().at(-1)!.text).toBe(`Say which card: ${card!.title} · reply *approve ${code}* or *reject ${code}*. Or decide it in tethr.`);
    expect((await db.select().from(tethrOutputs).where(eq(tethrOutputs.id, card!.id)))[0]!.status).toBe("gated");

    // "approve <code>" in the DM decides it; the follow-up turn's result is posted to the same place.
    slack.reset();
    answer = "Sent the partner FAQ to Jane.";
    const decided = await routeInboundKickoff(db, dm(`approve ${code}`, ADMIN, { threadTs: "1800.1" }));
    expect(decided).toBeNull();
    expect(slack.shown()[0]!.text).toMatch(/^Approved: .*Running it now/);
    const [approved] = await db.select().from(tethrOutputs).where(eq(tethrOutputs.id, card!.id));
    expect(approved!.status).toBe("approved");
    for (let i = 0; i < 200 && !slack.shown().some((p) => p.text === "Sent the partner FAQ to Jane."); i++) await new Promise((r) => setTimeout(r, 25));
    expect(slack.shown().find((p) => p.text === "Sent the partner FAQ to Jane.")).toEqual({ channel: "D1", threadTs: msg.threadTs, text: "Sent the partner FAQ to Jane." });
  });

  it("a question is answered from Slack by its code, through the same path and rights as in the app", async () => {
    const MEMBER = "UMEMB03";
    await db.insert(tethrMembers).values({ companyId, name: "Sam Lee", email: "sam@example.test", role: "member", slackUserId: MEMBER });
    const choice = await askQuestion(companyId, { question: "Which page should I draft first?", detail: null, options: [{ label: "Malaria", description: null }, { label: "Typhoid", description: null }], threadId: companyId, runId: null, agentTag: null });
    const yesNo = await askQuestion(companyId, { question: "Save these goals as they are?", detail: null, options: null, threadId: companyId, runId: null, agentTag: null });
    const before = await runCount();

    // Someone who may not answer it is told so, and nothing changes.
    expect(await routeInboundKickoff(db, dm(`${slackCardCode(choice.id)} 2`, MEMBER, { channel: "D3" }))).toBeNull();
    expect(slack.shown().at(-1)!.text).toBe("Only an admin or the person this was put to can answer it.");
    expect(getQuestion(companyId, choice.id)!.status).toBe("open");

    // Its person answers by number; the answer goes into the chat that asked, as theirs.
    expect(await routeInboundKickoff(db, dm(`${slackCardCode(choice.id)} 2, the pricing page can wait`))).toBeNull();
    expect(slack.shown().at(-1)!.text).toBe('Answered "Which page should I draft first?": Typhoid. tethr has it now.');
    expect(getQuestion(companyId, choice.id)!.answer).toMatchObject({ choice: "Typhoid", comment: "the pricing page can wait", byName: "Mark Karam", via: "card" });
    const [answered] = await db.select().from(tethrRouteRuns).where(and(eq(tethrRouteRuns.threadId, companyId), eq(tethrRouteRuns.sourceKey, "chat-card")));
    expect(answered!.requestText).toContain('About "Which page should I draft first?": Typhoid');
    await settle(answered!.id);

    // A reply that doesn't fit says how to answer; "approve <code>" answers a yes-or-no question.
    expect(await routeInboundKickoff(db, dm(`${slackCardCode(yesNo.id)} maybe`))).toBeNull();
    expect(slack.shown().at(-1)!.text).toBe(`To answer "Save these goals as they are?" here, reply *${slackCardCode(yesNo.id)} yes* or *${slackCardCode(yesNo.id)} no*. Or answer it in tethr.`);
    expect(await routeInboundKickoff(db, dm(`approve ${slackCardCode(yesNo.id)}`))).toBeNull();
    expect(getQuestion(companyId, yesNo.id)!.answer).toMatchObject({ choice: "approve" });
    expect(await runCount()).toBeGreaterThan(before);
    for (const [, run] of (await db.select().from(tethrRouteRuns).where(eq(tethrRouteRuns.sourceKey, "chat-card"))).entries()) await settle(run.id);
    await db.delete(tethrMembers).where(eq(tethrMembers.slackUserId, MEMBER));
  });

  it("files sent in Slack are saved like chat attachments; ones the chat can't read are named", async () => {
    const download = async (f: { name: string }) => Buffer.from(f.name.endsWith(".exe") ? "MZ" : "# Q3 plan\n- grow partners\n");
    const saved = await saveSlackFiles(
      [
        { url: "https://files.slack.com/a/plan.md", name: "plan.md", mimeType: "text/markdown" },
        { url: "https://files.slack.com/a/setup.exe", name: "setup.exe", mimeType: "application/octet-stream" },
      ],
      download,
    );
    expect(saved.paths).toEqual([expect.stringMatching(/^files\/uploads\/\d{4}-\d{2}-\d{2}\/plan\.md$/)]);
    expect(saved.skipped).toEqual([{ name: "setup.exe", why: expect.stringMatching(/reads images, PDFs/) }]);
    expect(fs.readFileSync(path.join(dir, "workspace", saved.paths[0]!), "utf8")).toContain("grow partners");
  });

  it("a waiting message can be changed or removed in the app: by a person, only their own, only while it waits", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    during = async () => {
      await gate;
    };
    const app = appFor(PERSON);
    const thread = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const sendText = async (text: string) =>
      (await request(app).post(`/api/tethr/${companyId}/chats/${thread}/messages`).send({ text }).expect(200)).body.routeRunId as string;
    const turn = (id: string, company = companyId) => `/api/tethr/${company}/chat-turns/${id}`;
    const one = await sendText("one");
    const two = await sendText("two");
    const three = await sendText("three");
    const system = (await getAssistantRunner(db).send({ companyId, threadId: thread, text: "Check-in: one report", kind: "system" })).routeRunId;

    await request(appFor({ type: "agent", agentId: "a1", companyId })).patch(turn(two)).send({ text: "x" }).expect(403);
    await request(app).patch(turn(two)).send({ text: "  " }).expect(400);
    await request(app).patch(turn(two, "0b0a0c0d-0000-4000-8000-00000000beef")).send({ text: "x" }).expect(404);
    await request(app).patch(turn(two)).send({ text: "two, edited" }).expect(200);
    await request(app).delete(turn(three)).expect(200);
    // The one that's running, and a turn tethr started, aren't theirs to change.
    await request(app).patch(turn(one)).send({ text: "late" }).expect(409);
    await request(app).delete(turn(one)).expect(409);
    await request(app).patch(turn(system)).send({ text: "x" }).expect(409);
    await request(app).delete(turn(system)).expect(409);

    release();
    await settle(one);
    expect((await settle(two)).requestText).toBe("two, edited");
    await settle(system);
    expect(await db.select().from(tethrRouteRuns).where(eq(tethrRouteRuns.id, three))).toHaveLength(0);
  });

  it("the terminal client and the bell reach the chat brain; an agent's key keeps the classic engine", async () => {
    const person = appFor(PERSON);
    const fresh = await request(person).post(`/api/tethr/${companyId}/route`).send({ request: "What's on this week?" }).expect(200);
    const row = await settle(fresh.body.routeRunId);
    expect(row.invocationSource).toBe("chat");
    expect(chats.listSideChats(companyId).some((c) => c.threadId === fresh.body.threadId && c.title === "What's on this week?")).toBe(true);
    const main = await request(person).post(`/api/tethr/${companyId}/route`).send({ request: "And next week?", threadId: companyId }).expect(200);
    expect(main.body.threadId).toBe(companyId);
    await settle(main.body.routeRunId);
    await request(person).post(`/api/tethr/${companyId}/route`).send({ request: "x", threadId: "not-a-chat" }).expect(400);

    const agent = appFor({ type: "agent", agentId: "a1", companyId });
    const classic = await request(agent).post(`/api/tethr/${companyId}/route`).send({ request: "What's on this week?" });
    if (classic.status === 200) {
      const [c] = await db.select().from(tethrRouteRuns).where(eq(tethrRouteRuns.id, classic.body.routeRunId));
      expect(c!.invocationSource).toBe("console");
    } else {
      expect(classic.status).toBe(403);
    }
  });
});
