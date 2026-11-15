import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@paperclipai/db";
import { seedTethrCore } from "../tethr/seed/tethr-core.ts";
import { findPerson, ownerFor, type PersonRow } from "../tethr/people.ts";
import { agentIdentityText, validateTeamSpec } from "../tethr/team-spec.ts";
import { teamConnectorLabels, teamService } from "../tethr/team.ts";
import { resolveOverseer } from "../tethr/slack.ts";
import { runTethrTool } from "../tethr/assistant/tethr-tools.ts";
import { tethrRoutes } from "../routes/tethr.ts";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { settleBackgroundRuns } from "./helpers/settle-background.js";

// Mark, 2026-11-11: "add ability to change leadership and such, also agents should know
// who to report to". The Team page's level 1 (the people tethr answers to) can be edited,
// and every agent answers to one of them: its cards, questions and Slack notes go there,
// and its standing instructions say so.

const person = (over: Partial<PersonRow>): PersonRow => ({ id: crypto.randomUUID(), name: "X", title: "", position: "other", role: "member", status: "active", slackUserId: null, ...over });

describe("whom an agent answers to: the rules", () => {
  const mark = person({ name: "Mark Karam", title: "COO / Operations", position: "coo", role: "admin" });
  const alec = person({ name: "Alec Rivera", title: "Founder / CEO", position: "founder" });
  const frank = person({ name: "Frank Osei", title: "CTO / Engineering", position: "cto", slackUserId: "U0FRANK01" });
  const people = [mark, alec, frank];

  it("is the person picked for it; else whoever's position fits its work; else the admin", () => {
    expect(ownerFor({ ownerMemberId: alec.id, ownerRole: "tech" }, people)).toMatchObject({ name: "Alec Rivera", chosen: true });
    expect(ownerFor({ ownerRole: "tech" }, people)).toMatchObject({ name: "Frank Osei", chosen: false, slackUserId: "U0FRANK01" });
    expect(ownerFor({ ownerRole: "growth" }, people)).toMatchObject({ name: "Mark Karam" });
    expect(ownerFor({ ownerRole: "exec" }, people)).toMatchObject({ name: "Alec Rivera" });
    // Someone who left (or was never there) hands it back to the rule.
    expect(ownerFor({ ownerMemberId: crypto.randomUUID(), ownerRole: "tech" }, people)).toMatchObject({ name: "Frank Osei", chosen: false });
    expect(ownerFor({ ownerRole: "tech" }, [mark])).toMatchObject({ name: "Mark Karam" });
    expect(ownerFor({ ownerRole: "tech" }, [])).toBeNull();
  });

  it("finds a person by full name, id or a first name only one person has", () => {
    expect(findPerson("alec rivera", people)).toBe(alec);
    expect(findPerson("Frank", people)).toBe(frank);
    expect(findPerson(alec.id, people)).toBe(alec);
    expect(findPerson("Nobody", people)).toBeNull();
    expect(findPerson("Mark", [...people, person({ name: "Mark Lee" })])).toEqual({ ambiguous: ["Mark Karam", "Mark Lee"] });
  });

  it("tells an agent whom it answers to (never the sealed learner)", () => {
    const base = { tag: "@seo", name: "SEO", title: "Search", mission: "Grow search.", instructions: "Do SEO.", connectors: [] };
    expect(agentIdentityText({ ...base, owner: { name: "Mark Karam", title: "COO / Operations" } })).toContain(
      "The person you answer to is Mark Karam (COO / Operations), on the company's leadership: your approval cards and questions go to them",
    );
    expect(agentIdentityText({ ...base, sandbox: true, owner: { name: "Mark Karam", title: "COO" } })).not.toContain("you answer to");
  });
});

const support = await getEmbeddedPostgresTestSupport();
const describePg = support.supported ? describe : describe.skip;

