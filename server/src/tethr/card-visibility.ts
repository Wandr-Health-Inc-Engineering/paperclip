import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrOutputs, tethrRouteRuns } from "@paperclipai/db";
import { cardRightsService } from "./card-rights.js";
import { ownChatsService } from "./own-chats.js";
import type { Who } from "./rights.js";

// Which cards a person may see (phase 33). A card made in a chat carries that
// chat's words (the email it would send, the file it would remove), so it is
// shown to the people it concerns: an admin (who decides it from Needs you, card
// only, never the conversation), whoever may decide it, and whoever may open
// the chat it came from. Work that came from no chat (a scheduled run's
// deliverable) is the company's, as before.

type OutputRow = typeof tethrOutputs.$inferSelect;

/** Run sources that are a conversation in a chat. */
const CHAT_SOURCES = ["chat", "console"];

export function cardVisibilityService(db: Db) {
  const own = ownChatsService(db);
  const rights = cardRightsService(db);

  /** The chat each card came from, by card id; a card from no chat has no entry. */
  async function threadsOf(companyId: string, outputs: OutputRow[]): Promise<Map<string, string>> {
    const threads = new Map<string, string>();
    const runIds = new Set<string>();
    for (const output of outputs) {
      const named = (output.meta as { threadId?: unknown } | null)?.threadId;
      if (typeof named === "string" && named) threads.set(output.id, named);
      else if (output.routeRunId) runIds.add(output.routeRunId);
    }
    if (!runIds.size) return threads;
    const runs = await db
      .select({ id: tethrRouteRuns.id, threadId: tethrRouteRuns.threadId })
      .from(tethrRouteRuns)
      .where(and(eq(tethrRouteRuns.companyId, companyId), inArray(tethrRouteRuns.id, [...runIds]), inArray(tethrRouteRuns.invocationSource, CHAT_SOURCES)));
    const threadOfRun = new Map(runs.map((r) => [r.id, r.threadId ?? r.id]));
    for (const output of outputs) {
      const thread = output.routeRunId ? threadOfRun.get(output.routeRunId) : undefined;
      if (thread && !threads.has(output.id)) threads.set(output.id, thread);
    }
    return threads;
  }

  return {
    /** The cards this person may see. `who` null is an agent's key: only work that came from no chat. */
    async visibleTo(companyId: string, who: Who | null, outputs: OutputRow[]): Promise<OutputRow[]> {
      if (!outputs.length || who?.role === "admin") return outputs;
      const threads = await threadsOf(companyId, outputs);
      if (!who) return outputs.filter((o) => !threads.has(o.id));
      const [readable, views] = await Promise.all([own.readable(companyId, who, [...threads.values()]), rights.decideViews(companyId, who, outputs)]);
      return outputs.filter((o) => {
        const thread = threads.get(o.id);
        return !thread || readable.has(thread) || views.get(o.id)?.can === true;
      });
    },
  };
}
