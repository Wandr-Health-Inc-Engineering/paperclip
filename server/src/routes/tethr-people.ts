import type { Request, Response } from "express";
import { assertInstanceAdmin, getActorInfo } from "./authz.js";

/** The chat and setup run on the admin's own Claude session and settings, so only a
 * person (never an agent's API key) may drive them. Returns false after replying 403.
 * `what` finishes "Only a person can …" for routes that aren't the chat. */
export function requirePerson(req: Request, res: Response, what = "use the chat"): boolean {
  if (getActorInfo(req).actorType === "user") return true;
  res.status(403).json({ error: `Only a person can ${what}` });
  return false;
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
