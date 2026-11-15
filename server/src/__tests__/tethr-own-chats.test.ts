import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { AdapterExecutionContext, AdapterExecutionResult } from "@paperclipai/adapter-utils";
import { createDb, tethrAgentProfiles, tethrMembers, tethrNotifications, tethrOutputs, tethrRouteRuns } from "@paperclipai/db";
import { assistantRunner, resetAssistantRunnerForTests, setAssistantRunnerForTests } from "../tethr/assistant/runner.ts";
import { askQuestion } from "../tethr/assistant/questions.ts";
import { tellPersonAboutQuestion } from "../tethr/assistant/person-tools.ts";
import * as chats from "../tethr/chats.ts";
import { cardBellTitle, gatingService } from "../tethr/gating.ts";
import { notificationService } from "../tethr/notify.ts";
import { stableThreadId } from "../tethr/ids.ts";
import { slackCardCode } from "../tethr/slack-codes.ts";
import { chatAccess, mainThreadOf, systemThreads, type ChatWorld } from "../tethr/own-chats.ts";
import type { Who } from "../tethr/rights.ts";
import { AGENT_JOINED_SOURCE, AGENT_REPORT_SOURCE, deliverAgentReport, postJoinedCard } from "../tethr/team-report.ts";
import { teamConnectorLabels, teamService } from "../tethr/team.ts";
import { validateTeamSpec } from "../tethr/team-spec.ts";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { settleBackgroundRuns } from "./helpers/settle-background.js";

// Phase 33: each person has their own chat with tethr. The first admin keeps the
// company's original chat with its history; a side chat is its owner's alone
// unless shared; an agent's chat is open to its person and the admins; and no
// chat route hands one person's conversation to another.

const COMPANY = "11111111-1111-4111-8111-111111111111";
const FIRST = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SECOND_ADMIN = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const MEMBER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const OTHER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

const first: Who = { role: "admin", memberId: FIRST };
const secondAdmin: Who = { role: "admin", memberId: SECOND_ADMIN };
const member: Who = { role: "member", memberId: MEMBER };
const other: Who = { role: "member", memberId: OTHER };
const standIn: Who = { role: "admin", memberId: null };
const stranger: Who = { role: "viewer", memberId: null };
const readOnly: Who = { role: "viewer", memberId: MEMBER };

describe("whose chat it is", () => {
  const base = { companyId: COMPANY, firstAdminId: FIRST };
  const memberMain = mainThreadOf(base, MEMBER);
  const [operations] = systemThreads(COMPANY);
  const world: ChatWorld = {
    ...base,
    mains: new Map([
      [memberMain, MEMBER],
      [mainThreadOf(base, OTHER), OTHER],
      [mainThreadOf(base, SECOND_ADMIN), SECOND_ADMIN],
    ]),
    side: new Map([
      ["side-member", { ownerMemberId: MEMBER, shared: false }],
      ["side-shared", { ownerMemberId: MEMBER, shared: true }],
      ["side-legacy", { ownerMemberId: null, shared: false }],
    ]),
    removed: new Map<string, string | null>([["side-gone", MEMBER]]),
    agents: new Map([["agent-thread", { tag: "@ads", ownerMemberId: MEMBER }]]),
    system: new Set(systemThreads(COMPANY)),
  };
  const may = (who: Who, threadId: string) => {
    const a = chatAccess(world, who, threadId);
    return `${a.read ? "r" : "-"}${a.write ? "w" : "-"}${a.manage ? "m" : "-"}`;
  };

  it("gives each person their own main chat, and the first admin the company's original one", () => {
    expect(mainThreadOf(base, FIRST)).toBe(COMPANY);
    expect(mainThreadOf(base, null)).toBe(COMPANY);
    expect(memberMain).toBe(stableThreadId(`member:${MEMBER}`, COMPANY));
    expect(memberMain).not.toBe(mainThreadOf(base, OTHER));

    expect([first, secondAdmin, member, other, standIn, stranger].map((who) => may(who, COMPANY))).toEqual(["rwm", "---", "---", "---", "rwm", "---"]);
    // An admin gets no key to another person's own chat.
    expect([first, secondAdmin, member, other].map((who) => may(who, memberMain))).toEqual(["---", "---", "rwm", "---"]);
  });

  it("keeps a side chat its owner's alone until they share it", () => {
    expect([first, member, other, readOnly].map((who) => may(who, "side-member"))).toEqual(["---", "rwm", "---", "r--"]);
    // Shared: the team reads and writes; only its owner changes it.
    expect([first, member, other, stranger].map((who) => may(who, "side-shared"))).toEqual(["rw-", "rwm", "rw-", "---"]);
    // A chat from before chats had owners, a chat taken off the list, and a thread tethr has no record of.
    expect([first, standIn, secondAdmin, member].map((who) => may(who, "side-legacy"))).toEqual(["rwm", "rwm", "---", "---"]);
    expect([first, member, other].map((who) => may(who, "side-gone"))).toEqual(["---", "rwm", "---"]);
    expect([first, member].map((who) => may(who, "never-seen"))).toEqual(["rwm", "---"]);
  });

  it("opens an agent's chat to its person and the admins, and tethr's own chats to the admins", () => {
    expect([first, secondAdmin, member, other, readOnly, stranger].map((who) => may(who, "agent-thread"))).toEqual(["rwm", "rwm", "rwm", "---", "r--", "---"]);
    expect([first, secondAdmin, member].map((who) => may(who, operations!))).toEqual(["rwm", "rwm", "---"]);
  });
});

describe("the bell's line for a card", () => {
  it("says in plain words what each kind of card asks, never a sensitivity label", () => {
    const line = (kind: Parameters<typeof cardBellTitle>[0]["kind"], sensitivity: Parameters<typeof cardBellTitle>[0]["sensitivity"], meta?: Record<string, unknown>) =>
      cardBellTitle({ kind, sensitivity, agentTag: "@ads", meta });
    expect(line("memory_change", "destructive", { change: { action: "replace" } })).toBe("Replace a memory note");
    expect(line("memory_change", "org", { change: { action: "merge" } })).toBe("Change a memory note");
    expect(line("external_action", "spend")).toBe("Run an action through a connection");
    expect(line("team_agent", "org")).toBe("Add an agent to the team");
    expect(line("team_change", "spend")).toBe("Change an agent");
    expect(line("skill_change", "org")).toBe("Save a skill");
    expect(line("budget_change", "spend")).toBe("Set an approved budget");
    expect(line("drive_change", "destructive", { cleanup: { files: ["a.md"] } })).toBe("Delete files from tethr's folder");
    expect(line("drive_change", "destructive", { driveChange: {} })).toBe("Archive a file");
    // The classic engine's outputs keep their line.
    expect(line("blog_draft", "medical")).toBe("@ads staged medical-sensitive output for review");
  });
});

