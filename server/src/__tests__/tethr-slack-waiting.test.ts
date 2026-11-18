import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, heartbeatRuns, tethrMembers, tethrRouteRuns } from "@paperclipai/db";
import { seedTethrCore } from "../tethr/seed/tethr-core.ts";
import { orgService } from "../tethr/org.ts";
import { gatingService } from "../tethr/gating.ts";
import { answerQuestion, askQuestion } from "../tethr/assistant/questions.ts";
import { tellPersonAboutQuestion } from "../tethr/assistant/person-tools.ts";
import { ownChatsService } from "../tethr/own-chats.ts";
import { setSlackClientForTests } from "../tethr/slack-client.ts";
import { slackCardCode } from "../tethr/slack-codes.ts";
import {
  flushWaitingForTests,
  NOTHING_WAITS,
  pendingWaitingForTests,
  resetWaitingForTests,
  waitingLine,
  waitingStore,
  waitingText,
  watchWaiting,
} from "../tethr/slack-waiting.ts";
import { fakeSlack } from "./helpers/fake-slack.js";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { settleBackgroundRuns } from "./helpers/settle-background.js";

// Phase 35: one living "waiting on you" message per person on Slack, instead of
// a DM per card and "a question is waiting" pings with no question in them.

const ID = "0f3b2a10-0000-4000-8000-000000000001";

describe("the waiting list, in words", () => {
  it("writes one line per item: who asks, what, the amount, and how to answer from Slack", () => {
    const code = slackCardCode(ID);
    expect(waitingLine({ id: ID, kind: "card", from: "@paid-ads", title: "Changing Google Ads: add keywords", amountUsd: 1200 })).toBe(
      `• @paid-ads: Changing Google Ads: add keywords ($1,200) · reply *approve ${code}* or *reject ${code}*`,
    );
    // A title with a link is never put between * markers (Slack took the * into the address).
    const linked = waitingLine({ id: ID, kind: "card", from: "@sage", title: "Opening https://community.cloudflare.com/t/cache-rules/123" });
    expect(linked).toBe(`• @sage: Opening https://community.cloudflare.com/t/cache-rules/123 · reply *approve ${code}* or *reject ${code}*`);
    expect(linked).not.toMatch(/\*Opening|123\*/);
    expect(waitingLine({ id: ID, kind: "question", from: "tethr", title: "Save these goals as they are?" })).toBe(`• tethr asks: Save these goals as they are? · reply *${code} yes* or *${code} no*`);
    expect(waitingLine({ id: ID, kind: "question", from: "@seo", title: "Which page first?", options: ["Malaria", "Typhoid", "Cholera"] })).toBe(
      `• @seo asks: Which page first? · 1. Malaria  2. Typhoid  3. Cholera · reply *${code} 1*, *${code} 2* or *${code} 3*`,
    );
    expect(waitingLine({ id: ID, kind: "connection", from: "@paid-ads", title: "@paid-ads needs Google Ads" })).toBe(
      `• @paid-ads: @paid-ads needs Google Ads · connect it in tethr, or reply *${code} without* to carry on without it`,
    );
    expect(waitingLine({ id: ID, kind: "checklist", from: "@paid-ads", title: "Launch the spring campaign", steps: { total: 5, done: 2 } })).toBe(
      "• @paid-ads's checklist: Launch the spring campaign (2 of 5 steps done) · tick it off in tethr",
    );
    // Private details never go to Slack: the line says where to read it.
    expect(waitingLine({ id: ID, kind: "question", from: "@ops", title: "Reply to Jane Doe about her malaria diagnosis?", private: true })).toBe(
      "• @ops asks something with private details (open it in tethr to read it)",
    );
  });

  it("heads the list, links into tethr when it has an address, and says so when nothing waits", () => {
    expect(waitingText([])).toBe(NOTHING_WAITS);
    const items = [{ id: ID, kind: "card" as const, from: "tethr", title: "Send the partner FAQ" }];
    expect(waitingText(items).split("\n")).toEqual(["*Waiting on you in tethr* (1)", waitingLine(items[0]!), "Reply here with a code, or open Needs you in tethr."]);
    process.env.PAPERCLIP_PUBLIC_URL = "https://tethr.example.com/";
    try {
      expect(waitingText(items).split("\n").at(-1)).toBe("<https://tethr.example.com/queue|Open Needs you in tethr>");
    } finally {
      delete process.env.PAPERCLIP_PUBLIC_URL;
    }
    const many = Array.from({ length: 15 }, (_, i) => ({ ...items[0]!, id: `${ID.slice(0, -2)}${String(i).padStart(2, "0")}` }));
    expect(waitingText(many)).toContain("…and 3 more in tethr.");
  });
});

const support = await getEmbeddedPostgresTestSupport();
const describePg = support.supported ? describe : describe.skip;

