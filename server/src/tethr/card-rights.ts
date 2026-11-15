import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrMembers, tethrOutputs, tethrRouteRuns } from "@paperclipai/db";
import { openQuestions } from "./assistant/questions.js";
import { ownChatsService } from "./own-chats.js";
import { askPerson, canAnswer, canDecideCard, cardDeciders, cardPerson, isYours, type AskFacts, type CardFacts, type Who } from "./rights.js";
import { teamService, type TeamAgent } from "./team.js";

// Who may decide a card, answer a question or tick a checklist (phase 31): the
// facts rights.ts needs, gathered from tethr's records. A card belongs to the
// agent that asked (its person may decide it) and to the person whose message
// it came from; a money card also says whether its amount sat inside the
// connection's approved budget when the gate held it. Phase 33: a turn tethr
// started in a person's own chat is put to that chat's owner, like a message
// of theirs.

type OutputRow = typeof tethrOutputs.$inferSelect;

/** What the app is told about a card for the person looking at it. */
export interface DecideView {
  /** May this person approve, reject or comment on it? */
  can: boolean;
  /** Who it waits on, by name, when it isn't them ("Waiting on …"). */
  waitingOn: string | null;
}

/** A card's view, plus whether it is the person's own to look after (phase 33's "yours"):
 * put to them, or to the admins as a group, not only something an admin may decide. */
interface OwnView extends DecideView {
  yours: boolean;
}

const NOT_MINE: OwnView = { can: false, waitingOn: "an admin", yours: false };

/** What the app is told about one card: may they decide it, and is it theirs. */
const told = ({ yours, ...decide }: OwnView): { decide: DecideView; yours: boolean } => ({ decide, yours });

/**
 * A reviewer as recorded ("Sam (Slack)", "auto:@ads") can be shown; a sign-in's
 * own id never leaves the server (security audit 2026-11-13, A8). The name of
 * who decided is on the card already (meta.decidedBy).
 */
export function shownReviewer(reviewer: unknown): string | null {
  return typeof reviewer === "string" && (/^.{1,80} \(Slack\)$/.test(reviewer) || reviewer.startsWith("auto:")) ? reviewer : null;
}

/** A card as the app gets it: the reviewer fields its meta keeps, without sign-in ids. */
export function withoutSignIns<T extends { id: string }>(output: T): T {
  const meta = (output as { meta?: unknown }).meta;
  if (!meta || typeof meta !== "object") return output;
  const m = meta as { grant?: Record<string, unknown>; closedBy?: Record<string, unknown> };
  if (!m.grant?.approvedBy && !m.closedBy?.by) return output;
  return {
    ...output,
    meta: {
      ...m,
      ...(m.grant ? { grant: { ...m.grant, approvedBy: shownReviewer(m.grant.approvedBy) } } : {}),
      ...(m.closedBy ? { closedBy: { ...m.closedBy, by: shownReviewer(m.closedBy.by) } } : {}),
    },
  };
}

interface People {
  nameOf: (memberId: string | null) => string | null;
  firstAdmin: string | null;
  firstAdminId: string | null;
}

async function loadPeople(db: Db, companyId: string): Promise<People> {
  const rows = await db
    .select({ id: tethrMembers.id, name: tethrMembers.name, role: tethrMembers.role, status: tethrMembers.status, createdAt: tethrMembers.createdAt })
    .from(tethrMembers)
    .where(eq(tethrMembers.companyId, companyId));
  const active = rows.filter((r) => r.status === "active").sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const first = active.find((r) => r.role === "admin") ?? null;
  return {
    nameOf: (memberId) => (memberId ? (active.find((r) => r.id === memberId)?.name ?? null) : null),
    firstAdmin: first?.name ?? null,
    firstAdminId: first?.id ?? null,
  };
}

/** Who each turn, and each chat a card names, is put to. */
interface PutTo {
  /** By run id: the person whose message it was, else the owner of the chat tethr started it in. */
  byRun: Map<string, string>;
  /** By chat: its owner, for a question or a checklist that names no turn. */
  byChat: Map<string, string>;
}

