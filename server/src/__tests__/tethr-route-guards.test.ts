import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createDb, tethrAgentProfiles, tethrNotifications } from "@paperclipai/db";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";

// Phase 30: routes that only checked company access, which an agent's API key
// passes, are for people now: an agent's own auto-approve switch, the overseer
// roster (it feeds who may approve from Slack), the pause switch, the engine
// mode, memory seeding, import, divisions, agent creation, reverting an org
// change, revising an output, Drive folders, notifications, removing a chat.
// Security audit 2026-11-13 (A7): the internal Drive's writes, the shared Drive's
// folder/move/archive, run-now, digest, propose, mirror backfill and POST /route
// let an agent's key through; now they ask a person for the right too.

const support = await getEmbeddedPostgresTestSupport();
const describePg = support.supported ? describe : describe.skip;

const NO_SUCH = "00000000-0000-4000-8000-00000000abcd";

describePg("people-only routes refuse an agent's key", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let companyId!: string;
  let agentId!: string;
  let dir!: string;
  let agentApp!: express.Express;
  let personApp!: express.Express;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tethr-route-guards-"));
    for (const [env, name] of [
      ["TETHR_CHATS_FILE", "chats.json"],
      ["TETHR_INTEGRATIONS_FILE", "integrations.json"],
      ["TETHR_SETUP_FILE", "setup.json"],
      ["TETHR_PAUSED_FILE", "paused.json"],
      ["TETHR_OVERSEERS_FILE", "overseers.json"],
      ["TETHR_MOUNTS_FILE", "mounts.json"],
      ["TETHR_MEMORY_FILE", "memory.json"],
    ] as const) {
      process.env[env] = path.join(dir, name);
    }
    process.env.TETHR_ASSISTANT_HOME = path.join(dir, "home");
    process.env.TETHR_WORKSPACE_DIR = path.join(dir, "workspace");
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-tethr-route-guards-");
    db = createDb(tempDb.connectionString);
    const { seedTethrCore } = await import("../tethr/seed/tethr-core.ts");
    companyId = (await seedTethrCore(db)).companyId;
    const [profile] = await db.select().from(tethrAgentProfiles).where(eq(tethrAgentProfiles.companyId, companyId));
    agentId = profile!.agentId;
    const { tethrRoutes } = await import("../routes/tethr.ts");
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
    agentApp = appFor({ type: "agent", agentId, companyId });
    personApp = appFor({ type: "board", source: "local_implicit", userId: "founder", isInstanceAdmin: true });
  }, 90_000);

  afterAll(async () => {
    await tempDb?.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
    for (const k of ["TETHR_PAUSED_FILE", "TETHR_OVERSEERS_FILE", "TETHR_MOUNTS_FILE"]) delete process.env[k];
  });

  type Method = "post" | "put" | "patch" | "delete";
  /** Each guarded route, with a body a person could send. */
  const routes = (): Array<{ name: string; method: Method; path: string; body?: Record<string, unknown> }> => [
    { name: "an agent's approvals and overseer", method: "patch", path: `/agents/${agentId}/profile`, body: { autoApprove: false } },
    { name: "the overseer roster", method: "put", path: "/overseers", body: { roster: {} } },
    { name: "the pause switch", method: "post", path: "/throttle", body: { paused: false } },
    { name: "the engine mode", method: "post", path: "/llm-mode", body: { mode: "mock" } },
    { name: "memory seeding", method: "post", path: "/seed-memory", body: {} },
    { name: "import", method: "post", path: "/import", body: {} },
    { name: "a new division", method: "post", path: "/divisions", body: {} },
    { name: "a new agent", method: "post", path: "/agents", body: {} },
    { name: "reverting an org change", method: "post", path: `/org-changes/${NO_SUCH}/revert`, body: {} },
    { name: "revising an output", method: "post", path: `/outputs/${NO_SUCH}/revise`, body: {} },
    { name: "adding a Drive folder", method: "post", path: "/fsdrive/mounts", body: { path: "" } },
    { name: "removing a Drive folder", method: "delete", path: "/fsdrive/mounts/none" },
    { name: "marking a notification read", method: "post", path: `/notifications/${NO_SUCH}/read`, body: {} },
    { name: "marking every notification read", method: "post", path: "/notifications/read-all", body: {} },
    { name: "removing a chat", method: "delete", path: `/chats/${NO_SUCH}` },
    // Security audit 2026-11-13 (A7): these let an agent's key through before. No tethr agent calls them.
    { name: "writing a Drive file", method: "post", path: "/drive/file", body: {} },
    { name: "tagging a Drive file", method: "post", path: `/drive/node/${NO_SUCH}/tags`, body: { tags: [] } },
    { name: "a Drive folder", method: "post", path: "/drive/folder", body: {} },
    { name: "moving a Drive file", method: "post", path: `/drive/node/${NO_SUCH}/move`, body: {} },
    { name: "archiving a Drive file", method: "post", path: `/drive/node/${NO_SUCH}/archive`, body: {} },
    { name: "an agent's run by hand", method: "post", path: `/agents/${NO_SUCH}/run-now`, body: {} },
    { name: "a folder in the shared Drive", method: "post", path: "/fsdrive/folder", body: {} },
    { name: "moving in the shared Drive", method: "post", path: "/fsdrive/move", body: {} },
    { name: "archiving in the shared Drive", method: "post", path: "/fsdrive/archive", body: {} },
    { name: "filling the shared Drive folder", method: "post", path: "/mirror/backfill", body: {} },
  ];
  /** Guarded too, but a person's call would start real work (a model call, a chat turn): only the agent is checked. */
  const agentOnly = (): Array<{ name: string; method: Method; path: string; body?: Record<string, unknown> }> => [
    { name: "a digest", method: "post", path: "/digest", body: {} },
    { name: "proposing an agent", method: "post", path: "/agents/propose", body: {} },
    { name: "a request to tethr", method: "post", path: "/route", body: { request: "hello" } },
  ];
  const call = (app: express.Express, r: { method: Method; path: string; body?: Record<string, unknown> }) => {
    const req = request(app)[r.method](`/api/tethr/${companyId}${r.path}`);
    return r.body ? req.send(r.body) : req;
  };

  it("answers 403 to an agent on every one of them, and lets a person through", async () => {
    for (const r of routes()) {
      const refused = await call(agentApp, r);
      expect(refused.status, `an agent on ${r.name}`).toBe(403);
      expect(refused.body.error, r.name).toMatch(/^Only a person can /);
      const allowed = await call(personApp, r);
      expect(allowed.status, `a person on ${r.name}`).not.toBe(403);
      expect(allowed.status, `a person on ${r.name}`).toBeLessThan(500);
    }
  }, 60_000);

  it("answers 403 to an agent on the routes that start work (A7)", async () => {
    for (const r of agentOnly()) {
      const refused = await call(agentApp, r);
      expect(refused.status, `an agent on ${r.name}`).toBe(403);
      expect(refused.body.error, r.name).toMatch(/^Only a person can /);
    }
  }, 60_000);

  it("an agent can't switch on its own auto-approve, pause the agents, or clear the bell", async () => {
    await request(agentApp).patch(`/api/tethr/${companyId}/agents/${agentId}/profile`).send({ autoApprove: true }).expect(403);
    const [profile] = await db.select().from(tethrAgentProfiles).where(eq(tethrAgentProfiles.agentId, agentId));
    expect(profile!.autoApprove).toBe(false);

    const { isAgentsPaused } = await import("../tethr/throttle.ts");
    await request(agentApp).post(`/api/tethr/${companyId}/throttle`).send({ paused: true }).expect(403);
    expect(isAgentsPaused(companyId)).toBe(false);

    const [note] = await db.insert(tethrNotifications).values({ companyId, kind: "approval", title: "Needs a person" }).returning();
    await request(agentApp).post(`/api/tethr/${companyId}/notifications/read-all`).send({}).expect(403);
    await request(agentApp).post(`/api/tethr/${companyId}/notifications/${note!.id}/read`).send({}).expect(403);
    expect((await db.select().from(tethrNotifications).where(eq(tethrNotifications.id, note!.id)))[0]!.readAt).toBeNull();
    // A person's click still works.
    await request(personApp).post(`/api/tethr/${companyId}/notifications/${note!.id}/read`).send({}).expect(200);
    expect((await db.select().from(tethrNotifications).where(eq(tethrNotifications.id, note!.id)))[0]!.readAt).not.toBeNull();
    await request(personApp).patch(`/api/tethr/${companyId}/agents/${agentId}/profile`).send({ autoApprove: true }).expect(200);
    expect((await db.select().from(tethrAgentProfiles).where(eq(tethrAgentProfiles.agentId, agentId)))[0]!.autoApprove).toBe(true);
  }, 60_000);

  it("still lets an agent read what it could read before", async () => {
    for (const p of ["/notifications", "/throttle", "/overseers", "/org-changes"]) {
      expect((await request(agentApp).get(`/api/tethr/${companyId}${p}`)).status, p).toBe(200);
    }
  }, 60_000);
});
