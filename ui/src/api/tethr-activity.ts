import type { TeamActivity } from "@paperclipai/shared/tethr-activity";
import { api } from "./client";

// The live team map's data (phase 30b): GET /tethr/:companyId/activity. Who is
// on the team, what each is doing now and what just happened, names only.

export const activityKeys = {
  team: (c: string) => ["tethr", c, "activity", "team"] as const,
  thread: (c: string, threadId: string) => ["tethr", c, "activity", "thread", threadId] as const,
};

export const activityApi = {
  /** The team's activity: enough events for the feed and the last-hour strip. */
  team: (c: string, limit = 120) => api.get<TeamActivity>(`/tethr/${c}/activity?limit=${limit}`),
  /** One chat's own figures (how full its session is), for the chat's map. */
  thread: (c: string, threadId: string) => api.get<TeamActivity>(`/tethr/${c}/activity?limit=1&thread=${encodeURIComponent(threadId)}`),
};
