import { Router, type Request, type Response } from "express";
import type { Db } from "@paperclipai/db";
import { logActivity } from "../services/activity-log.js";
import { logFailure } from "../tethr/best-effort.js";
import { clearHolds } from "../tethr/assistant/limits.js";
import { startWaitingWork } from "../tethr/assistant/brains.js";
import { getLogin, LoginInputError, MAC_BRAIN, MAC_LOGIN_ID, mayManageLogin } from "../tethr/assistant/logins.js";
import { accountWords, checkOwnFolder, makeOwnFolder, ownFolderView, readConnectors, switchOwnFolder } from "../tethr/assistant/own-folder.js";
import { forgetReading } from "../tethr/assistant/usage.js";
import { actedBy, firstAdmin, type Caller } from "../tethr/identity.js";
import { can } from "../tethr/rights.js";
import { assertCompanyAccess, getActorInfo } from "./authz.js";
import { refuse, requireRight } from "./tethr-people.js";

// Phase 36: tethr's own Claude sign-in for this computer's login, apart from the
// person's own Claude Code (assistant/own-folder.ts). Make the folder (the answer
// is the command a person runs in Terminal), check its sign-in, compare its
// connectors with the computer's own, and switch tethr onto it or back. An admin
// (the Integrations right) or whoever may manage this computer's login today. An
// agent's key never. Mounted by tethrBrainRoutes.

export function tethrOwnFolderRoutes(db: Db): Router {
  const router = Router();
  const base = "/tethr/:companyId/logins/mac/own-folder";

  /** The caller, when they may change where this computer's login signs in; null after replying. */
  async function allowed(req: Request, res: Response, verb: string): Promise<{ caller: Caller; companyId: string } | null> {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", verb);
    if (!caller) return null;
    const mac = getLogin(companyId, MAC_LOGIN_ID)!;
    if (can(caller, "integrations") || mayManageLogin(caller, mac, (await firstAdmin(db, companyId))?.id ?? null)) return { caller, companyId };
    return refuse(res, "Only an admin or the person this computer's login belongs to can give tethr its own sign-in.");
  }

  function badInput(res: Response, err: unknown): void {
    if (err instanceof LoginInputError) {
      res.status(409).json({ error: err.message });
      return;
    }
    throw err;
  }

  const logged = (companyId: string, req: Request, caller: Caller, action: string, details: Record<string, unknown>) =>
    logActivity(db, { companyId, actorType: "user", actorId: getActorInfo(req).actorId, action, entityType: "company", entityId: companyId, details: { ...details, ...actedBy(caller) } }).catch(
      logFailure("logging a change to tethr's own sign-in", { action }),
    );

  // Make tethr's own folder (switched off) and answer with the command that signs it in.
  router.post(base, async (req, res) => {
    const ok = await allowed(req, res, "give tethr its own Claude sign-in");
    if (!ok) return;
    const made = await makeOwnFolder(ok.companyId);
    await logged(ok.companyId, req, ok.caller, "tethr_own_folder_made", {});
    res.status(201).json({ command: made.command, note: made.note, ownFolder: ownFolderView(ok.companyId) });
  });

  // Ask Claude whether the folder is signed in: email, organization, plan.
  router.post(`${base}/check`, async (req, res) => {
    const ok = await allowed(req, res, "check tethr's own Claude sign-in");
    if (!ok) return;
    try {
      const folder = await checkOwnFolder(ok.companyId);
      // Switched on, this is this computer's login: a sign-in that answers clears its holds, like Check on any login.
      if (folder.on) {
        forgetReading(ok.companyId, MAC_LOGIN_ID);
        if (folder.status?.signedIn) {
          await clearHolds(ok.companyId, MAC_BRAIN);
          await startWaitingWork(db, ok.companyId);
        }
      }
      res.json({ ownFolder: ownFolderView(ok.companyId) });
    } catch (err) {
      badInput(res, err);
    }
  });

  // Which connectors the folder has, beside the computer's own: read in the background (up to a minute).
  router.post(`${base}/connectors`, async (req, res) => {
    const ok = await allowed(req, res, "check tethr's own connectors");
    if (!ok) return;
    try {
      readConnectors(ok.companyId);
      res.status(202).json({ ownFolder: ownFolderView(ok.companyId) });
    } catch (err) {
      badInput(res, err);
    }
  });

  // Switch this computer's login onto tethr's own folder ({on: true}), or back ({on: false}).
  router.post(`${base}/switch`, async (req, res) => {
    const ok = await allowed(req, res, "switch tethr's Claude sign-in");
    if (!ok) return;
    const on = (req.body as { on?: unknown } | undefined)?.on;
    if (typeof on !== "boolean") {
      res.status(400).json({ error: "Say whether tethr runs on its own sign-in (on: true) or the computer's own (on: false)." });
      return;
    }
    try {
      const { personBy } = await import("../tethr/facts/who.js");
      const by = await personBy(db, ok.companyId, getActorInfo(req).actorId, ok.caller.name);
      const result = await switchOwnFolder(db, ok.companyId, { on, by });
      forgetReading(ok.companyId, MAC_LOGIN_ID);
      if (result.changed) {
        // Names only: the organization and plan, never an email.
        await logged(ok.companyId, req, ok.caller, "tethr_own_folder_switched", { on, account: accountWords(result.folder.status) || null, sessionsStartedOver: result.sessionsStartedOver });
      }
      res.json({ changed: result.changed, sessionsStartedOver: result.sessionsStartedOver, ownFolder: ownFolderView(ok.companyId) });
    } catch (err) {
      badInput(res, err);
    }
  });

  return router;
}
