import { Router, type Request, type Response } from "express";
import { and, eq } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrRouteRuns } from "@paperclipai/db";
import { logActivity } from "../services/activity-log.js";
import { RetryError, sendAgain } from "../tethr/assistant/retry.js";
import { backupStatus, runBackup } from "../tethr/backup.js";
import { logFailure } from "../tethr/best-effort.js";
import { instanceStores } from "../tethr/reset.js";
import { clearStoreLoss, lostFor } from "../tethr/store-file.js";
import { canRunAgain } from "../tethr/rights.js";
import { lostStoreMeaning } from "../tethr/store-mirror.js";
import { assertCompanyAccess, getActorInfo } from "./authz.js";
import { isInstanceAdmin, refuse, requireRight } from "./tethr-people.js";
import { chatGuards } from "./tethr-chat-access.js";

// Phase 34: the stores' backup, the stores that were lost, and "Send again" for a
// message a restart cut off. The backup and the lost stores are for instance
// admins only: a backup holds every company's settings, and clearing a lost
// store ends a safety (paused agents, chats that ask before the web, spending
// that asks). Those stay with the instance admin, not the company's rights map:
// the backup and the store files belong to the whole instance. "Send again" is
// a person's own work: the sender or an admin. Mounted by tethrRoutes
// (routes/tethr.ts).

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireAdmin(req: Request, res: Response): boolean {
  if (isInstanceAdmin(req)) return true;
  res.status(403).json({ error: "Only an instance admin can do this." });
  return false;
}

/** The stores that couldn't be read and still fail safe for this company. */
export function lostStoresFor(companyId: string) {
  return instanceStores().flatMap((store) => {
    const loss = lostFor(store, companyId);
    return loss ? [{ name: store.name, at: loss.at, copy: loss.copy, reason: loss.reason, meaning: lostStoreMeaning(store.name) }] : [];
  });
}

export function tethrStoresRoutes(db: Db): Router {
  const router = Router();

  router.get("/tethr/admin/backup", (req, res) => {
    if (!requireAdmin(req, res)) return;
    res.json(backupStatus());
  });

  router.post("/tethr/admin/backup", async (req, res) => {
    if (!requireAdmin(req, res)) return;
    res.json(await runBackup(new Date(), { db }));
  });

  router.get("/tethr/:companyId/stores/lost", (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!requireAdmin(req, res)) return;
    res.json({ lost: lostStoresFor(companyId) });
  });

  // A person has looked and says to carry on: the safe stand-in ends for this
  // company. The unreadable file stays where it was kept.
  router.post("/tethr/:companyId/stores/:name/clear", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!requireAdmin(req, res)) return;
    const store = instanceStores().find((s) => s.name === req.params.name);
    if (!store) {
      res.status(404).json({ error: "There's no store by that name." });
      return;
    }
    const cleared = clearStoreLoss(store, companyId);
    if (cleared) {
      const actor = getActorInfo(req);
      await logActivity(db, {
        companyId,
        actorType: actor.actorType,
        actorId: actor.actorId,
        action: "tethr_store_loss_cleared",
        entityType: "tethr_store",
        entityId: store.name,
        details: { store: store.name },
      }).catch(logFailure("logging a cleared store", { store: store.name }));
    }
    res.json({ cleared });
  });

  // A message a restart cut off, sent again: the same words and files, as a new
  // turn in the same chat, as the person who sent it. Once only, by the person who
  // sent it or an admin, in a chat they may write in; an agent's key can't use it.
  router.post("/tethr/:companyId/chat-turns/:runId/resend", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "send a message again");
    if (!caller) return;
    const runId = req.params.runId as string;
    const [run] = UUID_RE.test(runId)
      ? await db.select({ fromMemberId: tethrRouteRuns.requestedByMemberId, threadId: tethrRouteRuns.threadId }).from(tethrRouteRuns).where(and(eq(tethrRouteRuns.id, runId), eq(tethrRouteRuns.companyId, companyId)))
      : [];
    if (!run) {
      res.status(409).json({ error: "Only a message a restart cut off can be sent again, and only once." });
      return;
    }
    if (!canRunAgain(caller, run)) {
      refuse(res, "Only the person who sent this message, or an admin, can send it again.");
      return;
    }
    // Phase 33: only in a chat this person may write in.
    if (!(await chatGuards(db).requireChat(res, companyId, caller, run.threadId ?? runId, "write"))) return;
    try {
      res.status(202).json(await sendAgain(db, { companyId, runId, caller, how: "cut_off" }));
    } catch (err) {
      if (!(err instanceof RetryError)) throw err;
      res.status(err.status).json({ error: err.message });
    }
  });

  return router;
}
