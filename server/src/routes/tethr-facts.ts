import { Router } from "express";
import type { Db } from "@paperclipai/db";
import { changeLine, recentChanges, type Change } from "../tethr/facts/changes.js";
import { getSetup } from "../tethr/setup.js";
import { assertCompanyAccess, getActorInfo } from "./authz.js";

// Phase 30: the change feed for the UI and for people's own tools. What changed,
// who changed it and how, newest first. People only: an agent reads the feed
// through its own turns (the "Recent changes" section and its notes), never
// with its API key. Mounted by tethrRoutes (routes/tethr.ts).

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

function changeJson(change: Change, timezone: string) {
  return {
    id: change.id,
    at: change.at.toISOString(),
    actor: { kind: change.actorKind, name: change.actor },
    kind: change.kind,
    subject: change.subject,
    from: change.fromValue,
    to: change.toValue,
    summary: change.summary,
    how: change.how,
    approvedBy: change.approvedBy,
    threadId: change.threadId,
    runId: change.runId,
    connector: change.connector,
    /** The same line the chats read. */
    line: changeLine(change, timezone),
  };
}

export function tethrFactsRoutes(db: Db): Router {
  const router = Router();

  router.get("/tethr/:companyId/changes", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (getActorInfo(req).actorType !== "user") {
      res.status(403).json({ error: "Only a person can read the change feed." });
      return;
    }
    const since = typeof req.query.since === "string" && req.query.since ? new Date(req.query.since) : null;
    if (since && Number.isNaN(since.getTime())) {
      res.status(400).json({ error: "since is a date and time, like 2026-11-12T09:00:00Z." });
      return;
    }
    const asked = Number(req.query.limit);
    const limit = Number.isInteger(asked) && asked >= 1 ? Math.min(asked, MAX_LIMIT) : DEFAULT_LIMIT;
    const changes = await recentChanges(db, companyId, { ...(since ? { since } : {}), limit });
    const timezone = getSetup(companyId).timezone;
    res.json({ changes: changes.map((c) => changeJson(c, timezone)) });
  });

  return router;
}
