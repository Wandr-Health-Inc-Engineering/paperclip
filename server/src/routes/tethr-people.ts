import type { Request, Response } from "express";
import type { Db } from "@paperclipai/db";
import { callerOf, type Caller } from "../tethr/identity.js";
import { can, refusalFor, RIGHTS, type Right } from "../tethr/rights.js";
import { assertInstanceAdmin, getActorInfo } from "./authz.js";

/** The chat and setup run on the admin's own Claude session and settings, so only a
 * person (never an agent's API key) may drive them. Returns false after replying 403.
 * `what` finishes "Only a person can …" for routes that aren't the chat. */
export function requirePerson(req: Request, res: Response, what = "use the chat"): boolean {
  if (getActorInfo(req).actorType === "user") return true;
  res.status(403).json({ error: `Only a person can ${what}` });
  return false;
}

/**
 * Phase 31: a route that changes something asks for a right from the map
 * (tethr/rights.ts). An agent's key is refused as before; a person without the
 * right gets a plain sentence saying who has it. Returns who is calling, or null
 * after replying 403. `what` words the refusal for this route.
 */
export async function requireRight(req: Request, res: Response, db: Db, companyId: string, right: Right, what: string = RIGHTS[right].what): Promise<Caller | null> {
  if (!requirePerson(req, res, what)) return null;
  const caller = await callerOf(req, db, companyId);
  if (can(caller, right)) return caller;
  res.status(403).json({ error: refusalFor(right, what) });
  return null;
}

/**
 * For the few routes an agent's key could always call (the internal Drive, a run
 * started by hand): the agent is let through as before, and a person needs the
 * right. Returns false after replying 403.
 */
export async function personHasRight(req: Request, res: Response, db: Db, companyId: string, right: Right, what: string = RIGHTS[right].what): Promise<boolean> {
  if (getActorInfo(req).actorType !== "user") return true;
  return (await requireRight(req, res, db, companyId, right, what)) !== null;
}

/** Reply 403 with who can do it instead ("Only an admin or @ads's person can …."). */
export function refuse(res: Response, message: string): null {
  res.status(403).json({ error: message });
  return null;
}

/** An instance admin: a person with the admin role, or local_trusted's implicit
 * board user. Never an agent. Core's own check decides, so the two can't drift. */
export function isInstanceAdmin(req: Request): boolean {
  try {
    assertInstanceAdmin(req);
    return true;
  } catch {
    return false;
  }
}
