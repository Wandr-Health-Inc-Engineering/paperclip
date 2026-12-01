import { Router } from "express";
import type { Db } from "@paperclipai/db";
import { logActivity } from "../services/activity-log.js";
import { logFailure } from "../tethr/best-effort.js";
import { companyEntryFor } from "../tethr/connections/company.js";
import { isPersonalLabel, lentTo, LoanError, loansOf, setLoan } from "../tethr/connections/loans.js";
import { loginsWithOwners, recordLoanChange } from "../tethr/connections/owners.js";
import { getLogin, MAC_LOGIN_ID } from "../tethr/assistant/logins.js";
import { actedBy, firstAdmin, type Caller } from "../tethr/identity.js";
import { teamService } from "../tethr/team.js";
import { assertCompanyAccess, getActorInfo } from "./authz.js";
import { requireRight } from "./tethr-people.js";

// Phase 33: connections have an owner. Who each connection belongs to (for
// Integrations), and the loan: a login's person lends one of their own
// connections to an agent by name, and takes it back. Only that person lends
// their own; an admin can't lend someone else's mail. Mounted by tethrRoutes.

/** The person a caller acts as when lending: their own row, or the first admin for an admin with no row. */
async function lenderId(db: Db, companyId: string, caller: Caller): Promise<string | null> {
  return caller.memberId ?? (caller.role === "admin" ? ((await firstAdmin(db, companyId))?.id ?? null) : null);
}

/**
 * Whose each connection is, for the person looking: company or personal, and for
 * a personal one each login that has it (its person, whether it is the
 * caller's, and the agents it was lent to). Names only, never what is in it.
 */
export async function connectionOwnersView(db: Db, companyId: string, caller: Caller, labels: string[]) {
  const me = await lenderId(db, companyId, caller);
  const logins = await loginsWithOwners(db, companyId);
  const members = new Map((await (await import("../tethr/own-chats.js")).ownChatsService(db).world(companyId)).names);
  const single = members.size <= 1;
  // A caller who is nobody on the team yet, on a team that has named nobody: this Mac's login is theirs.
  const mine = (ownerMemberId: string | null) => (me ? ownerMemberId === me : caller.role === "admin" && ownerMemberId === null);
  const byLabel = Object.fromEntries(
    labels.map((label) => {
      if (!isPersonalLabel(label)) return [label, { provider: "company" as const, viaCompanyKey: !!companyEntryFor(label), logins: [] }];
      const has = logins
        // This Mac's login shows every connector tethr knows of, as it always has; an added login only what a turn on it used.
        .filter(({ login, ownerMemberId, labels: seen }) => seen.includes(label) || (login.id === MAC_LOGIN_ID && (single || mine(ownerMemberId))))
        .filter(({ ownerMemberId }) => caller.role === "admin" || mine(ownerMemberId))
        .map(({ login, ownerMemberId, labels: seen }) => ({
          loginId: login.id,
          login: login.label,
          owner: ownerMemberId && members.has(ownerMemberId) ? { memberId: ownerMemberId, name: members.get(ownerMemberId)! } : null,
          mine: mine(ownerMemberId),
          seen: seen.includes(label),
          lentTo: lentTo(companyId, login.id, label),
        }));
      return [label, { provider: "personal" as const, viaCompanyKey: false, logins: has }];
    }),
  );
  // For admins: what each person has connected, by name only.
  const people =
    caller.role === "admin"
      ? logins
          .filter(({ ownerMemberId, labels: seen }) => ownerMemberId && seen.length)
          .map(({ login, ownerMemberId, labels: seen }) => ({ memberId: ownerMemberId!, name: members.get(ownerMemberId!) ?? null, login: login.label, connections: seen }))
      : [];
  return { byLabel, people };
}

/** The connections lent to an agent, for its settings sheet. */
export async function loansView(db: Db, companyId: string, agentTag: string) {
  const logins = await loginsWithOwners(db, companyId);
  const members = (await (await import("../tethr/own-chats.js")).ownChatsService(db).world(companyId)).names;
  return loansOf(companyId, agentTag).map((loan) => {
    const from = logins.find((l) => l.login.id === loan.loginId);
    return { label: loan.label, login: from?.login.label ?? null, owner: from?.ownerMemberId ? (members.get(from.ownerMemberId) ?? null) : null };
  });
}

export function tethrConnectionRoutes(db: Db): Router {
  const router = Router();

  // Lend one of your own connections to an agent, or take it back.
  router.put("/tethr/:companyId/connections/:label/loans", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "lend a connection");
    if (!caller) return;
    const label = String(req.params.label ?? "").slice(0, 80);
    const body = (req.body ?? {}) as { agentTag?: unknown; lent?: unknown; loginId?: unknown };
    if (typeof body.agentTag !== "string" || typeof body.lent !== "boolean") {
      res.status(400).json({ error: "Say which agent (agentTag) and whether it is lent (true or false)." });
      return;
    }
    const agent = await teamService(db).get(companyId, body.agentTag);
    if (!agent) {
      res.status(404).json({ error: `There's no agent ${body.agentTag} on the team.` });
      return;
    }
    const me = await lenderId(db, companyId, caller);
    const own = (await loginsWithOwners(db, companyId)).filter((l) => (me ? l.ownerMemberId === me : caller.role === "admin" && l.ownerMemberId === null));
    const login =
      typeof body.loginId === "string" ? own.find((l) => l.login.id === body.loginId) : (own.find((l) => l.labels.includes(label)) ?? own.find((l) => l.login.id === MAC_LOGIN_ID) ?? own[0]);
    if (!login) {
      const named = typeof body.loginId === "string" ? getLogin(companyId, body.loginId) : null;
      res.status(403).json({ error: named ? `Only the person ${named.label} belongs to can lend its connections.` : "You have no Claude login of your own here, so there is nothing of yours to lend." });
      return;
    }
    if (body.lent && !agent.connectors.includes(label)) {
      res.status(409).json({ error: `${agent.tag} doesn't have ${label} as one of its tools yet. Add it in ${agent.tag}'s settings first.` });
      return;
    }
    try {
      // A loan is to this agent for the person it answers to now (security re-review R3).
      const tags = await setLoan(companyId, { loginId: login.login.id, label, agentTag: agent.tag, lent: body.lent, for: { agentId: agent.agentId, memberId: agent.owner?.memberId ?? null } });
      const actor = getActorInfo(req);
      await recordLoanChange(db, companyId, { loginId: login.login.id, label, agentTag: agent.tag, lent: body.lent, byUserId: actor.actorId, byName: caller.name });
      await logActivity(db, {
        companyId,
        actorType: "user",
        actorId: actor.actorId,
        action: body.lent ? "tethr_connection_lent" : "tethr_connection_taken_back",
        entityType: "agent",
        entityId: agent.agentId,
        agentId: agent.agentId,
        details: { label, login: login.login.label, tag: agent.tag, ...actedBy(caller) },
      }).catch(logFailure("logging a loan", { label }));
      res.json({ label, loginId: login.login.id, lentTo: tags });
    } catch (err) {
      if (!(err instanceof LoanError)) throw err;
      res.status(409).json({ error: err.message });
    }
  });

  return router;
}
