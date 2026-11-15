import { Router } from "express";
import type { Db } from "@paperclipai/db";
import { ACTIVITY_LIMITS, teamActivity } from "../tethr/activity/feed.js";
import { callerOf } from "../tethr/identity.js";
import { assertCompanyAccess, getActorInfo } from "./authz.js";

// Phase 30b: the live team map's data. Who is on the team, what each is doing
// now, and what just happened, names only. People only: an agent never reads
// the team's activity with its API key. Mounted by tethrRoutes (routes/tethr.ts).

const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function tethrActivityRoutes(db: Db): Router {
  const router = Router();

  router.get("/tethr/:companyId/activity", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (getActorInfo(req).actorType !== "user") {
      res.status(403).json({ error: "Only a person can read the team's activity." });
      return;
    }
    const since = typeof req.query.since === "string" && req.query.since ? new Date(req.query.since) : null;
    if (since && Number.isNaN(since.getTime())) {
      res.status(400).json({ error: "since is a date and time, like 2026-11-12T09:00:00Z." });
      return;
    }
    const thread = typeof req.query.thread === "string" && req.query.thread ? req.query.thread : null;
    if (thread && !THREAD_ID.test(thread)) {
      res.status(400).json({ error: "thread is a chat's id." });
      return;
    }
    const asked = Number(req.query.limit);
    const limit = Number.isInteger(asked) && asked >= 1 ? asked : ACTIVITY_LIMITS.events;
    // Phase 33: each person sees the agents and chats they may open; an admin sees the whole team.
    res.json(await teamActivity(db, companyId, { ...(since ? { since } : {}), limit, thread, viewer: await callerOf(req, db, companyId) }));
  });

  return router;
}
