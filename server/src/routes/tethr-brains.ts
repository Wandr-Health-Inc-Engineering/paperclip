import { Router, type Request, type Response } from "express";
import { and, eq } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrRouteRuns } from "@paperclipai/db";
import { TETHR_JOB_LABELS } from "@paperclipai/shared";
import { logActivity } from "../services/activity-log.js";
import { logFailure } from "../tethr/best-effort.js";
import { clearHolds } from "../tethr/assistant/limits.js";
import {
  addLogin,
  brainLabel,
  brainSettings,
  checkLogin,
  COMPANY_KEY_LABEL,
  getLogin,
  KEY_BRAIN,
  LoginInputError,
  MAC_BRAIN,
  MAC_LOGIN_LABEL,
  loginOwner,
  mayManageLogin,
  removeLogin,
  sanitizeBrainSettings,
  signInCommand,
  updateBrainSettings,
  updateLogin,
  type BrainSettings,
  type Login,
} from "../tethr/assistant/logins.js";
import { RetryError, sendAgain, type SendAgainHow } from "../tethr/assistant/retry.js";
import { startWaitingWork } from "../tethr/assistant/brains.js";
import { brainsOut, forgetReading, usageView } from "../tethr/assistant/usage.js";
import { actedBy, callerOf, firstAdmin, memberById, type Caller } from "../tethr/identity.js";
import { assertCompanyAccess, getActorInfo } from "./authz.js";
import { refuse, requirePerson, requireRight } from "./tethr-people.js";
import { chatGuards } from "./tethr-chat-access.js";
import { tethrOwnFolderRoutes } from "./tethr-own-folder.js";