async function putTo(db: Db, companyId: string, runIds: Array<string | null>, threadIds: Array<string | null | undefined>): Promise<PutTo> {
  const ids = [...new Set(runIds.filter((id): id is string => !!id))];
  const rows = ids.length
    ? await db
        .select({ id: tethrRouteRuns.id, memberId: tethrRouteRuns.requestedByMemberId, threadId: tethrRouteRuns.threadId })
        .from(tethrRouteRuns)
        .where(and(eq(tethrRouteRuns.companyId, companyId), inArray(tethrRouteRuns.id, ids)))
    : [];
  const chats = [...rows.filter((r) => !r.memberId).map((r) => r.threadId ?? r.id), ...threadIds.filter((id): id is string => !!id)];
  const byChat = chats.length ? await ownChatsService(db).ownersOf(companyId, chats) : new Map<string, string>();
  const byRun = new Map<string, string>();
  for (const r of rows) {
    const person = r.memberId ?? byChat.get(r.threadId ?? r.id);
    if (person) byRun.set(r.id, person);
  }
  return { byRun, byChat };
}

/** A money card says, when the gate made it, whether the amount was read and inside the approved budget. */
function withinBudgetOf(output: OutputRow): boolean | null {
  const spend = (output.meta as { spend?: { withinBudget?: unknown } } | null)?.spend;
  return typeof spend?.withinBudget === "boolean" ? spend.withinBudget : null;
}

/** A card that would act through a person's own connection says whose (written by the gate). */
function connectionOwnerOf(output: OutputRow): string | null {
  const owner = (output.meta as { connectionOwnerMemberId?: unknown } | null)?.connectionOwnerMemberId;
  return typeof owner === "string" && owner ? owner : null;
}

function factsOfOutput(output: OutputRow, roster: TeamAgent[], put: PutTo): CardFacts {
  const agent = roster.find((a) => a.agentId === output.agentId) ?? null;
  return {
    kind: output.kind,
    sensitivity: output.sensitivity,
    // tethr's own card through a person's connection (their mail in their own chat) is that person's to decide.
    ownerMemberId: agent?.owner?.memberId ?? connectionOwnerOf(output),
    askedByMemberId: output.routeRunId ? (put.byRun.get(output.routeRunId) ?? null) : null,
    withinBudget: withinBudgetOf(output),
  };
}

/** Whose turn it is on a card, by name: the agent's person, else the one who asked, else an admin. */
function waitingOnFor(facts: CardFacts, people: People): string {
  const deciders = cardDeciders(facts);
  const owner = deciders === "admin" ? null : people.nameOf(facts.ownerMemberId);
  const asker = deciders === "owner_or_asker" ? people.nameOf(facts.askedByMemberId) : null;
  return owner ?? asker ?? people.firstAdmin ?? "an admin";
}

function askWaitingOn(facts: AskFacts, people: People): string {
  return people.nameOf(facts.ownerMemberId) ?? people.nameOf(facts.askedByMemberId) ?? people.firstAdmin ?? "an admin";
}

/** A question or a checklist: which agent asked, in which turn, in which chat. */
export interface AskedItem {
  agentTag: string | null;
  runId: string | null;
  threadId?: string | null;
}