const support = await getEmbeddedPostgresTestSupport();
const describePg = support.supported ? describe : describe.skip;

describePg("own chats on the server", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let dir!: string;
  let companyId!: string;
  let tethrAgentId!: string;
  let mark!: typeof tethrMembers.$inferSelect;
  let alec!: typeof tethrMembers.$inferSelect;
  let bea!: typeof tethrMembers.$inferSelect;
  let noor!: typeof tethrMembers.$inferSelect;
  let adsThread!: string;
  let adsTag!: string;
  let adsAgentId!: string;
  let booksTag!: string;
  let booksAgentId!: string;
  let booksThread!: string;
  let historyRunId!: string;
  const prompts: string[] = [];

  const execute = async (ctx: AdapterExecutionContext): Promise<AdapterExecutionResult> => {
    prompts.push(String((ctx.context as { tethrPrompt?: unknown }).tethrPrompt ?? ""));
    await ctx.onLog("stdout", JSON.stringify({ type: "result", result: "Done.", is_error: false, session_id: "s1" }) + "\n");
    return { exitCode: 0, signal: null, timedOut: false, sessionId: "s1", summary: "Done." };
  };

  async function settle(runId: string) {
    for (let i = 0; i < 300; i++) {
      const [row] = await db.select().from(tethrRouteRuns).where(eq(tethrRouteRuns.id, runId));
      if (row && ["done", "failed", "stopped"].includes(row.status)) return row;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("turn never finished");
  }

  const session = (userId: string, role: string) => ({
    type: "board",
    source: "session",
    userId,
    userName: `sign-in ${userId}`,
    userEmail: null,
    companyIds: [companyId],
    memberships: [{ companyId, membershipRole: role, status: "active" }],
    isInstanceAdmin: false,
  });
  type AppName = "local" | "mark" | "noor" | "alec" | "bea" | "stranger" | "agent";
  let apps!: Record<AppName, express.Express>;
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
  const api = (who: AppName) => request(apps[who]);
  const url = (p: string) => `/api/tethr/${companyId}${p}`;
  const mainOf = async (who: AppName) => (await api(who).get(url("/chats")).expect(200)).body.mainThreadId as string;
  const say = async (who: AppName, threadId: string, text: string) => {
    const sent = await api(who).post(url(`/chats/${threadId}/messages`)).send({ text }).expect(200);
    await settle(sent.body.routeRunId);
    return sent.body.routeRunId as string;
  };

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tethr-own-chats-"));
    for (const [env, name] of [
      ["TETHR_CHATS_FILE", "chats.json"],
      ["TETHR_INTEGRATIONS_FILE", "integrations.json"],
      ["TETHR_SETUP_FILE", "setup.json"],
      ["TETHR_PAUSED_FILE", "paused.json"],
      ["TETHR_MEMORY_FILE", "memory.json"],
      ["TETHR_QUESTIONS_FILE", "questions.json"],
      ["TETHR_CHECKLISTS_FILE", "checklists.json"],
    ] as const) {
      process.env[env] = path.join(dir, name);
    }
    process.env.TETHR_ASSISTANT_HOME = path.join(dir, "home");
    process.env.TETHR_WORKSPACE_DIR = path.join(dir, "workspace");
    delete process.env.SLACK_BOT_TOKEN;
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-tethr-own-chats-");
    db = createDb(tempDb.connectionString);
    const { seedTethrCore } = await import("../tethr/seed/tethr-core.ts");
    companyId = (await seedTethrCore(db)).companyId;
    const [profile] = await db.select().from(tethrAgentProfiles).where(eq(tethrAgentProfiles.companyId, companyId));
    tethrAgentId = profile!.agentId;

    resetAssistantRunnerForTests();
    setAssistantRunnerForTests(assistantRunner(db, { execute }));
    apps = {
      local: await appFor({ type: "board", source: "local_implicit", userId: "local-board", isInstanceAdmin: true }),
      mark: await appFor(session("u-mark", "owner")),
      noor: await appFor(session("u-noor", "operator")),
      alec: await appFor(session("u-alec", "operator")),
      bea: await appFor(session("u-bea", "operator")),
      stranger: await appFor(session("u-nobody", "operator")),
      agent: await appFor({ type: "agent", agentId: tethrAgentId, companyId }),
    };

    // A single-user install first: nobody is named yet, and the one user chats and opens side chats.
    historyRunId = await say("local", companyId, "Our budget is small; start with search.");
    await chats.addSideChat(companyId, "22222222-2222-4222-8222-222222222222", "An older side chat");

    [mark] = await db.insert(tethrMembers).values({ companyId, name: "Mark Karam", email: "mark@example.test", position: "founder", title: "Founder / CEO", role: "admin", userId: "u-mark" }).returning();
    [alec] = await db.insert(tethrMembers).values({ companyId, name: "Alec Rivera", email: "alec@example.test", position: "coo", title: "COO / Operations", role: "member", userId: "u-alec" }).returning();
    [bea] = await db.insert(tethrMembers).values({ companyId, name: "Bea Lind", email: "bea@example.test", position: "growth", title: "Growth / Marketing", role: "member", userId: "u-bea" }).returning();
    [noor] = await db.insert(tethrMembers).values({ companyId, name: "Noor Haddad", email: "noor@example.test", position: "cto", title: "CTO / Engineering", role: "admin", userId: "u-noor" }).returning();

    // @ads answers to Alec, @books to Mark.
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
    adsThread = ads.threadId;
    adsTag = ads.tag;
    adsAgentId = ads.agentId;
    const books = await make("Books", mark.id);
    booksTag = books.tag;
    booksAgentId = books.agentId;
    booksThread = books.threadId;
  }, 120_000);

  afterAll(async () => {
    await settleBackgroundRuns(db);
    resetAssistantRunnerForTests();
    await tempDb?.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
    for (const k of ["TETHR_PAUSED_FILE", "TETHR_QUESTIONS_FILE", "TETHR_CHECKLISTS_FILE"]) delete process.env[k];
  });

  beforeEach(() => {
    resetAssistantRunnerForTests();
    setAssistantRunnerForTests(assistantRunner(db, { execute }));
    prompts.length = 0;
  });

  it("keeps the first admin on the company's original chat with its history, and gives everyone else their own", async () => {
    const marks = (await api("mark").get(url("/chats")).expect(200)).body;
    expect(marks.mainThreadId).toBe(companyId);
    expect(marks.main.runCount).toBeGreaterThan(0);
    // The single user of a local install is the first admin: the same chats as before.
    const local = (await api("local").get(url("/chats")).expect(200)).body;
    expect(local.mainThreadId).toBe(companyId);
    expect(local.sideChats.map((c: { title: string }) => c.title)).toContain("An older side chat");
    const history = (await api("local").get(url(`/chats/${companyId}/runs`)).expect(200)).body as Array<{ id: string }>;
    expect(history.map((r) => r.id)).toContain(historyRunId);

    const alecs = (await api("alec").get(url("/chats")).expect(200)).body;
    expect(alecs.mainThreadId).toBe(stableThreadId(`member:${alec.id}`, companyId));
    expect(alecs.main).toEqual({ runCount: 0, lastAt: null });
    // Chats from before chats had owners are the first admin's: nobody else lists them.
    expect(alecs.sideChats).toEqual([]);
    expect(await mainOf("bea")).toBe(stableThreadId(`member:${bea.id}`, companyId));
    // A second admin has their own chat too.
    expect(await mainOf("noor")).toBe(stableThreadId(`member:${noor.id}`, companyId));
    // Signed in, on nobody's row: no chat at all.
    expect((await api("stranger").get(url("/chats")).expect(200)).body).toMatchObject({ mainThreadId: null, sideChats: [] });
  });

  it("runs a person's message in their own chat, as them", async () => {
    const mine = await mainOf("alec");
    const runId = await say("alec", mine, "What should I look at first?");
    expect(prompts.at(-1)).toContain("[From Alec Rivera, COO / Operations] What should I look at first?");
    const [row] = await db.select().from(tethrRouteRuns).where(eq(tethrRouteRuns.id, runId));
    expect(row).toMatchObject({ threadId: mine, requestedByMemberId: alec.id });
    // It never appears in the first admin's chat.
    const marks = (await api("mark").get(url(`/chats/${companyId}/runs`)).expect(200)).body as Array<{ id: string }>;
    expect(marks.map((r) => r.id)).not.toContain(runId);
  });

  it("never hands one person's chat to another by its id, admins included", async () => {
    const alecs = await mainOf("alec");
    const alecsRun = await say("alec", alecs, "Draft the supplier note.");
    const marksRun = await say("mark", companyId, "What's the plan for the week?");

    // Reading: Bea, both admins and an agent's key are refused Alec's chat; Alec and Bea are refused Mark's.
    for (const who of ["bea", "mark", "noor", "local"] as const) {
      const refused = await api(who).get(url(`/chats/${alecs}/runs`));
      expect(refused.status, who).toBe(403);
      expect(refused.body.error).toBe("This is someone else's own chat with tethr: only they can open it.");
    }
    await api("agent").get(url(`/chats/${alecs}/runs`)).expect(403);
    await api("agent").get(url("/chats")).expect(403);
    for (const who of ["alec", "bea", "noor", "stranger"] as const) await api(who).get(url(`/chats/${companyId}/runs`)).expect(403);
    expect(((await api("alec").get(url(`/chats/${alecs}/runs`)).expect(200)).body as Array<{ id: string }>).map((r) => r.id)).toContain(alecsRun);

    // Sending, stopping, starting over, removing, its model, a file for it: all refused.
    const runsBefore = (await db.select({ id: tethrRouteRuns.id }).from(tethrRouteRuns)).length;
    for (const who of ["bea", "mark"] as const) {
      await api(who).post(url(`/chats/${alecs}/messages`)).send({ text: "let me in" }).expect(403);
      await api(who).post(url(`/chat-turns/${alecsRun}/stop`)).send({}).expect(403);
      await api(who).post(url(`/chats/${alecs}/reset`)).send({}).expect(403);
      await api(who).delete(url(`/chats/${alecs}`)).expect(403);
      await api(who).get(url(`/chats/${alecs}/model-choice`)).expect(403);
      await api(who).put(url(`/chats/${alecs}/model-choice`)).send({ model: "haiku" }).expect(403);
      await api(who).put(url(`/chats/${alecs}/share`)).send({ shared: true }).expect(403);
      await api(who).post(url(`/chats/attachments?thread=${alecs}`)).attach("file", Buffer.from("hello"), "note.txt").expect(403);
      await api(who).post(url("/route")).send({ request: "let me in", threadId: alecs }).expect(403);
    }
    await api("alec").post(url(`/chats/${companyId}/messages`)).send({ text: "let me in" }).expect(403);
    await api("alec").post(url(`/chat-turns/${marksRun}/stop`)).send({}).expect(403);
    expect((await db.select({ id: tethrRouteRuns.id }).from(tethrRouteRuns)).length).toBe(runsBefore);
    // Starting over would have dropped the session: it is still there.
    expect(chats.getSession(companyId, alecs)).not.toBeNull();

    // A run is only listed, or opened by its id, for someone who may open its chat.
    const listed = async (who: AppName) => ((await api(who).get(url("/route-runs?limit=100")).expect(200)).body as Array<{ id: string }>).map((r) => r.id);
    expect(await listed("alec")).toContain(alecsRun);
    expect(await listed("alec")).not.toContain(marksRun);
    expect(await listed("mark")).toContain(marksRun);
    expect(await listed("mark")).not.toContain(alecsRun);
    expect(await listed("agent")).toEqual([]);
    await api("bea").get(url(`/route-runs/${alecsRun}`)).expect(404);
    await api("mark").get(url(`/route-runs/${alecsRun}`)).expect(404);
    await api("agent").get(url(`/route-runs/${alecsRun}`)).expect(404);
    await api("alec").get(url(`/route-runs/${alecsRun}`)).expect(200);

    // The owner keeps every one of those.
    await api("alec").get(url(`/chats/${alecs}/model-choice`)).expect(200);
    await api("alec").post(url(`/chats/attachments?thread=${alecs}`)).attach("file", Buffer.from("hello"), "note.txt").expect(200);
    await api("alec").post(url(`/chats/${alecs}/reset`)).send({}).expect(200);
    const main = await api("alec").delete(url(`/chats/${alecs}`));
    expect(main.status).toBe(400);
    expect(main.body.error).toBe("The main chat can't be removed");
  });

  it("lets only its sender change or cancel a message that is still waiting", async () => {
    const beas = await mainOf("bea");
    const [queued] = await db
      .insert(tethrRouteRuns)
      .values({ companyId, requestText: "wait for me", invocationSource: "chat", threadId: beas, status: "queued", hops: [], requestedByUserId: "u-bea", requestedByMemberId: bea.id })
      .returning();
    for (const who of ["alec", "mark", "noor"] as const) {
      await api(who).patch(url(`/chat-turns/${queued!.id}`)).send({ text: "mine now" }).expect(403);
      await api(who).delete(url(`/chat-turns/${queued!.id}`)).expect(403);
    }
    // Hers to change (it isn't in a live queue here, so the runner says it already started).
    await api("bea").patch(url(`/chat-turns/${queued!.id}`)).send({ text: "mine" }).expect(409);
    expect((await db.select().from(tethrRouteRuns).where(eq(tethrRouteRuns.id, queued!.id)))[0]!.requestText).toBe("wait for me");

    // In a chat shared with the team, another person's waiting message is still not yours.
    const side = (await api("bea").post(url("/chats")).send({ request: "Plan the offsite" }).expect(200)).body;
    await settle(side.routeRunId);
    await api("bea").put(url(`/chats/${side.threadId}/share`)).send({ shared: true }).expect(200);
    const [theirs] = await db
      .insert(tethrRouteRuns)
      .values({ companyId, requestText: "and the budget", invocationSource: "chat", threadId: side.threadId, status: "queued", hops: [], requestedByUserId: "u-bea", requestedByMemberId: bea.id })
      .returning();
    const refused = await api("alec").patch(url(`/chat-turns/${theirs!.id}`)).send({ text: "mine now" });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe("Only the person who sent this message can change it.");
    await db.delete(tethrRouteRuns).where(eq(tethrRouteRuns.id, queued!.id));
    await db.delete(tethrRouteRuns).where(eq(tethrRouteRuns.id, theirs!.id));
  });

  it("keeps a side chat private until its owner shares it with the team", async () => {
    const opened = (await api("alec").post(url("/chats")).send({ request: "Compare the two suppliers" }).expect(200)).body;
    await settle(opened.routeRunId);
    const side = opened.threadId as string;
    expect(chats.listSideChats(companyId).find((c) => c.threadId === side)).toMatchObject({ ownerMemberId: alec.id });
    const listedBy = async (who: AppName) => ((await api(who).get(url("/chats")).expect(200)).body.sideChats as Array<{ threadId: string; mine: boolean; shared: boolean; owner: { name: string } | null }>).find((c) => c.threadId === side);

    expect(await listedBy("alec")).toMatchObject({ mine: true, shared: false, owner: { name: "Alec Rivera" } });
    expect(await listedBy("bea")).toBeUndefined();
    expect(await listedBy("mark")).toBeUndefined();
    const closed = await api("bea").get(url(`/chats/${side}/runs`));
    expect(closed.status).toBe(403);
    expect(closed.body.error).toBe("This chat belongs to someone else and isn't shared with the team, so you can't open it.");
    await api("mark").get(url(`/chats/${side}/runs`)).expect(403);
    await api("bea").post(url(`/chats/${side}/messages`)).send({ text: "hello" }).expect(403);

    // Only its owner shares it.
    await api("bea").put(url(`/chats/${side}/share`)).send({ shared: true }).expect(403);
    await api("alec").put(url(`/chats/${side}/share`)).send({ shared: "yes" }).expect(400);
    await api("alec").put(url(`/chats/${side}/share`)).send({ shared: true }).expect(200);
    expect(await listedBy("bea")).toMatchObject({ mine: false, shared: true, owner: { name: "Alec Rivera" } });
    await api("bea").get(url(`/chats/${side}/runs`)).expect(200);
    await api("mark").get(url(`/chats/${side}/runs`)).expect(200);
    await say("bea", side, "I know the second one.");
    // Shared is not handed over: starting over, removing and sharing stay the owner's.
    const refused = await api("bea").post(url(`/chats/${side}/reset`)).send({});
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe("Only the person who opened this chat can change it.");
    await api("bea").delete(url(`/chats/${side}`)).expect(403);
    await api("bea").put(url(`/chats/${side}/share`)).send({ shared: false }).expect(403);
    // A main chat or an agent's chat is never shared this way.
    await api("alec").put(url(`/chats/${await mainOf("alec")}/share`)).send({ shared: true }).expect(400);

    await api("alec").put(url(`/chats/${side}/share`)).send({ shared: false }).expect(200);
    await api("bea").get(url(`/chats/${side}/runs`)).expect(403);

    // Taken off the list, it is still its owner's when read by its id.
    expect((await api("alec").delete(url(`/chats/${side}`)).expect(200)).body).toEqual({ removed: true });
    expect(await listedBy("alec")).toBeUndefined();
    await api("alec").get(url(`/chats/${side}/runs`)).expect(200);
    await api("bea").get(url(`/chats/${side}/runs`)).expect(403);
    await api("mark").get(url(`/chats/${side}/runs`)).expect(403);
  });

  it("opens an agent's chat to its person and the admins only", async () => {
    await api("alec").get(url(`/chats/${adsThread}/runs`)).expect(200);
    await api("mark").get(url(`/chats/${adsThread}/runs`)).expect(200);
    await api("noor").get(url(`/chats/${adsThread}/runs`)).expect(200);
    const refused = await api("bea").get(url(`/chats/${adsThread}/runs`));
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe(`Only an admin or ${adsTag}'s person can open ${adsTag}'s chat.`);
    await api("bea").post(url(`/chats/${adsThread}/messages`)).send({ text: "do this instead" }).expect(403);
    await api("bea").post(url(`/chats/${adsThread}/reset`)).send({}).expect(403);
    await say("alec", adsThread, "Pause the old campaign.");
    const kept = await api("alec").delete(url(`/chats/${adsThread}`));
    expect(kept.status).toBe(400);
  });

  it("shows tethr's own chats and the chats from before owners to the right people", async () => {
    const operations = stableThreadId("operations", companyId);
    await chats.addSideChat(companyId, operations, "Operations");
    const titles = async (who: AppName) => ((await api(who).get(url("/chats")).expect(200)).body.sideChats as Array<{ title: string; system: boolean }>).map((c) => c.title);
    // Every admin sees the Operations chat; a member doesn't.
    expect(await titles("mark")).toEqual(expect.arrayContaining(["Operations", "An older side chat"]));
    expect(await titles("noor")).toContain("Operations");
    expect(await titles("noor")).not.toContain("An older side chat");
    expect(await titles("alec")).not.toContain("Operations");
    await api("noor").get(url(`/chats/${operations}/runs`)).expect(200);
    const refused = await api("alec").get(url(`/chats/${operations}/runs`));
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe("Only an admin can open tethr's own chats.");
    // A thread nobody listed is the first admin's, so nobody else starts one by picking an id.
    const unknown = "33333333-3333-4333-8333-333333333333";
    await api("alec").post(url(`/chats/${unknown}/messages`)).send({ text: "hello" }).expect(403);
    await api("noor").post(url(`/chats/${unknown}/messages`)).send({ text: "hello" }).expect(403);
    await say("mark", unknown, "hello");
  });

  it("puts an agent's report and its joined card in the chat of the person it answers to", async () => {
    const team = teamService(db);
    const ads = (await team.get(companyId, adsTag))!;
    const books = (await team.get(companyId, booksTag))!;
    const alecs = await mainOf("alec");

    const forAlec = await deliverAgentReport(db, { companyId, agent: ads, title: "Check the campaigns", identifier: "WD-9", outcome: "done", text: "Report: all three are live.", runId: null });
    const forMark = await deliverAgentReport(db, { companyId, agent: books, title: "Close the month", identifier: "WD-10", outcome: "done", text: "Report: closed.", runId: null });
    const cardOf = async (id: string) => (await db.select().from(tethrRouteRuns).where(eq(tethrRouteRuns.id, id)))[0]!;
    expect(await cardOf(forAlec.cardRunId)).toMatchObject({ threadId: alecs, sourceKey: AGENT_REPORT_SOURCE });
    expect(await cardOf(forMark.cardRunId)).toMatchObject({ threadId: companyId, sourceKey: AGENT_REPORT_SOURCE });
    // tethr hears of it in that person's chat, on their next turn.
    await say("alec", alecs, "Anything new?");
    expect(prompts.at(-1)).toContain(`${adsTag} finished WD-9: Check the campaigns`);
    await say("mark", companyId, "Anything new?");
    expect(prompts.at(-1)).toContain(`${booksTag} finished WD-10: Close the month`);
    expect(prompts.at(-1)).not.toContain("WD-9");

    const joined = await postJoinedCard(db, companyId, ads, {});
    expect(await cardOf(joined!)).toMatchObject({ threadId: alecs, sourceKey: AGENT_JOINED_SOURCE });
    // An agent whose person left the team reports to the first admin.
    await db.update(tethrMembers).set({ status: "invited" }).where(eq(tethrMembers.id, alec.id));
    const orphan = (await team.get(companyId, adsTag))!;
    const fallback = await deliverAgentReport(db, { companyId, agent: { ...orphan, owner: null }, title: "Check again", outcome: "done", text: "Report: fine.", runId: null });
    expect((await cardOf(fallback.cardRunId)).threadId).toBe(companyId);
    await db.update(tethrMembers).set({ status: "active" }).where(eq(tethrMembers.id, alec.id));
  });

  it("starts work a person asks for in that person's own chat", async () => {
    const beas = await mainOf("bea");
    const proposed = (await api("bea").post(url("/team/propose")).send({}).expect(200)).body;
    const row = await settle(proposed.routeRunId);
    expect(row).toMatchObject({ threadId: beas, sourceKey: "chat-system" });
    const [inMarks] = await db.select().from(tethrRouteRuns).where(and(eq(tethrRouteRuns.id, proposed.routeRunId), eq(tethrRouteRuns.threadId, companyId)));
    expect(inMarks).toBeUndefined();
  });

  // ---- yours, not everyone's ---------------------------------------------------------

  type Bell = Array<{ id: string; title: string; readAt: string | null }>;
  const bell = async (who: AppName, unread = false) => (await api(who).get(url(`/notifications${unread ? "?unread=true" : ""}`)).expect(200)).body as Bell;
  const titles = async (who: AppName, unread = false) => (await bell(who, unread)).map((n) => n.title);
  const card = (agentId: string, agentTag: string, threadId: string, over: { kind?: "external_action" | "team_agent"; sensitivity?: "external" | "org" } = {}) =>
    gatingService(db).createOutput({
      companyId,
      agentId,
      agentTag,
      kind: over.kind ?? "external_action",
      title: `Send the note for ${agentTag}`,
      body: "Dear supplier, the private words of the note.",
      sensitivity: over.sensitivity ?? "external",
      meta: { threadId, toolName: "mcp__claude_ai_Gmail__send_message", toolInput: {} },
    });

  it("gives a notification to the people it is for, and each of them their own read state", async () => {
    await db.delete(tethrNotifications).where(eq(tethrNotifications.companyId, companyId));
    const notify = notificationService(db);
    await notify.send({ companyId, kind: "level", title: "For everyone" });
    await notify.send({ companyId, kind: "run", title: "For Alec", to: { memberId: alec.id } });
    await notify.send({ companyId, kind: "system", title: "For the admins", to: { admins: true } });
    await notify.send({ companyId, kind: "approval", title: "For Alec and the admins", to: { memberId: alec.id, admins: true } });

    expect((await titles("alec")).sort()).toEqual(["For Alec", "For Alec and the admins", "For everyone"]);
    expect(await titles("bea")).toEqual(["For everyone"]);
    expect((await titles("mark")).sort()).toEqual(["For Alec and the admins", "For everyone", "For the admins"]);
    expect((await titles("noor")).sort()).toEqual(["For Alec and the admins", "For everyone", "For the admins"]);
    // The single user of a local install is the first admin.
    expect((await titles("local")).sort()).toEqual((await titles("mark")).sort());
    // Not on the team: nothing. An agent's key: refused.
    expect(await titles("stranger")).toEqual([]);
    // An agent's key reads only what is for everyone.
    expect(((await api("agent").get(url("/notifications")).expect(200)).body as Bell).map((n) => n.title)).toEqual(["For everyone"]);

    // Reading is each person's own.
    const everyone = (await bell("alec")).find((n) => n.title === "For everyone")!;
    await api("alec").post(url(`/notifications/${everyone.id}/read`)).send({}).expect(200);
    expect((await bell("alec")).find((n) => n.id === everyone.id)!.readAt).not.toBeNull();
    expect((await bell("bea")).find((n) => n.id === everyone.id)!.readAt).toBeNull();
    expect(await titles("alec", true)).not.toContain("For everyone");
    expect(await titles("bea", true)).toContain("For everyone");
    // One that isn't yours can't be marked read by its id.
    const alecs = (await bell("alec")).find((n) => n.title === "For Alec")!;
    expect((await api("bea").post(url(`/notifications/${alecs.id}/read`)).send({}).expect(200)).body).toBeNull();
    expect((await bell("alec")).find((n) => n.id === alecs.id)!.readAt).toBeNull();

    // "Read all" marks only the caller's.
    await api("mark").post(url("/notifications/read-all")).send({}).expect(200);
    expect(await titles("mark", true)).toEqual([]);
    expect((await titles("noor", true)).sort()).toEqual(["For Alec and the admins", "For everyone", "For the admins"]);
    expect((await titles("alec", true)).sort()).toEqual(["For Alec", "For Alec and the admins"]);
  });

  it("sends a card, a question and a report to the people they are put to", async () => {
    await db.delete(tethrNotifications).where(eq(tethrNotifications.companyId, companyId));
    const team = teamService(db);
    // An agent's card: its person and the admins. A new agent: the admins alone.
    const adsCard = await card(adsAgentId, adsTag, adsThread);
    const newAgent = await card(tethrAgentId, "@tethr", companyId, { kind: "team_agent", sensitivity: "org" });
    const cardBell = "Run an action through a connection";
    expect(await titles("alec")).toContain(cardBell);
    expect(await titles("mark")).toContain(cardBell);
    expect(await titles("bea")).toEqual([]);
    expect(await titles("alec")).not.toContain("Add an agent to the team");
    expect(await titles("noor")).toContain("Add an agent to the team");

    // A question from Alec's agent: Alec and the admins.
    const question = await askQuestion(companyId, { question: "Use the spring list?", detail: null, options: null, threadId: adsThread, runId: null, agentTag: adsTag });
    await tellPersonAboutQuestion(db, companyId, question, true);
    expect(await titles("alec")).toContain(`${adsTag} asks: Use the spring list?`);
    expect(await titles("mark")).toContain(`${adsTag} asks: Use the spring list?`);
    expect(await titles("bea")).toEqual([]);

    // A report: the agent's person alone.
    await deliverAgentReport(db, { companyId, agent: (await team.get(companyId, adsTag))!, title: "Weekly check", outcome: "done", text: "Report: fine.", runId: null });
    expect(await titles("alec")).toContain(`${adsTag} finished Weekly check`);
    expect(await titles("mark")).not.toContain(`${adsTag} finished Weekly check`);
    expect(await titles("bea")).toEqual([]);

    for (const c of [adsCard, newAgent]) await api("mark").post(url(`/outputs/${c.id}/decide`)).send({ decision: "reject" }).expect(200);
    await settle((await api("alec").post(url(`/questions/${question.id}/answer`)).send({ choice: "approve" }).expect(200)).body.routeRunId);
    await db.delete(tethrNotifications).where(eq(tethrNotifications.companyId, companyId));
  });

  it("shows each person what needs them, and an admin everyone's when they ask", async () => {
    const alecsMain = await mainOf("alec");
    const beasMain = await mainOf("bea");
    const adsCard = await card(adsAgentId, adsTag, adsThread);
    const booksCard = await card(booksAgentId, booksTag, booksThread);
    const teamCard = await card(tethrAgentId, "@tethr", alecsMain, { kind: "team_agent", sensitivity: "org" });
    // tethr asked Bea something in a turn it started in her own chat: it is put to her.
    const toBea = await askQuestion(companyId, { question: "Which launch date?", detail: null, options: null, threadId: beasMain, runId: null, agentTag: null });

    type Needs = { approvals: Array<{ id: string; from: string | null }>; questions: Array<{ id: string; from: string }>; count: number; total: number; scope: string };
    const needs = async (who: AppName, scope = "") => (await api(who).get(url(`/needs-you${scope}`)).expect(200)).body as Needs;
    const ids = (n: Needs) => [...n.approvals, ...n.questions].map((i) => i.id).sort();

    // A member sees their own: their agent's card. Asking for everyone's changes nothing for them.
    const alecs = await needs("alec");
    expect(ids(alecs)).toEqual([adsCard.id]);
    expect(alecs).toMatchObject({ count: 1, scope: "mine" });
    expect(ids(await needs("alec", "?scope=everyone"))).toEqual([adsCard.id]);
    expect(ids(await needs("bea"))).toEqual([toBea.id]);

    // An admin sees what is theirs: their agent's card, and what is put to the admins as a group.
    const marks = await needs("mark");
    expect(ids(marks)).toEqual([booksCard.id, teamCard.id].sort());
    expect(marks.count).toBe(2);
    expect(ids(await needs("noor"))).toEqual([teamCard.id]);
    // Everyone's, when an admin asks: every card, named by whose chat it came from, never by a chat's words.
    const all = await needs("mark", "?scope=everyone");
    expect(all).toMatchObject({ scope: "everyone", count: 2, total: 4 });
    expect(ids(all)).toEqual([adsCard.id, booksCard.id, teamCard.id, toBea.id].sort());
    expect(all.approvals.find((a) => a.id === teamCard.id)!.from).toBe("Alec Rivera's chat with tethr");
    expect(all.questions.find((q) => q.id === toBea.id)!.from).toBe("Bea Lind's chat with tethr");
    await api("agent").get(url("/needs-you")).expect(403);

    // The cards themselves: only for the people they concern.
    const seen = async (who: AppName) => ((await api(who).get(url("/outputs?status=gated")).expect(200)).body as Array<{ id: string }>).map((o) => o.id);
    expect(await seen("bea")).toEqual([]);
    expect(await seen("alec")).toEqual(expect.arrayContaining([adsCard.id, teamCard.id]));
    expect(await seen("alec")).not.toContain(booksCard.id);
    expect(await seen("mark")).toEqual(expect.arrayContaining([adsCard.id, booksCard.id, teamCard.id]));
    await api("bea").get(url(`/outputs/${adsCard.id}`)).expect(404);
    await api("alec").get(url(`/outputs/${booksCard.id}`)).expect(404);
    expect(JSON.stringify((await api("bea").get(url("/outputs")).expect(200)).body)).not.toContain("private words");
    // An admin decides a card from a chat they can't open: the card, never the conversation.
    expect((await api("noor").get(url(`/outputs/${teamCard.id}`)).expect(200)).body.output.id).toBe(teamCard.id);
    await api("noor").get(url(`/chats/${alecsMain}/runs`)).expect(403);
    await api("noor").post(url(`/outputs/${teamCard.id}/decide`)).send({ decision: "reject" }).expect(200);
    // Bea answers what was put to her; Alec can't.
    await api("alec").post(url(`/questions/${toBea.id}/answer`)).send({ choice: "approve" }).expect(403);
    const answered = await api("bea").post(url(`/questions/${toBea.id}/answer`)).send({ choice: "approve" }).expect(200);
    await settle(answered.body.routeRunId);
    for (const c of [adsCard, booksCard]) await api("mark").post(url(`/outputs/${c.id}/decide`)).send({ decision: "reject" }).expect(200);
    expect((await db.select().from(tethrOutputs).where(eq(tethrOutputs.id, adsCard.id)))[0]!.status).toBe("rejected");
  });

  // ---- people notes that are personal -------------------------------------------------

  it("gives a note about one person to tethr only in that person's own turns, and lists it only to them and to admins", async () => {
    const { notesService } = await import("../tethr/memory/notes.ts");
    const { runTethrTool } = await import("../tethr/assistant/tethr-tools.ts");
    const { workspaceDir } = await import("../tethr/assistant/workspace.ts");
    const notes = notesService(db);
    const shared = (await notes.add(companyId, { target: "people", text: "Everyone on the team prefers tables for comparisons of suppliers.", by: "Mark Karam" })).note;
    const alecs = (await notes.add(companyId, { target: "people", text: "Alec likes answers in three short bullets about suppliers.", by: "Alec Rivera", memberId: alec.id })).note;
    const beas = (await notes.add(companyId, { target: "people", text: "Bea wants supplier answers with the numbers first.", by: "Bea Lind", memberId: bea.id })).note;
    // One person's note never sits in the file every chat loads, pinned or not.
    expect([alecs.inCore, beas.inCore]).toEqual([false, false]);
    await expect(notes.pin(companyId, alecs.id, true)).rejects.toThrow(/can't be kept in every turn/);

    // Their own turn carries their notes; nobody else's turn does, and an agent's chat never.
    await say("alec", await mainOf("alec"), "Which supplier should we pick?");
    expect(prompts.at(-1)).toContain("About the person writing");
    expect(prompts.at(-1)).toContain("Alec likes answers in three short bullets");
    expect(prompts.at(-1)).not.toContain("Bea wants supplier answers");
    await say("bea", await mainOf("bea"), "Which supplier should we pick?");
    expect(prompts.at(-1)).toContain("Bea wants supplier answers");
    expect(prompts.at(-1)).not.toContain("Alec likes answers");
    await say("mark", companyId, "Which supplier should we pick?");
    expect(prompts.at(-1)).not.toContain("Alec likes answers");
    expect(prompts.at(-1)).not.toContain("Bea wants supplier answers");
    await say("alec", adsThread, "Which supplier should we pick?");
    expect(prompts.at(-1)).not.toContain("Alec likes answers");

    // The Memory page: the shared notes for everyone, a person's own for them and for admins.
    type Listed = { notes: Array<{ id: string; about: { name: string | null; you: boolean } | null }> };
    const listed = async (who: AppName, query = "where=kept") => ((await api(who).get(url(`/memory/notes?${query}`)).expect(200)).body as Listed).notes;
    const idsOf = async (who: AppName, query?: string) => (await listed(who, query)).map((n) => n.id);
    expect(await idsOf("alec")).toEqual(expect.arrayContaining([alecs.id]));
    expect(await idsOf("alec")).not.toContain(beas.id);
    expect(await idsOf("bea")).not.toContain(alecs.id);
    expect(await idsOf("mark")).toEqual(expect.arrayContaining([alecs.id, beas.id]));
    expect((await listed("alec")).find((n) => n.id === alecs.id)!.about).toMatchObject({ name: "Alec Rivera", you: true });
    expect((await listed("mark")).find((n) => n.id === beas.id)!.about).toMatchObject({ name: "Bea Lind", you: false });
    // Searching doesn't find another person's note either, and an agent's key sees none of them.
    expect(await idsOf("bea", "where=all&q=bullets")).not.toContain(alecs.id);
    expect(await idsOf("alec", "where=all&q=bullets")).toContain(alecs.id);
    expect(await idsOf("agent")).not.toContain(alecs.id);

    // Only its person or an admin changes it.
    const refused = await api("bea").patch(url(`/memory/notes/${alecs.id}`)).send({ text: "Alec likes long answers." });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe("That note is about someone else: only they or an admin can change it.");
    await api("bea").post(url(`/memory/notes/${alecs.id}/retire`)).send({}).expect(403);
    await api("bea").delete(url(`/memory/notes/${alecs.id}`)).expect(403);
    await api("alec").patch(url(`/memory/notes/${alecs.id}`)).send({ text: "Alec likes answers in two short bullets about suppliers." }).expect(200);
    // A member saves a note about themselves, never about someone else.
    await api("bea").post(url("/memory/notes")).send({ text: "Alec is slow to answer.", memberId: alec.id }).expect(409);
    const own = (await api("bea").post(url("/memory/notes")).send({ text: "Bea reads mail in the morning only.", memberId: bea.id }).expect(200)).body.note;
    expect(own).toMatchObject({ memberId: bea.id, target: "people", inCore: false });

    // tethr saves a note as the speaker's own, in their own turn; recall finds it for them alone.
    const beasMain = await mainOf("bea");
    const runId = await say("bea", beasMain, "Remember I like supplier quotes in euros.");
    const tool = (name: string, args: Record<string, unknown>, threadId: string, run: string) => runTethrTool(name, args, { workspaceDir: workspaceDir().dir, db, companyId, threadId, runId: run });
    const saved = await tool("memory", { target: "people", personal: true, operations: [{ action: "add", content: "Bea likes supplier quotes in euros." }] }, beasMain, runId);
    expect(saved.isError).toBeFalsy();
    expect((await notes.personalFor(companyId, bea.id)).map((n) => n.text)).toContain("Bea likes supplier quotes in euros.");
    const marksRun = await say("mark", companyId, "What do we know about quotes?");
    expect((await tool("recall", { query: "supplier quotes euros" }, companyId, marksRun)).text).not.toContain("euros.");
    expect((await tool("recall", { query: "supplier quotes euros" }, beasMain, runId)).text).toContain("Bea likes supplier quotes in euros.");
    // In an agent's chat there is nobody a personal note could be about.
    const agentRun = await say("alec", adsThread, "Remember this about me.");
    expect((await tool("memory", { target: "people", personal: true, operations: [{ action: "add", content: "Alec works late." }] }, adsThread, agentRun)).isError).toBe(true);

    // "Is about": an admin makes a shared note one person's (it leaves every turn's file), or shares it again.
    await api("alec").patch(url(`/memory/notes/${shared.id}`)).send({ aboutMemberId: alec.id }).expect(409);
    const moved = (await api("mark").patch(url(`/memory/notes/${shared.id}`)).send({ aboutMemberId: alec.id }).expect(200)).body.note;
    expect(moved).toMatchObject({ memberId: alec.id, inCore: false });
    expect(await idsOf("bea", "where=all")).not.toContain(shared.id);
    const back = (await api("mark").patch(url(`/memory/notes/${shared.id}`)).send({ aboutMemberId: null }).expect(200)).body.note;
    expect(back.memberId).toBeNull();
    expect(await idsOf("bea", "where=all")).toContain(shared.id);
    // Its own person may retire it.
    await api("alec").post(url(`/memory/notes/${alecs.id}/retire`)).send({}).expect(200);
  });

  // ---- the live team map ---------------------------------------------------------------

  it("shows each person the agents and chats they may open on the team's activity, and an admin the whole team", async () => {
    const alecsMain = await mainOf("alec");
    const mine = await say("alec", alecsMain, "Anything for me?");
    const marks = await say("mark", companyId, "Anything for me?");
    const inAds = await say("alec", adsThread, "Check the campaign.");
    const inBooks = await say("mark", booksThread, "Close the month.");
    type Activity = { nodes: { agents: Array<{ tag: string }>; people: unknown[]; tethr: { running: boolean; context: unknown } }; events: Array<{ runId?: string; threadId?: string; from: string; to: string }>; thread?: { id: string } };
    const activity = async (who: AppName, query = "") => (await api(who).get(url(`/activity${query}`)).expect(200)).body as Activity;
    const runsOf = (a: Activity) => new Set(a.events.map((e) => e.runId).filter(Boolean));

    const alecs = await activity("alec");
    expect(alecs.nodes.agents.map((a) => a.tag)).toEqual([adsTag]);
    expect(alecs.nodes.people.length).toBeGreaterThan(1);
    expect(runsOf(alecs)).toContain(mine);
    expect(runsOf(alecs)).toContain(inAds);
    expect(runsOf(alecs)).not.toContain(marks);
    expect(runsOf(alecs)).not.toContain(inBooks);
    expect(alecs.events.some((e) => e.from === `agent:${booksTag}` || e.to === `agent:${booksTag}`)).toBe(false);
    // Nothing from a chat that is closed to him: another person's own chat, another person's agent.
    const closed = [companyId, await mainOf("bea"), booksThread];
    expect(alecs.events.filter((e) => e.threadId && closed.includes(e.threadId))).toEqual([]);
    // A chat's own figures only for a chat they may open.
    expect((await activity("alec", `?thread=${alecsMain}`)).thread?.id).toBe(alecsMain);
    expect((await activity("alec", `?thread=${companyId}`)).thread).toBeUndefined();
    // Bea has no agents: none on her map, and nothing from anyone else's chats.
    const beas = await activity("bea");
    expect(beas.nodes.agents).toEqual([]);
    expect([mine, marks, inAds, inBooks].filter((id) => runsOf(beas).has(id))).toEqual([]);
    // An admin sees the whole team.
    const all = await activity("mark");
    expect(all.nodes.agents.map((a) => a.tag).sort()).toEqual([adsTag, booksTag].sort());
    expect([mine, marks, inAds, inBooks].filter((id) => !runsOf(all).has(id))).toEqual([]);
  });

  // ---- Slack ---------------------------------------------------------------------------

  it("lands a Slack DM in the sender's own chat, and a channel thread in a side chat of theirs", async () => {
    const { routeInboundKickoff } = await import("../tethr/slack.ts");
    const { setSlackChatPosterForTests } = await import("../tethr/slack-chat.ts");
    const posts: Array<{ channel?: string; threadTs?: string; text: string }> = [];
    setSlackChatPosterForTests(async (p) => {
      posts.push(p);
      return { ok: true };
    });
    await db.update(tethrMembers).set({ slackUserId: "UALEC0001" }).where(eq(tethrMembers.id, alec.id));
    await db.update(tethrMembers).set({ slackUserId: "UBEA00001" }).where(eq(tethrMembers.id, bea.id));
    await db.update(tethrMembers).set({ slackUserId: "UMARK0001" }).where(eq(tethrMembers.id, mark.id));
    try {
      // A DM is the sender's own main chat, the same one as in the app.
      const dm = await routeInboundKickoff(db, { requestText: "What is on today?", channel: "D-ALEC", threadTs: "1.1", isDM: true, userId: "UALEC0001" });
      expect(dm?.threadId).toBe(await mainOf("alec"));
      expect(await settle(dm!.routeRunId)).toMatchObject({ requestedByMemberId: alec.id });
      const marksDm = await routeInboundKickoff(db, { requestText: "And for me?", channel: "D-MARK", threadTs: "1.2", isDM: true, userId: "UMARK0001" });
      expect(marksDm?.threadId).toBe(companyId);
      await settle(marksDm!.routeRunId);

      // A channel thread: a side chat owned by whoever mentioned tethr, and theirs alone.
      const first = await routeInboundKickoff(db, { requestText: "Draft the partner FAQ", channel: "C-TEAM", threadTs: "9.1", userId: "UALEC0001" });
      await settle(first!.routeRunId);
      expect(chats.listSideChats(companyId).find((c) => c.threadId === first!.threadId)).toMatchObject({ title: "Slack: Draft the partner FAQ", ownerMemberId: alec.id });
      const again = await routeInboundKickoff(db, { requestText: "Add a pricing question", channel: "C-TEAM", threadTs: "9.1", userId: "UALEC0001" });
      expect(again!.threadId).toBe(first!.threadId);
      await settle(again!.routeRunId);
      // Someone else in the same Slack thread gets a side chat of their own: nobody writes in another person's chat.
      const other = await routeInboundKickoff(db, { requestText: "And a returns question", channel: "C-TEAM", threadTs: "9.1", userId: "UBEA00001" });
      await settle(other!.routeRunId);
      expect(other!.threadId).not.toBe(first!.threadId);
      expect(chats.listSideChats(companyId).find((c) => c.threadId === other!.threadId)).toMatchObject({ ownerMemberId: bea.id });
      await api("bea").get(url(`/chats/${first!.threadId}/runs`)).expect(403);
      await api("alec").get(url(`/chats/${first!.threadId}/runs`)).expect(200);

      // Approving from Slack decides a card of the sender's own chat that they may decide, and no other.
      const alecsMain = await mainOf("alec");
      const [turn] = await db.insert(tethrRouteRuns).values({ companyId, requestText: "send it", invocationSource: "chat", threadId: alecsMain, status: "done", hops: [], requestedByMemberId: alec.id }).returning();
      const mineToDecide = await gatingService(db).createOutput({
        companyId,
        agentId: tethrAgentId,
        agentTag: "@tethr",
        kind: "external_action",
        title: "Send the supplier note",
        body: "What it would send.",
        sensitivity: "external",
        routeRunId: turn!.id,
        meta: { threadId: alecsMain, toolName: "mcp__claude_ai_Gmail__send_message", toolInput: {}, connectionOwnerMemberId: alec.id },
      });
      // A bare word decides nothing (audit A5): it asks which card, by its code.
      expect(await routeInboundKickoff(db, { requestText: "reject", channel: "D-ALEC", threadTs: "1.3", isDM: true, userId: "UALEC0001" })).toBeNull();
      expect((await db.select().from(tethrOutputs).where(eq(tethrOutputs.id, mineToDecide.id)))[0]!.status).toBe("gated");
      expect(await routeInboundKickoff(db, { requestText: `reject ${slackCardCode(mineToDecide.id)}`, channel: "D-ALEC", threadTs: "1.3", isDM: true, userId: "UALEC0001" })).toBeNull();
      expect((await db.select().from(tethrOutputs).where(eq(tethrOutputs.id, mineToDecide.id)))[0]).toMatchObject({ status: "rejected", meta: { decidedBy: { memberId: alec.id } } });
      // Bea's DM is her own chat: "reject" there finds no card of Alec's, so it is only a message.
      const stillOpen = await card(adsAgentId, adsTag, adsThread);
      const beasWord = await routeInboundKickoff(db, { requestText: "reject", channel: "D-BEA", threadTs: "1.4", isDM: true, userId: "UBEA00001" });
      expect(beasWord?.threadId).toBe(await mainOf("bea"));
      await settle(beasWord!.routeRunId);
      expect((await db.select().from(tethrOutputs).where(eq(tethrOutputs.id, stillOpen.id)))[0]!.status).toBe("gated");
      await api("mark").post(url(`/outputs/${stillOpen.id}/decide`)).send({ decision: "reject" }).expect(200);
    } finally {
      setSlackChatPosterForTests(null);
    }
  });
});
