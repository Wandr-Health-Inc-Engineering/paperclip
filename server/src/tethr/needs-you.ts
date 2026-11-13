import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrOutputs } from "@paperclipai/db";
import { openQuestions, type Question } from "./assistant/questions.js";
import { openChecklists, type Checklist } from "./assistant/checklists.js";
import * as chats from "./chats.js";
import { chatAccess, ownChatsService } from "./own-chats.js";
import type { Who } from "./rights.js";
import { AGENT_REPORT_SOURCE } from "./team-report.js";
import { teamService } from "./team.js";

// Phase 27: everything that waits on a person, as one list. Mark: "I don't feel
// the UI is really intuitive on knowing what is required of me." Three kinds:
// approvals (gated outputs), questions tethr or an agent asked as cards, and
// connections an agent can't run without (questions with a `connection`). The
// chat's pill, the Needs you page, the sidebar count and an agent's report card
// all read this, so they always agree.

const PENDING = ["gated", "changes_requested"];

type OutputRow = typeof tethrOutputs.$inferSelect;

export interface NeedsYou {
  approvals: Array<OutputRow & { from: string | null; threadId: string | null }>;
  questions: Array<Question & { from: string }>;
  connections: Array<Question & { from: string; access: boolean }>;
  /** Step-by-step jobs only a person can do outside tethr (set up a campaign, connect a tool). */
  checklists: Array<Checklist & { from: string }>;
  count: number;
}

type ChatWorld = Awaited<ReturnType<ReturnType<typeof ownChatsService>["world"]>>;

/**
 * Where a card came from, in a few words, for the person looking: the agent, or
 * the chat. A chat they can't open is named by whose it is, never by its title.
 */
function chatName(world: ChatWorld, viewer: Who, threadId: string): string {
  const access = chatAccess(world, viewer, threadId);
  if (access.kind === "agent") return `${access.agentTag}'s chat`;
  const whose = access.ownerMemberId ? world.names.get(access.ownerMemberId) : null;
  if (access.kind === "main") return access.read || !whose ? "your chat with tethr" : `${whose}'s chat with tethr`;
  const side = chats.listSideChats(world.companyId).find((c) => c.threadId === threadId);
  if (side && access.read) return `side chat "${side.title}"`;
  return whose && !access.read ? `a side chat of ${whose}'s` : "a side chat";
}

async function pendingOutputs(db: Db, companyId: string, agentIds?: string[]): Promise<OutputRow[]> {
  if (agentIds && !agentIds.length) return [];
  return db
    .select()
    .from(tethrOutputs)
    .where(and(eq(tethrOutputs.companyId, companyId), inArray(tethrOutputs.status, PENDING), ...(agentIds ? [inArray(tethrOutputs.agentId, agentIds)] : [])))
    .orderBy(desc(tethrOutputs.createdAt))
    .limit(100);
}

/** The chat an approval card can be talked about in: the one that asked for it. */
function threadOfOutput(output: OutputRow): string | null {
  const meta = (output.meta ?? {}) as Record<string, unknown>;
  return typeof meta.threadId === "string" ? meta.threadId : null;
}

/** Everything in the company that waits on a person, newest first, each named for the person looking. */
export async function needsYou(db: Db, companyId: string, viewer: Who): Promise<NeedsYou> {
  const agents = await teamService(db).list(companyId);
  const world = await ownChatsService(db).world(companyId);
  const outputs = await pendingOutputs(db, companyId);
  const open = [...openQuestions(companyId)].reverse().map((q) => ({ ...q, from: chatName(world, viewer, q.threadId) }));
  const approvals = outputs.map((o) => {
    const threadId = threadOfOutput(o);
    return { ...o, threadId, from: threadId ? chatName(world, viewer, threadId) : (agents.find((a) => a.agentId === o.agentId)?.tag ?? null) };
  });
  const questions = open.filter((q) => !q.connection);
  // A connection that works but isn't given to the agent asks for access, not a key.
  const { withAccess } = await import("./team-needs.js");
  const connections = await withAccess(db, companyId, open.filter((q) => !!q.connection));
  const checklists = [...openChecklists(companyId)].reverse().map((c) => ({ ...c, from: chatName(world, viewer, c.threadId) }));
  return { approvals, questions, connections, checklists, count: approvals.length + questions.length + connections.length + checklists.length };
}

/** For a chat's turns: what each agent's newest report card should show as waiting on the person. */
export async function needsYouOnReportCards(
  db: Db,
  companyId: string,
  runs: Array<{ id: string; sourceKey: string | null; agentId: string | null }>,
): Promise<Map<string, { approvals: OutputRow[]; questions: Question[]; checklists: Checklist[] }>> {
  const byCard = new Map<string, { approvals: OutputRow[]; questions: Question[]; checklists: Checklist[] }>();
  // Runs come oldest first: the last card of each agent wins.
  const newest = new Map<string, string>();
  for (const run of runs) if (run.sourceKey === AGENT_REPORT_SOURCE && run.agentId) newest.set(run.agentId, run.id);
  if (!newest.size) return byCard;
  const agents = await teamService(db).list(companyId);
  for (const [agentId, cardId] of newest) {
    const agent = agents.find((a) => a.agentId === agentId);
    if (!agent) continue;
    const group = [agent, ...agents.filter((a) => a.leadTag === agent.tag)];
    const approvals = await pendingOutputs(db, companyId, group.map((a) => a.agentId));
    const questions = group.flatMap((a) => openQuestions(companyId, { agentTag: a.tag }));
    const checklists = group.flatMap((a) => openChecklists(companyId, { agentTag: a.tag }));
    if (approvals.length || questions.length || checklists.length) byCard.set(cardId, { approvals, questions, checklists });
  }
  return byCard;
}

/**
 * For a chat's turns: an agent that was just approved from one of them and is
 * waiting on a connection shows that card under the turn that proposed it, so
 * approving it leads straight to the fix. Once the agent has a report card in
 * this chat, the card rides there instead (needsYouOnReportCards).
 */
export async function connectionCardsOnCreationTurns(
  db: Db,
  companyId: string,
  runs: Array<{ id: string; sourceKey: string | null; agentId: string | null }>,
  outputs: Array<{ routeRunId: string | null; kind: string; status: string; meta: unknown }>,
): Promise<Map<string, Question[]>> {
  const byRun = new Map<string, Question[]>();
  const created = outputs.filter((o) => o.kind === "team_agent" && o.status === "published" && o.routeRunId);
  if (!created.length) return byRun;
  const agents = await teamService(db).list(companyId);
  const reported = new Set(runs.filter((r) => r.sourceKey === AGENT_REPORT_SOURCE && r.agentId).map((r) => r.agentId));
  for (const output of created) {
    const spec = ((output.meta ?? {}) as { spec?: { tag?: unknown } }).spec;
    const agent = agents.find((a) => a.tag === spec?.tag);
    if (!agent || reported.has(agent.agentId)) continue;
    const cards = openQuestions(companyId, { agentTag: agent.tag }).filter((q) => q.connection);
    if (cards.length) byRun.set(output.routeRunId!, [...(byRun.get(output.routeRunId!) ?? []), ...cards]);
  }
  return byRun;
}
