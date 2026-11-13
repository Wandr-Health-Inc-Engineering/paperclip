import type { ErrorRequestHandler } from "express";
import { ZodError } from "zod";
import type { Db } from "@paperclipai/db";
import { HttpError } from "../errors.js";
import { raiseAlert, serverErrorAlert } from "../tethr/health/alerts.js";

// A tethr route that throws used to reach only the server log (phase 34: the
// operations audit found server errors were reported from the classic engine's
// heartbeat alone). Mounted last on tethr's router, this tells people (one Slack
// post and one bell an hour) and hands the error on to core's handler unchanged,
// which answers the request and logs the details.

/** An error core answers with a 4xx (no access, bad input) is the caller's, not the server's. */
function isCallersError(err: unknown): boolean {
  return err instanceof ZodError || (err instanceof HttpError && err.status < 500);
}

export function reportTethrRouteErrors(db: Db): ErrorRequestHandler {
  return (err, req, _res, next) => {
    // The route's pattern ("/tethr/:companyId/chats"), never the address that was called: no ids, no query.
    const pattern = typeof req.route?.path === "string" ? req.route.path : "a tethr route";
    if (!isCallersError(err)) void raiseAlert(db, serverErrorAlert(`${req.method} ${pattern}`));
    next(err);
  };
}
