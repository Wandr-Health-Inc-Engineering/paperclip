import type { Db } from "@paperclipai/db";
import type { TeamActivity } from "@paperclipai/shared/tethr-activity";
import { DAY } from "../time.js";
import { gatherCast } from "./cast.js";
import { gatherEvents } from "./events.js";
import { contextOf, gatherNodes, runsOnOf } from "./nodes.js";

// The live team map (phase 30b): who is on the team, what each is doing right
// now, and what just happened, in one read. The Team page's "Live" view and the
// chat's own map draw it. Names only: no request, answer or tool input is ever
// part of it (activity/events.ts, activity/classify.ts).

export const ACTIVITY_LIMITS = { events: 60, maxEvents: 200, window: DAY } as const;

/** Who is looking. Unused for now: everyone in the company sees the whole team. */
export interface ActivityViewer {
  memberId: string | null;
}

export interface ActivityQuery {
  /** Events from this moment on (default: the last day). */
  since?: Date;
  limit?: number;
  viewer?: ActivityViewer | null;
  /** A chat whose own figures to include (the chat map's context ring). */
  thread?: string | null;
  now?: Date;
}

/**
 * What this viewer may see. Today that's everything; when people get their own
 * view of the team, the agents, chats and events they may not see are taken
 * out here and nowhere else.
 */
function seenBy(activity: TeamActivity, _viewer: ActivityViewer | null | undefined): TeamActivity {
  return activity;
}

export async function teamActivity(db: Db, companyId: string, query: ActivityQuery = {}): Promise<TeamActivity> {
  const now = query.now ?? new Date();
  const since = query.since ?? new Date(now.getTime() - ACTIVITY_LIMITS.window);
  const limit = Math.max(1, Math.min(ACTIVITY_LIMITS.maxEvents, Math.floor(query.limit ?? ACTIVITY_LIMITS.events)));
  const cast = await gatherCast(db, companyId);
  const [nodes, events] = await Promise.all([gatherNodes(db, cast, now), gatherEvents(db, cast, since)]);
  const thread = query.thread ? { id: query.thread, context: contextOf(companyId, query.thread), runsOn: await runsOnOf(db, companyId, query.thread) } : undefined;
  return seenBy({ now: now.toISOString(), nodes, events: events.slice(0, limit), ...(thread ? { thread } : {}) }, query.viewer);
}
