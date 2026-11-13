import type { Db } from "@paperclipai/db";
import { ownChatsService } from "../own-chats.js";
import type { Who } from "../rights.js";
import { teamService } from "../team.js";
import { agentSource, personSource, TETHR_SOURCE } from "./indexer.js";

// Whose past conversations a search may read (phase 33). The index files each
// chat under a source: an agent's chats under the agent's, a person's own chats
// under that person's, and the first admin's and tethr's own under "tethr" (as
// everything was before chats had owners). A search reads only the sources of
// chats the person may open; null means every source, which is what a team of
// one has always had.

/** The sources this person's search may read, or null for all of them. */
export async function recallSourcesFor(db: Db, companyId: string, who: Who): Promise<string[] | null> {
  const world = await ownChatsService(db).world(companyId);
  const admin = who.role === "admin";
  const first = admin && (!who.memberId || who.memberId === world.firstAdminId);
  // One person on the team: every chat is theirs.
  if (first && world.names.size <= 1) return null;
  const roster = await teamService(db).list(companyId);
  const agents = roster.filter((a) => admin || (!!who.memberId && a.owner?.memberId === who.memberId)).map((a) => agentSource(a.tag));
  const own = first ? [TETHR_SOURCE] : who.memberId ? [personSource(who.memberId)] : [];
  return [...own, ...agents];
}