describePg("the leadership and the agents that answer to it", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let companyId!: string;
  let dir!: string;
  let app!: express.Express;
  const PERSON = { type: "board", source: "local_implicit", userId: "mark", isInstanceAdmin: true };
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

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tethr-people-"));
    for (const [key, name] of [
      ["TETHR_CHATS_FILE", "chats.json"],
      ["TETHR_INTEGRATIONS_FILE", "integrations.json"],
      ["TETHR_SETUP_FILE", "setup.json"],
      ["TETHR_OVERSEERS_FILE", "overseers.json"],
      ["TETHR_GOALS_FILE", "goals.json"],
    ]) {
      process.env[key!] = path.join(dir, name!);
    }
    process.env.TETHR_ASSISTANT_HOME = path.join(dir, "home");
    process.env.TETHR_WORKSPACE_DIR = path.join(dir, "workspace");
    process.env.TETHR_MEMORY_DIR = path.join(dir, "memory");
    delete process.env.SLACK_BOT_TOKEN;
    // The old role roster can be filled from the environment; these tests start without one.
    for (const key of Object.keys(process.env)) if (/^TETHR_(OVERSEER_|DEFAULT_OVERSEER_)/.test(key)) delete process.env[key];
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-tethr-people-");
    db = createDb(tempDb.connectionString);
    companyId = (await seedTethrCore(db)).companyId;
    app = appFor(PERSON);
  }, 60_000);

  afterAll(async () => {
    await settleBackgroundRuns(db);
    await tempDb?.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("adds, changes and removes people, and always keeps an admin", async () => {
    await request(app)
      .put(`/api/tethr/${companyId}/setup/company`)
      .send({ companyName: "Northwind", adminName: "Mark Karam", position: "coo", slackUserId: "U0MARK0001" })
      .expect(200);
    const base = `/api/tethr/${companyId}/people`;
    const alec = (await request(app).post(base).send({ name: "Alec Rivera", position: "founder" }).expect(200)).body.person;
    expect(alec).toMatchObject({ name: "Alec Rivera", title: "Founder / CEO", role: "member", status: "active" });
    await request(app).post(base).send({ name: "", position: "cto" }).expect(400);
    await request(app).post(base).send({ name: "Frank", position: "cto", slackUserId: "nope" }).expect(400);
    const frank = (await request(app).post(base).send({ name: "Frank Osei", position: "cto", slackUserId: "u0frank01" }).expect(200)).body.person;
    expect(frank.slackUserId).toBe("U0FRANK01");
    // Change only what's given.
    expect((await request(app).patch(`${base}/${alec.id}`).send({ position: "other", positionTitle: "Board advisor" }).expect(200)).body.person).toMatchObject({ name: "Alec Rivera", title: "Board advisor" });
    const listed = (await request(app).get(base).expect(200)).body;
    expect(listed.people.map((p: { name: string }) => p.name)).toEqual(["Mark Karam", "Alec Rivera", "Frank Osei"]);
    expect(listed.positions.length).toBeGreaterThan(3);

    // The only admin can't step down or leave; with a second admin they can.
    const mark = listed.people[0];
    expect((await request(app).patch(`${base}/${mark.id}`).send({ role: "member" }).expect(400)).body.error).toMatch(/stay an admin/);
    expect((await request(app).delete(`${base}/${mark.id}`).expect(400)).body.error).toMatch(/needs an admin/);
    await request(app).patch(`${base}/${alec.id}`).send({ role: "admin" }).expect(200);
    await request(app).patch(`${base}/${alec.id}`).send({ role: "member" }).expect(200);
    await request(app).delete(`${base}/${crypto.randomUUID()}`).expect(400);
    // Agents can't edit the leadership.
    await request(appFor({ type: "agent", agentId: crypto.randomUUID(), companyId })).post(base).send({ name: "Bot", position: "cto" }).expect(403);
  });

  it("each agent answers to a person: picked by tethr or a person, a sub-agent through its lead, told in its instructions", async () => {
    const team = teamService(db);
    const people = (await request(app).get(`/api/tethr/${companyId}/people`).expect(200)).body.people as Array<{ id: string; name: string }>;
    const alec = people.find((p) => p.name === "Alec Rivera")!;
    const frank = people.find((p) => p.name === "Frank Osei")!;
    // The admin (Mark) is the one asking: who an agent answers to is an admin's call (security audit A2).
    const { tethrRouteRuns } = await import("@paperclipai/db");
    const [turn] = await db
      .insert(tethrRouteRuns)
      .values({ companyId, requestText: "x", invocationSource: "chat", threadId: companyId, status: "running", hops: [], requestedByMemberId: people.find((p) => p.name === "Mark Karam")!.id })
      .returning();
    const ctx = { workspaceDir: path.join(dir, "workspace"), db, companyId, threadId: companyId, runId: turn!.id };

    // Nobody picked: whoever's position fits its work (a tracking job is tech: Frank, the CTO).
    const lead = await team.create(
      companyId,
      validateTeamSpec(
        { name: "Paid Ads", title: "Paid search lead", mission: "Run paid search ads.", instructions: "Plan and run paid search campaigns.", lead: true },
        { takenTags: await team.takenTags(companyId), connectors: teamConnectorLabels(companyId) },
      ),
      { userId: "mark", via: "approval" },
    );
    expect(lead.owner).toMatchObject({ name: "Mark Karam", chosen: false });
    const tracking = await team.create(
      companyId,
      validateTeamSpec(
        { name: "Tracking", title: "Conversion tracking engineer", mission: "Fix site tracking and tags.", instructions: "Check every conversion tag fires once.", owner: "tech" },
        { takenTags: await team.takenTags(companyId), connectors: [] },
      ),
      { userId: "mark", via: "approval" },
    );
    expect(tracking.owner).toMatchObject({ name: "Frank Osei" });

    // tethr names a person an admin asked for: it answers to them at once, and its instructions say so.
    const named = await runTethrTool("update_agent", { agent: lead.tag, owner: "Alec" }, ctx);
    expect(named.text).toContain("answers to Alec Rivera");
    const now = (await team.get(companyId, lead.tag))!;
    expect(now.owner).toMatchObject({ memberId: alec.id, chosen: true });
    expect(agentIdentityText(now)).toContain("The person you answer to is Alec Rivera");
    expect((await runTethrTool("update_agent", { agent: lead.tag, owner: "Zed" }, ctx)).text).toMatch(/nobody called Zed/);
    // A new agent named for a person; its card says who it answers to.
    const proposed = await runTethrTool(
      "create_agent",
      { name: "Writer", title: "Blog writer", mission: "Write blog posts.", instructions: "Draft one article a week for review.", owner: "Frank Osei" },
      ctx,
    );
    expect(proposed.isError).toBeFalsy();
    const { tethrOutputs } = await import("@paperclipai/db");
    const { eq } = await import("drizzle-orm");
    const [card] = await db.select().from(tethrOutputs).where(eq(tethrOutputs.companyId, companyId));
    expect(card!.body).toContain("Answers to: Frank Osei (CTO / Engineering)");
    expect((card!.meta as { spec: { ownerMemberId: string } }).spec.ownerMemberId).toBe(frank.id);

    // A sub-agent answers to its lead's person.
    const sub = await team.create(
      companyId,
      validateTeamSpec(
        { name: "Keywords", title: "Keyword research", mission: "Find keywords.", instructions: "Mine search terms every week." },
        { takenTags: await team.takenTags(companyId), connectors: [], lead: { tag: lead.tag, connectors: lead.connectors } },
      ),
      { userId: "mark", via: "approval" },
      { lead: now },
    );
    expect((await team.get(companyId, sub.tag))!.owner).toMatchObject({ name: "Alec Rivera" });
    expect((await runTethrTool("update_agent", { agent: sub.tag, owner: "Frank" }, ctx)).text).toMatch(/answers to @paid-ads's person/);
    expect((await runTethrTool("team_list", {}, ctx)).text).toContain("answers to Alec Rivera");

    // In its pane: who it answers to and who could be picked; a person changes it; a sub-agent's is its lead's.
    const pane = (await request(app).get(`/api/tethr/${companyId}/team/${tracking.tag}/settings`).expect(200)).body;
    expect(pane.owner).toMatchObject({ name: "Frank Osei", chosen: false });
    expect(pane.people.map((p: { name: string }) => p.name)).toEqual(["Mark Karam", "Alec Rivera", "Frank Osei"]);
    expect((await request(app).put(`/api/tethr/${companyId}/team/${tracking.tag}/settings`).send({ ownerMemberId: alec.id }).expect(200)).body.owner).toMatchObject({ name: "Alec Rivera" });
    expect((await request(app).put(`/api/tethr/${companyId}/team/${sub.tag}/settings`).send({ ownerMemberId: frank.id }).expect(409)).body.ownerFrom).toBe(lead.tag);
    await request(app).put(`/api/tethr/${companyId}/team/${tracking.tag}/settings`).send({ ownerMemberId: crypto.randomUUID() }).expect(400);
    expect((await request(app).put(`/api/tethr/${companyId}/team/${tracking.tag}/settings`).send({ ownerMemberId: null }).expect(200)).body.owner).toMatchObject({ name: "Frank Osei", chosen: false });

    // Its Slack notes go to that person when tethr can reach them.
    expect(await resolveOverseer(db, companyId, tracking.tag)).toEqual({ slackId: "U0FRANK01", name: "Frank Osei" });
    // Alec has no Slack ID: the note falls back the old way (the admin here), by that person's name.
    expect(await resolveOverseer(db, companyId, lead.tag)).toEqual({ slackId: "U0MARK0001", name: "Mark Karam" });

    // When their person leaves, they answer to whoever fits their job.
    await request(app).delete(`/api/tethr/${companyId}/people/${alec.id}`).expect(200);
    expect((await team.get(companyId, lead.tag))!.owner).toMatchObject({ name: "Mark Karam", chosen: false });
    expect((await team.get(companyId, sub.tag))!.owner).toMatchObject({ name: "Mark Karam" });
    // The roster the Team page reads carries it.
    const roster = (await request(app).get(`/api/tethr/${companyId}/team`).expect(200)).body.agents as Array<{ tag: string; owner: { name: string } }>;
    expect(roster.find((a) => a.tag === tracking.tag)!.owner).toMatchObject({ name: "Frank Osei" });
  });
});
