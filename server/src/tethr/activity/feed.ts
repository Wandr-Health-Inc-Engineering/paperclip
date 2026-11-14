import type { Db } from "@paperclipai/db";
import type { TeamActivity } from "@paperclipai/shared/tethr-activity";
import { ownChatsService } from "../own-chats.js";
import type { Who } from "../rights.js";
import { DAY } from "../time.js";
import { gatherCast } from "./cast.js";
import { gatherEvents } from "./events.js";
import { contextOf, gatherNodes, runsOnOf } from "./nodes.js";

// The live team map (phase 30b): who is on the team, what each is doing right
// now, and what just happened, in one read. The Team page's "Live" view and the
// chat's own map draw it. Names only: no request, answer or tool input is ever
// part of it (activity/events.ts, activity/classify.ts).

export const ACTIVITY_LIMITS = { events: 60, maxEvents: 200, window: DAY } as const;

/** Who is looking (phase 33): their role and their row on the team, as rights.ts sees them. */
export type ActivityViewer = Who;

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
 * What this viewer may see (phase 33). An admin sees the whole team. Anyone else
 * sees the people, the connections, their own agents, and what happened in chats
 * they may open: an agent whose chat is closed to them leaves the map, and so
 * does every event in a chat that isn't theirs or that touches such an agent.
 * tethr's own node tells of the first admin's chat, so they see it at rest.
 * With no viewer (tethr's own code) nothing is taken out.
 */
function seenBy(activity: TeamActivity, viewer: ActivityViewer | null | undefined, readable: ReadonlySet<string>, ownsCompanyChat: boolean): TeamActivity {
  if (!viewer || viewer.role === "admin") return activity;
  const agents = activity.nodes.agents.filter((agent) => readable.has(agent.threadId));
  const hidden = new Set(activity.nodes.agents.filter((agent) => !readable.has(agent.threadId)).map((agent) => `agent:${agent.tag}`));
  const events = activity.events.filter((event) => !hidden.has(event.from) && !hidden.has(event.to) && (!event.threadId || readable.has(event.threadId)));
  const thread = activity.thread && readable.has(activity.thread.id) ? { thread: activity.thread } : {};
  const { thread: _closed, ...rest } = activity;
  return { ...rest, nodes: { ...activity.nodes, tethr: ownsCompanyChat ? activity.nodes.tethr : AT_REST, agents }, events, ...thread };
}

/** tethr's node for someone whose chat it doesn't describe: nothing running, nothing measured. */
const AT_REST: TeamActivity["nodes"]["tethr"] = { running: false, since: null, context: null, runsOn: null };

export async function teamActivity(db: Db, companyId: string, query: ActivityQuery = {}): Promise<TeamActivity> {
  const now = query.now ?? new Date();
  const since = query.since ?? new Date(now.getTime() - ACTIVITY_LIMITS.window);
  const limit = Math.max(1, Math.min(ACTIVITY_LIMITS.maxEvents, Math.floor(query.limit ?? ACTIVITY_LIMITS.events)));
  const cast = await gatherCast(db, companyId);
  const [nodes, events] = await Promise.all([gatherNodes(db, cast, now), gatherEvents(db, cast, since)]);
  const thread = query.thread ? { id: query.thread, context: contextOf(companyId, query.thread), runsOn: await runsOnOf(db, companyId, query.thread) } : undefined;
  const whole: TeamActivity = { now: now.toISOString(), nodes, events, ...(thread ? { thread } : {}) };
  const viewer = query.viewer;
  // Which of the chats in this picture the viewer may open: decided once, by the one rule the chat routes use.
  const chats = [...nodes.agents.map((agent) => agent.threadId), ...events.map((event) => event.threadId), cast.mainThread, query.thread];
  const readable = viewer ? await ownChatsService(db).readable(companyId, viewer, chats.filter((id): id is string => !!id)) : new Set<string>();
  const seen = seenBy(whole, viewer, readable, readable.has(cast.mainThread));
  return { ...seen, events: seen.events.slice(0, limit) };
}