describePg("one living waiting list per person on Slack", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let dir!: string;
  let companyId!: string;
  let tethrAgentId!: string;
  let samId!: string;
  const ADMIN = "UADMIN01";
  const SAM = "USAM0002";
  const slack = fakeSlack();

  const card = (title: string, extra: { routeRunId?: string; heartbeatRunId?: string; sensitivity?: "external" | "spend" | "internal"; meta?: Record<string, unknown> } = {}) =>
    gatingService(db).createOutput({
      companyId,
      agentId: tethrAgentId,
      agentTag: "@tethr",
      kind: extra.sensitivity === "internal" ? "brief" : "external_action",
      title,
      body: "x",
      sensitivity: extra.sensitivity ?? "external",
      routeRunId: extra.routeRunId ?? null,
      heartbeatRunId: extra.heartbeatRunId ?? null,
      meta: extra.meta,
    });
  const reject = (outputId: string) => gatingService(db).decide({ companyId, outputId, decision: "reject", reviewer: "mark" });
  const dmTo = (slackId: string) => slack.shown().filter((m) => m.channel === slackId);

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tethr-slack-waiting-"));
    for (const [key, file] of [
      ["TETHR_SLACK_WAITING_FILE", "waiting.json"],
      ["TETHR_CHATS_FILE", "chats.json"],
      ["TETHR_INTEGRATIONS_FILE", "integrations.json"],
      ["TETHR_QUESTIONS_FILE", "questions.json"],
      ["TETHR_CHECKLISTS_FILE", "checklists.json"],
      ["TETHR_SETUP_FILE", "setup.json"],
    ] as const) {
      process.env[key] = path.join(dir, file);
    }
    process.env.TETHR_ASSISTANT_HOME = path.join(dir, "home");
    process.env.TETHR_WORKSPACE_DIR = path.join(dir, "workspace");
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-tethr-slack-waiting-");
    db = createDb(tempDb.connectionString);
    companyId = (await seedTethrCore(db)).companyId;
    tethrAgentId = (await orgService(db).getRouterProfile(companyId))!.agent.id;
    await db.insert(tethrMembers).values({ companyId, name: "Mark Karam", email: "mark@example.test", role: "admin", slackUserId: ADMIN });
    [{ id: samId }] = await db.insert(tethrMembers).values({ companyId, name: "Sam Lee", email: "sam@example.test", role: "member", slackUserId: SAM }).returning({ id: tethrMembers.id });
    setSlackClientForTests(slack.client);
    watchWaiting(db);
  }, 60_000);

  afterAll(async () => {
    resetWaitingForTests();
    setSlackClientForTests(null);
    await settleBackgroundRuns(db);
    await tempDb?.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("batches new items, posts one list, edits it on a decision, re-posts for something new, and survives a restart", async () => {
    // An agent's or tethr's own card is new for its person: batched, not posted at once.
    const one = await card("Email the partner FAQ to jane@lakeside.example");
    const two = await card("Run the refund for order 1042", { sensitivity: "spend", meta: { spend: { amountUsd: 49, withinBudget: false } } });
    expect(pendingWaitingForTests(companyId)).toEqual({ batch: true });
    expect(slack.posts).toHaveLength(0);
    await flushWaitingForTests(db, companyId);
    // One message for the admin (both are an admin's to decide); Sam may decide neither, so nothing for him.
    expect(dmTo(ADMIN)).toHaveLength(1);
    expect(dmTo(SAM)).toHaveLength(0);
    const first = dmTo(ADMIN)[0]!.text.split("\n");
    expect(first[0]).toBe("*Waiting on you in tethr* (2)");
    expect(first).toContain(`• tethr: Run the refund for order 1042 ($49) · reply *approve ${slackCardCode(two!.id)}* or *reject ${slackCardCode(two!.id)}*`);
    expect(first).toContain(`• tethr: Email the partner FAQ to jane@lakeside.example · reply *approve ${slackCardCode(one!.id)}* or *reject ${slackCardCode(one!.id)}*`);

    // A decision anywhere edits the list in place: no new message, no ping.
    await reject(two!.id);
    expect(pendingWaitingForTests(companyId)).toEqual({ batch: false });
    await flushWaitingForTests(db, companyId);
    expect(slack.posts).toHaveLength(1);
    expect(slack.edits).toHaveLength(1);
    expect(dmTo(ADMIN)[0]!.text.split("\n")[0]).toBe("*Waiting on you in tethr* (1)");

    // Something new: the old list is deleted and a fresh one posted (one ping per batch).
    const question = await askQuestion(companyId, { question: "Which page should I draft first?", detail: null, options: [{ label: "Malaria", description: null }, { label: "Typhoid", description: null }], threadId: companyId, runId: null, agentTag: null });
    await tellPersonAboutQuestion(db, companyId, question, true);
    await flushWaitingForTests(db, companyId);
    expect(slack.removed).toHaveLength(1);
    expect(slack.posts).toHaveLength(2);
    expect(dmTo(ADMIN)).toHaveLength(1);
    expect(dmTo(ADMIN)[0]!.text).toContain(`• tethr asks: Which page should I draft first? · 1. Malaria  2. Typhoid · reply *${slackCardCode(question.id)} 1* or *${slackCardCode(question.id)} 2*`);
    const living = waitingStore.get(companyId).people?.[(await adminId())]!;
    expect(living).toMatchObject({ slackUserId: ADMIN, channel: "DADMIN01", ts: slack.posts[1]!.ts });

    // A restart forgets everything in memory: the next decision still edits the same message.
    resetWaitingForTests();
    watchWaiting(db);
    await reject(one!.id);
    await flushWaitingForTests(db, companyId);
    expect(slack.posts).toHaveLength(2);
    expect(slack.edits.at(-1)).toMatchObject({ channel: "DADMIN01", ts: living.ts });

    // Nothing waits: the list says so in one line (kept, so the ping that led here isn't a dead end).
    await answerQuestion(companyId, question.id, { choice: "Typhoid", by: "mark" });
    await flushWaitingForTests(db, companyId);
    expect(dmTo(ADMIN)).toEqual([{ channel: ADMIN, text: NOTHING_WAITS }]);

    // A new item told just before a restart is still told after it (kept in the store).
    const three = await card("Email the price table to the team");
    await new Promise((r) => setTimeout(r, 50));
    resetWaitingForTests();
    watchWaiting(db);
    expect(waitingStore.get(companyId).pendingLoud).toContain(three!.id);
    await flushWaitingForTests(db, companyId);
    expect(dmTo(ADMIN)).toHaveLength(1);
    expect(dmTo(ADMIN)[0]!.text).toContain("Email the price table to the team");
    expect(slack.posts).toHaveLength(3);
    expect(waitingStore.get(companyId).pendingLoud ?? []).not.toContain(three!.id);
    await reject(three!.id);
    await flushWaitingForTests(db, companyId);
  });

  it("each person gets only what is theirs; a question put to Sam goes to Sam, with its words", async () => {
    const samsChat = await ownChatsService(db).mainThreadOfMember(companyId, samId);
    const question = await askQuestion(companyId, { question: "Post the spring update on LinkedIn?", detail: null, options: null, threadId: samsChat, runId: null, agentTag: null });
    await tellPersonAboutQuestion(db, companyId, question, true);
    await flushWaitingForTests(db, companyId);
    expect(dmTo(SAM)).toHaveLength(1);
    expect(dmTo(SAM)[0]!.text).toContain(`• tethr asks: Post the spring update on LinkedIn? · reply *${slackCardCode(question.id)} yes* or *${slackCardCode(question.id)} no*`);
    // The admin may answer it too, but it is put to Sam by name: it isn't on the admin's list.
    expect(dmTo(ADMIN).every((m) => !m.text.includes("LinkedIn"))).toBe(true);
    // A question that holds someone's health details shows on the list without its words.
    const health = await askQuestion(companyId, { question: "Reply to Jane Doe about her malaria prescription?", detail: null, options: null, threadId: samsChat, runId: null, agentTag: null });
    await tellPersonAboutQuestion(db, companyId, health, true);
    await flushWaitingForTests(db, companyId);
    expect(dmTo(SAM)[0]!.text).toContain("• tethr asks something with private details (open it in tethr to read it)");
    expect(dmTo(SAM)[0]!.text).not.toMatch(/Jane|malaria/);
    await answerQuestion(companyId, health.id, { choice: "reject", by: "sam" });
    await answerQuestion(companyId, question.id, { choice: "approve", by: "sam" });
    await flushWaitingForTests(db, companyId);
    expect(dmTo(SAM)).toEqual([{ channel: SAM, text: NOTHING_WAITS }]);
  });

  it("is quiet for a card made in front of its person, and for work that was simply filed", async () => {
    const posts = slack.posts.length;
    // A card from a person's own message in the app joins their list without a ping: an edit, not a new message.
    const [turn] = await db.insert(tethrRouteRuns).values({ companyId, requestText: "Send the FAQ", invocationSource: "chat", threadId: companyId, status: "done", hops: [] }).returning();
    const inFront = await card("Email the partner FAQ to jane@lakeside.example", { routeRunId: turn!.id });
    expect(pendingWaitingForTests(companyId)).toEqual({ batch: false });
    await flushWaitingForTests(db, companyId);
    expect(slack.posts.length).toBe(posts);
    expect(dmTo(ADMIN)[0]!.text).toContain("Email the partner FAQ to jane@lakeside.example");
    await reject(inFront!.id);
    await flushWaitingForTests(db, companyId);
    expect(dmTo(ADMIN)[0]!.text).toBe(NOTHING_WAITS);

    // A deliverable a heartbeat filed (it used to DM "filed: …"): nothing waits, so nothing goes to Slack.
    const [beat] = await db.insert(heartbeatRuns).values({ companyId, agentId: tethrAgentId }).returning({ id: heartbeatRuns.id });
    const edits = slack.edits.length;
    await card("Weekly brief", { sensitivity: "internal", heartbeatRunId: beat!.id });
    expect(pendingWaitingForTests(companyId)).toBeNull();
    await flushWaitingForTests(db, companyId);
    expect(slack.posts.length).toBe(posts);
    expect(slack.edits.length).toBe(edits);
  });

  async function adminId(): Promise<string> {
    const rows = await db.select().from(tethrMembers);
    return rows.find((r) => r.slackUserId === ADMIN)!.id;
  }
});