export function cardRightsService(db: Db) {
  const team = teamService(db);

  async function context(companyId: string, runIds: Array<string | null>, threadIds: Array<string | null | undefined> = []) {
    const [roster, people, put] = await Promise.all([team.list(companyId), loadPeople(db, companyId), putTo(db, companyId, runIds, threadIds)]);
    return { roster, people, put };
  }

  const contextOfAsks = (companyId: string, items: AskedItem[]) => context(companyId, items.map((i) => i.runId), items.map((i) => (i.agentTag ? null : i.threadId)));

  function askFacts(item: AskedItem, roster: TeamAgent[], put: PutTo): AskFacts {
    const agent = item.agentTag ? (roster.find((a) => a.tag === item.agentTag) ?? null) : null;
    const asked = (item.runId ? put.byRun.get(item.runId) : undefined) ?? (!agent && item.threadId ? put.byChat.get(item.threadId) : undefined);
    return { ownerMemberId: agent?.owner?.memberId ?? null, askedByMemberId: asked ?? null };
  }

  /**
   * A money card its agent's person would approve on the budget mark alone: that mark is
   * from when the card was made, so at the moment of approving it is checked again
   * (spend/approved.ts). Anything not freshly inside the budget is an admin's.
   */
  async function freshFacts(who: Who, output: OutputRow, facts: CardFacts): Promise<CardFacts> {
    if (who.role === "admin" || facts.sensitivity !== "spend" || cardDeciders(facts) !== "owner") return facts;
    const { insideBudgetNow } = await import("./spend/approved.js");
    return { ...facts, withinBudget: await insideBudgetNow(db, output).catch(() => false) };
  }

  /**
   * May this person decide each card, and if not, who is it waiting on? `deciding`:
   * they are approving it now, so a money card's budget is checked again first.
   */
  async function decideViews(companyId: string, who: Who, outputs: OutputRow[], opts: { deciding?: boolean } = {}): Promise<Map<string, OwnView>> {
    if (!outputs.length) return new Map();
    const { roster, people, put } = await context(companyId, outputs.map((o) => o.routeRunId));
    const views = await Promise.all(
      outputs.map(async (output): Promise<[string, OwnView]> => {
        const stored = factsOfOutput(output, roster, put);
        const facts = opts.deciding ? await freshFacts(who, output, stored) : stored;
        const allowed = canDecideCard(who, facts);
        return [output.id, { can: allowed, waitingOn: allowed ? null : waitingOnFor(facts, people), yours: isYours(who, allowed, cardPerson(facts), people.firstAdminId) }];
      }),
    );
    return new Map(views);
  }

  /** The same for questions and checklists, by their id. */
  async function answerViews(companyId: string, who: Who, items: Array<AskedItem & { id: string }>): Promise<Map<string, OwnView>> {
    if (!items.length) return new Map();
    const { roster, people, put } = await contextOfAsks(companyId, items);
    return new Map(
      items.map((item) => {
        const facts = askFacts(item, roster, put);
        const allowed = canAnswer(who, facts);
        return [item.id, { can: allowed, waitingOn: allowed ? null : askWaitingOn(facts, people), yours: isYours(who, allowed, askPerson(facts), people.firstAdminId) }];
      }),
    );
  }

  return {
    decideViews,
    answerViews,

    /** Who a card is put to besides the admins (its notification's recipient). */
    async cardPerson(companyId: string, output: OutputRow): Promise<string | null> {
      const { roster, put } = await context(companyId, [output.routeRunId]);
      return cardPerson(factsOfOutput(output, roster, put));
    },

    /** Who a question or a checklist is put to (null: the admins). */
    async askPerson(companyId: string, item: AskedItem): Promise<string | null> {
      const { roster, put } = await contextOfAsks(companyId, [item]);
      return askPerson(askFacts(item, roster, put));
    },

    /** The facts that decide who may answer one question or tick one checklist. */
    async askFactsFor(companyId: string, item: AskedItem): Promise<AskFacts> {
      const { roster, put } = await contextOfAsks(companyId, [item]);
      return askFacts(item, roster, put);
    },

    /** The open questions in a chat this person may answer: writing there answers those, and only those. */
    async answerable(companyId: string, who: Who, threadId: string): Promise<Set<string>> {
      const open = openQuestions(companyId, { threadId }).filter((q) => !q.connection);
      const views = await answerViews(companyId, who, open);
      return new Set(open.filter((q) => views.get(q.id)?.can).map((q) => q.id));
    },

    /**
     * Mark what the app shows with what the person looking may do: `card` adds
     * `decide` (and `yours`) to an approval card, `ask` to a question or a checklist.
     */
    async marker(companyId: string, who: Who, outputs: OutputRow[], asks: Array<AskedItem & { id: string }>) {
      const [decide, answer] = await Promise.all([decideViews(companyId, who, outputs), answerViews(companyId, who, asks)]);
      return {
        card: <T extends { id: string }>(output: T): T & { decide: DecideView; yours: boolean } => ({ ...withoutSignIns(output), ...told(decide.get(output.id) ?? NOT_MINE) }),
        ask: <T extends { id: string }>(item: T): T & { decide: DecideView; yours: boolean } => ({ ...item, ...told(answer.get(item.id) ?? NOT_MINE) }),
      };
    },
  };
}
