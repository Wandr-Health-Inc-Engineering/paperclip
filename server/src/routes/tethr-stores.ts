import { Router, type Request, type Response } from "express";
import type { Db } from "@paperclipai/db";
import { logActivity } from "../services/activity-log.js";
import { backupStatus, runBackup } from "../tethr/backup.js";
import { logFailure } from "../tethr/best-effort.js";
import { instanceStores } from "../tethr/reset.js";
import { clearStoreLoss, lostFor } from "../tethr/store-file.js";
import { lostStoreMeaning } from "../tethr/store-mirror.js";
import { assertCompanyAccess, getActorInfo } from "./authz.js";
import { isInstanceAdmin } from "./tethr-people.js";

// Phase 34: the stores' backup and the stores that were lost. Instance admins
// only: a backup holds every company's settings, and clearing a lost store ends
// a safety (paused agents, chats that ask before the web, spending that asks).
// Mounted by tethrRoutes (routes/tethr.ts).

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
    res.json(await runBackup());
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

  return router;
}