// Phase 32: the brains tethr runs on. Claude logins (add, check, link, forget),
// which brain each kind of work runs on, the company key's limits, usage, and
// running a message again after a limit. Mounted by tethrRoutes (routes/tethr.ts).
//
// A member manages only their own login; an admin manages all of them and every
// setting. tethr never takes a password or a token: adding a login returns the
// command a person runs in a terminal.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function tethrBrainRoutes(db: Db): Router {
  const router = Router();
  // Phase 36: tethr's own Claude sign-in for this computer's login.
  router.use(tethrOwnFolderRoutes(db));

  /** Send a login problem as a 400, anything else on. */
  function badInput(res: Response, err: unknown): void {
    if (err instanceof LoginInputError || err instanceof RetryError) {
      res.status(err instanceof RetryError ? err.status : 400).json({ error: err.message });
      return;
    }
    throw err;
  }

  /** The login a caller named, when they may manage it; null after replying. */
  async function manageableLogin(req: Request, res: Response, companyId: string, caller: Caller): Promise<Login | null> {
    const login = getLogin(companyId, req.params.loginId as string);
    if (!login) {
      res.status(404).json({ error: "That login isn't in tethr." });
      return null;
    }
    const firstAdminId = (await firstAdmin(db, companyId))?.id ?? null;
    if (mayManageLogin(caller, login, firstAdminId)) return login;
    return refuse(res, "Only an admin or the person this login belongs to can change it.");
  }

  const logged = (companyId: string, req: Request, caller: Caller, action: string, details: Record<string, unknown>) =>
    logActivity(db, { companyId, actorType: "user", actorId: getActorInfo(req).actorId, action, entityType: "company", entityId: companyId, details: { ...details, ...actedBy(caller) } }).catch(
      logFailure("logging a change to tethr's logins", { action }),
    );

  // Logins and usage: a member sees their own login and the company key's totals, admins see all.
  // Reading a login's limits takes a few seconds: by default what is known comes back at
  // once and the reading carries on (`pending`); `?wait=1` waits for it.
  router.get("/tethr/:companyId/usage", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!requirePerson(req, res, "see tethr's logins and usage")) return;
    res.json(await usageView(db, companyId, await callerOf(req, db, companyId), { wait: req.query.wait === "1" }));
  });

  // The top-bar pill: is every brain out of usage, and until when.
  router.get("/tethr/:companyId/usage/hold", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!requirePerson(req, res, "see tethr's logins and usage")) return;
    res.json({ out: await brainsOut(db, companyId) });
  });

  // Add a login: tethr makes its folder and answers with the command that signs it in.
  router.post("/tethr/:companyId/logins", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "link a Claude login");
    if (!caller) return;
    const body = (req.body ?? {}) as { label?: unknown; memberId?: unknown };
    // A member links their own login; an admin may add one for anyone, or for the company (nobody).
    let memberId = caller.memberId;
    if (caller.role === "admin" && body.memberId !== undefined) {
      const named = body.memberId === null ? null : await memberById(db, companyId, String(body.memberId));
      if (body.memberId !== null && !named) {
        res.status(400).json({ error: "That person isn't on the team." });
        return;
      }
      memberId = named?.id ?? null;
    } else if (caller.role !== "admin" && !caller.memberId) {
      refuse(res, "Only someone on the team can link a Claude login.");
      return;
    }
    try {
      const added = await addLogin(companyId, { label: body.label, memberId });
      await logged(companyId, req, caller, "tethr_login_added", { loginId: added.login.id, label: added.login.label, forMemberId: memberId });
      res.status(201).json(added);
    } catch (err) {
      badInput(res, err);
    }
  });

  // Ask Claude whether a login is signed in (its email, organization and plan). A login
  // that answers signed in has its holds cleared: a hold that was wrong, or a limit that
  // reset early, never keeps it out. Its next turn finds out whether it has room.
  router.post("/tethr/:companyId/logins/:loginId/check", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "check a Claude login");
    if (!caller) return;
    const login = await manageableLogin(req, res, companyId, caller);
    if (!login) return;
    const checked = await checkLogin(companyId, login.id);
    forgetReading(companyId, login.id);
    if (checked.status?.signedIn) {
      await clearHolds(companyId, { kind: "login", loginId: login.id });
      await startWaitingWork(db, companyId);
    }
    res.json({ login: checked, command: signInCommand(checked) });
  });

  // Rename a login, or say whose it is (an admin's call).
  router.patch("/tethr/:companyId/logins/:loginId", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "change a Claude login");
    if (!caller) return;
    const login = await manageableLogin(req, res, companyId, caller);
    if (!login) return;
    const body = (req.body ?? {}) as { label?: unknown; memberId?: unknown };
    const patch: { label?: unknown; memberId?: string | null } = {};
    if (body.label !== undefined) patch.label = body.label;
    if (body.memberId !== undefined) {
      if (caller.role !== "admin") {
        refuse(res, "Only an admin can say whose login this is.");
        return;
      }
      const named = body.memberId === null ? null : await memberById(db, companyId, String(body.memberId));
      if (body.memberId !== null && !named) {
        res.status(400).json({ error: "That person isn't on the team." });
        return;
      }
      // Security re-review R6: an admin names a login's person once, while it has never been
      // anyone's; after that it moves to another person only with its own person's yes. An
      // admin may still clear it (it is then nobody's, and stays so).
      const ownerId = loginOwner(login, (await firstAdmin(db, companyId))?.id ?? null);
      if (named && named.id !== ownerId && (ownerId || login.namedAt) && ownerId !== caller.memberId) {
        const owner = await memberById(db, companyId, ownerId);
        refuse(res, owner ? `This login is ${owner.name}'s: only they can hand it to someone else. An admin can clear it.` : "This login was someone's: it can't be handed to another person. That person can link their own login again.");
        return;
      }
      patch.memberId = named?.id ?? null;
    }
    try {
      const updated = await updateLogin(companyId, login.id, patch);
      await logged(companyId, req, caller, "tethr_login_changed", { loginId: login.id, label: updated.label, forMemberId: updated.memberId });
      res.json({ login: updated });
    } catch (err) {
      badInput(res, err);
    }
  });

  // Forget a login. Its folder and sign-in stay on disk: the answer says how to sign it out.
  router.delete("/tethr/:companyId/logins/:loginId", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "remove a Claude login");
    if (!caller) return;
    const login = await manageableLogin(req, res, companyId, caller);
    if (!login) return;
    try {
      const { removed, signOut, folder } = await removeLogin(companyId, login.id);
      forgetReading(companyId, removed.id);
      await logged(companyId, req, caller, "tethr_login_removed", { loginId: removed.id, label: removed.label });
      res.json({ ok: true, signOut, folder });
    } catch (err) {
      badInput(res, err);
    }
  });

  // Which brain runs what, the company key's limits, and what happens when one runs out. Admins only.
  router.put("/tethr/:companyId/brains/settings", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "integrations", "change where tethr thinks");
    if (!caller) return;
    const before = brainSettings(companyId);
    const patch = sanitizeBrainSettings(companyId, (req.body ?? {}) as Record<string, unknown>);
    const after = await updateBrainSettings(companyId, patch);
    await recordSettingsChange(companyId, getActorInfo(req).actorId, before, after);
    await logged(companyId, req, caller, "tethr_brains_updated", { patch });
    // A raised limit gives the company key room again: what waited on it starts.
    if (after.keyMonthlyLimitUsd > before.keyMonthlyLimitUsd) {
      await clearHolds(companyId, KEY_BRAIN);
      await startWaitingWork(db, companyId);
    }
    res.json({ settings: after });
  });

  /** tethr's own login names ("The company key", "This computer's login") read lower-case inside a sentence; a person's label stays as typed. */
  const midSentence = (label: string) => (label === COMPANY_KEY_LABEL || label === MAC_LOGIN_LABEL ? label.charAt(0).toLowerCase() + label.slice(1) : label);

  /** The change feed hears where work runs and what the company key may cost (phase 30's one truth). */
  async function recordSettingsChange(companyId: string, userId: string, before: BrainSettings, after: BrainSettings): Promise<void> {
    const lines: Array<{ summary: string; subject: string; from: string; to: string; kind: "setting" | "budget" }> = [];
    if (before.keyMonthlyLimitUsd !== after.keyMonthlyLimitUsd) {
      lines.push({ kind: "budget", subject: "The company key", from: `$${before.keyMonthlyLimitUsd}`, to: `$${after.keyMonthlyLimitUsd}`, summary: `set the company key's monthly limit from $${before.keyMonthlyLimitUsd} to $${after.keyMonthlyLimitUsd}` });
    }
    for (const job of new Set([...Object.keys(before.runsOn), ...Object.keys(after.runsOn)]) as Set<keyof BrainSettings["runsOn"]>) {
      const [from, to] = [before.runsOn[job], after.runsOn[job]].map((brain) => brainLabel(companyId, brain ?? MAC_BRAIN));
      const work = TETHR_JOB_LABELS[job].label;
      if (from !== to) lines.push({ kind: "setting", subject: `Where "${work}" runs`, from: from!, to: to!, summary: `moved "${work}" from ${midSentence(from!)} to ${midSentence(to!)}` });
    }
    if (!lines.length) return;
    const [{ recordChangeSafely }, { personBy }] = await Promise.all([import("../tethr/facts/changes.js"), import("../tethr/facts/who.js")]);
    const by = await personBy(db, companyId, userId);
    for (const line of lines) await recordChangeSafely(db, companyId, { by, how: "by_hand", ...line });
  }

  /** A person's stopped message, sent again as its sender (assistant/retry.ts), in a chat the caller may write in. */
  async function sendItAgain(req: Request, res: Response, how: SendAgainHow, verb: string): Promise<void> {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", verb);
    if (!caller) return;
    const runId = req.params.runId as string;
    if (!UUID_RE.test(runId)) {
      res.status(400).json({ error: "runId must be a uuid" });
      return;
    }
    const body = (req.body ?? {}) as { lighterModel?: unknown };
    // Phase 33: only in a chat this person may write in.
    const [run] = await db.select({ threadId: tethrRouteRuns.threadId }).from(tethrRouteRuns).where(and(eq(tethrRouteRuns.id, runId), eq(tethrRouteRuns.companyId, companyId)));
    if (run && !(await chatGuards(db).requireChat(res, companyId, caller, run.threadId ?? runId, "write"))) return;
    try {
      res.status(202).json(await sendAgain(db, { companyId, runId, caller, how, lighterModel: body.lighterModel === true }));
    } catch (err) {
      badInput(res, err);
    }
  }

  // The limit card's buttons: run a person's message again (on the next brain, or on a lighter model).
  router.post("/tethr/:companyId/chat-turns/:runId/retry", (req, res) => sendItAgain(req, res, "retry", "run a message again"));

  // "Try now" on a limit card: that brain's hold ends early and the message runs once more.
  router.post("/tethr/:companyId/chat-turns/:runId/try-now", (req, res) => sendItAgain(req, res, "try_now", "try a message again now"));

  return router;
}
