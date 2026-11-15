import { and, desc, eq, gte, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { Db, TethrRouteHop } from "@paperclipai/db";
import { approvals, tethrOutputs, tethrRouteRuns } from "@paperclipai/db";
import { isTethrPersonTurn } from "@paperclipai/shared";
import { agentNodeId, connectionNodeId, stationNodeId, TETHR_NODE, type ActivityEvent, type ActivityTone } from "@paperclipai/shared/tethr-activity";
import { checklistStore, type Checklist } from "../assistant/checklists.js";
import { questionStore, type Question } from "../assistant/questions.js";
import { STUDY_TURN_SOURCE } from "../assistant/runner.js";
import { recentChanges, type Change } from "../facts/changes.js";
import { listStudies, type Study } from "../learn/studies.js";
import { AGENT_JOINED_SOURCE, AGENT_REPORT_SOURCE, readReportHeadline } from "../team-report.js";
import { nameOf, nodeOf, personName, personNode, type Actor, type Cast } from "./cast.js";
import { classifyHop } from "./classify.js";

// The live team map's events (phase 30b): what happened, one event per real
// thing, each as one plain sentence built here. Sources: chat, agent and task
// turns (tethr_route_runs) and their tool steps, the change feed, approval
// cards made and decided, questions and checklists, agent reports, studies and
// holds.
//
// Names only. A turn's request and answer, a tool's input and a card's title
// are never read into an event: of a request only its opening line is read,
// and only to tell a task from a roll-up or a check-in.

const ACTIVE_RUN = ["queued", "running"];
/** The most rows read from each source for one request. */
const ROWS_READ = 240;
/** A long turn shows its latest steps; the rest are in its chat. */
const STEPS_PER_RUN = 12;
/** A report this soon after its turn ended stands for that ending. */
const REPORT_FOLLOWS_MS = 90_000;

type Draft = Omit<ActivityEvent, "at"> & { at: Date };

interface RunRow {
  id: string;
  threadId: string | null;
  sourceKey: string | null;
  status: string;
  agentId: string | null;
  createdAt: Date;
  updatedAt: Date;
  requestedByUserId: string | null;
  llmProvider: string | null;
  hops: TethrRouteHop[];
  /** The request's first characters: enough to tell what kind of turn tethr started. */
  opening: string;
  budgetStop: boolean;
}

function readRuns(db: Db, companyId: string, since: Date): Promise<RunRow[]> {
  return db
    .select({
      id: tethrRouteRuns.id,
      threadId: tethrRouteRuns.threadId,
      sourceKey: tethrRouteRuns.sourceKey,
      status: tethrRouteRuns.status,
      agentId: tethrRouteRuns.agentId,
      createdAt: tethrRouteRuns.createdAt,
      updatedAt: tethrRouteRuns.updatedAt,
      requestedByUserId: tethrRouteRuns.requestedByUserId,
      llmProvider: tethrRouteRuns.llmProvider,
      hops: tethrRouteRuns.hops,
      opening: sql<string>`left(${tethrRouteRuns.requestText}, 120)`,
      budgetStop: sql<boolean>`coalesce(${tethrRouteRuns.error} like 'Budget:%', false)`,
    })
    .from(tethrRouteRuns)
    .where(
      and(
        eq(tethrRouteRuns.companyId, companyId),
        eq(tethrRouteRuns.invocationSource, "chat"),
        or(gte(tethrRouteRuns.createdAt, since), gte(tethrRouteRuns.updatedAt, since), inArray(tethrRouteRuns.status, ACTIVE_RUN)),
      ),
    )
    .orderBy(desc(tethrRouteRuns.createdAt))
    .limit(ROWS_READ);
}

interface CardRow {
  id: string;
  agentId: string;
  kind: string;
  sensitivity: string;
  routeRunId: string | null;
  createdAt: Date;
  threadId: string | null;
  connector: string | null;
  closedBy: string | null;
  decision: string | null;
  decidedBy: string | null;
  decidedAt: Date | null;
}

/** Approval cards made or decided since: every output that was ever gated, with how it was decided. */
function readCards(db: Db, companyId: string, since: Date): Promise<CardRow[]> {
  return db
    .select({
      id: tethrOutputs.id,
      agentId: tethrOutputs.agentId,
      kind: tethrOutputs.kind,
      sensitivity: tethrOutputs.sensitivity,
      routeRunId: tethrOutputs.routeRunId,
      createdAt: tethrOutputs.createdAt,
      threadId: sql<string | null>`${tethrOutputs.meta}->>'threadId'`,
      connector: sql<string | null>`${tethrOutputs.meta}->>'connector'`,
      closedBy: sql<string | null>`${tethrOutputs.meta}->'closedBy'->>'via'`,
      decision: approvals.status,
      decidedBy: approvals.decidedByUserId,
      decidedAt: approvals.decidedAt,
    })
    .from(tethrOutputs)
    .innerJoin(approvals, eq(approvals.id, tethrOutputs.approvalId))
    .where(and(eq(tethrOutputs.companyId, companyId), isNotNull(tethrOutputs.approvalId), or(gte(tethrOutputs.createdAt, since), gte(approvals.decidedAt, since))))
    .orderBy(desc(tethrOutputs.createdAt))
    .limit(ROWS_READ);
}

// ---- turns --------------------------------------------------------------------------

type Opening = { kind: "task" | "rollup" | "nudge" | "checkin" | "review" | "other"; identifier: string | null };

/** What kind of turn tethr started, from its opening line (team-spec.ts, team-brain.ts). */
export function readOpening(opening: string): Opening {
  const line = opening.split("\n")[0] ?? "";
  const task = /^(Task|Roll-up)(?: ([A-Z][A-Z0-9]{0,9}-\d+))?:/.exec(line);
  if (task) return { kind: task[1] === "Task" ? "task" : "rollup", identifier: task[2] ?? null };
  if (line.startsWith("Report from @")) return { kind: "nudge", identifier: null };
  if (line.startsWith("Check-in:")) return { kind: "checkin", identifier: null };
  if (line === "Daily review") return { kind: "review", identifier: null };
  return { kind: "other", identifier: null };
}

/** A person's turn: a message they typed, or a card they answered. */
const fromPerson = (run: RunRow) => isTethrPersonTurn(run.sourceKey);
/** A turn of the conversation: a person's, or one tethr started. Cards and study steps aren't. */
const isTurn = (run: RunRow) => fromPerson(run) || run.sourceKey === "chat-system";
const hasSteps = (run: RunRow) => isTurn(run) || run.sourceKey === STUDY_TURN_SOURCE;
const ended = (run: RunRow) => !ACTIVE_RUN.includes(run.status);

function turnBase(cast: Cast, run: RunRow) {
  const actor = cast.agentByThread(run.threadId);
  const person = fromPerson(run) ? cast.personOfUser(run.requestedByUserId) : null;
  return { actor, person, who: nameOf(actor), me: nodeOf(actor), link: { runId: run.id, ...(run.threadId ? { threadId: run.threadId } : {}) } };
}

function startedText(cast: Cast, run: RunRow): string {
  const { actor, person, who } = turnBase(cast, run);
  if (fromPerson(run)) return person ? `${who} started on a message from ${person.name}` : `${who} started on a message`;
  const opening = readOpening(run.opening);
  if (opening.kind === "task") return `${who} started ${opening.identifier ?? "a task"}`;
  if (opening.kind === "rollup") return `${who} started rolling up its team's work`;
  if (opening.kind === "nudge") return `${who} started on a report from its team`;
  if (opening.kind === "checkin") return `${who} started a check-in on the team's reports`;
  if (opening.kind === "review") return `${who} started its daily review`;
  return actor ? `${who} started a follow-up` : `${who} started a turn on its own`;
}

/** Who set a turn going: the person who wrote, else its lead or tethr (a turn tethr started in its own chat: itself). */
function starterOf(cast: Cast, run: RunRow): string {
  const { actor, person, me } = turnBase(cast, run);
  if (fromPerson(run)) return personNode(person);
  if (!actor) return me;
  const lead = cast.agentByTag(actor.leadTag);
  return lead ? agentNodeId(lead.tag) : TETHR_NODE;
}

function turnStarted(cast: Cast, run: RunRow): Draft {
  const { me, link } = turnBase(cast, run);
  return { id: `turn.started:${run.id}`, at: run.createdAt, kind: "turn.started", from: starterOf(cast, run), to: me, tone: "working", text: startedText(cast, run), ...link };
}

function turnEnded(cast: Cast, run: RunRow): Draft {
  const { person, who, me, link } = turnBase(cast, run);
  const base = { id: `turn.ended:${run.id}`, at: run.updatedAt, kind: "turn.ended" as const, from: me, to: me, ...link };
  if (run.status === "failed") return { ...base, tone: "bad", text: run.budgetStop ? `${who} was stopped by its budget` : `${who}'s turn failed` };
  if (run.status === "stopped") return { ...base, tone: "neutral", text: `${who}'s turn was stopped` };
  if (fromPerson(run)) return { ...base, to: personNode(person), tone: "ok", text: person ? `${who} answered ${person.name}` : `${who} finished its answer` };
  return { ...base, tone: "ok", text: `${who} finished its turn` };
}

/** A turn that never ran because agents are paused: one event, not a start and an end. */
const skipped = (run: RunRow) => run.llmProvider === "throttle";

function turnEvents(cast: Cast, run: RunRow, reportedAt: Map<string, Date[]>): Draft[] {
  if (!isTurn(run)) return [];
  const { who, me, link } = turnBase(cast, run);
  if (skipped(run)) return [{ id: `turn.ended:${run.id}`, at: run.updatedAt, kind: "turn.ended", from: me, to: me, tone: "neutral", text: `${who} skipped a turn: it's paused`, ...link }];
  const events = [turnStarted(cast, run)];
  if (!ended(run)) return events;
  // A task turn's report says how it ended; the two aren't told twice.
  const reports = run.agentId && run.sourceKey === "chat-system" ? (reportedAt.get(run.agentId) ?? []) : [];
  const reported = reports.some((at) => at.getTime() >= run.updatedAt.getTime() - 5_000 && at.getTime() <= run.updatedAt.getTime() + REPORT_FOLLOWS_MS);
  return reported ? events : [...events, turnEnded(cast, run)];
}

// ---- reports, holds, joins (cards in a chat) ------------------------------------------

function reportEvent(cast: Cast, run: RunRow): Draft | null {
  const agent = cast.agentById(run.agentId);
  if (!agent) return null;
  const lead = cast.agentByThread(run.threadId);
  const to = lead && lead.agentId !== agent.agentId ? lead : null;
  const { outcome, identifier } = readReportHeadline(run.opening);
  const base = { id: `report:${run.id}`, at: run.createdAt, from: agentNodeId(agent.tag), to: nodeOf(to), runId: run.id, ...(run.threadId ? { threadId: run.threadId } : {}) };
  const reader = nameOf(to);
  const report = (tone: ActivityTone, text: string): Draft => ({ ...base, kind: "report", tone, text });
  const hold = (text: string): Draft => ({ ...base, kind: "hold", to: base.from, tone: "bad", text });
  switch (outcome) {
    case "done":
      return report("ok", `${agent.tag} reported back to ${reader}${identifier ? `: ${identifier} is done` : ""}`);
    case "update":
      return report("ok", `${agent.tag} sent ${reader} an update`);
    case "waiting":
      return report("waiting", `${agent.tag} told ${reader} it needs an approval to finish${identifier ? ` ${identifier}` : ""}`);
    case "held":
      return hold(`${agent.tag} is waiting on a connection`);
    case "capped":
      return hold(`${agent.tag} reached its daily limit`);
    case "skipped":
      return report("neutral", `${agent.tag} skipped ${identifier ?? "a task"}: agents are paused`);
    default:
      return report("bad", `${agent.tag} told ${reader} it couldn't finish${identifier ? ` ${identifier}` : " its task"}`);
  }
}

function joinedEvent(cast: Cast, run: RunRow): Draft | null {
  const agent = cast.agentById(run.agentId);
  if (!agent) return null;
  const lead = cast.agentByTag(agent.leadTag);
  return {
    id: `joined:${run.id}`,
    at: run.createdAt,
    kind: "joined",
    from: nodeOf(lead),
    to: agentNodeId(agent.tag),
    tone: "ok",
    text: lead ? `${agent.tag} joined ${lead.tag}'s team` : `${agent.tag} joined the team`,
    runId: run.id,
    ...(run.threadId ? { threadId: run.threadId } : {}),
  };
}

// ---- steps --------------------------------------------------------------------------

interface Step {
  runId: string;
  /** The tool's own name, without its server. */
  tool: string;
  blocked: boolean;
  at: Date;
  event: Draft;
}

const bareTool = (tool: string) => tool.replace(/^mcp__.+?__/, "");

function stepTone(status: TethrRouteHop["status"]): ActivityTone {
  if (status === "failed" || status === "blocked") return "bad";
  return status === "running" ? "working" : "neutral";
}

function stepsOf(cast: Cast, run: RunRow): Step[] {
  if (!hasSteps(run)) return [];
  const { who, me, link } = turnBase(cast, run);
  return run.hops
    .map((hop, index) => ({ hop, index }))
    .filter(({ hop }) => hop.layer === "tool" && !!hop.tool)
    .slice(-STEPS_PER_RUN)
    .map(({ hop, index }): Step => {
      const sorted = classifyHop(hop);
      const at = new Date(hop.at);
      return {
        runId: run.id,
        tool: bareTool(hop.tool!),
        blocked: hop.status === "blocked",
        at,
        event: { id: `step:${run.id}:${hop.toolUseId ?? index}`, at, kind: "step", from: me, to: stationNodeId(sorted.station), tone: stepTone(hop.status), text: `${who} ${sorted.phrase}`, ...link },
      };
    })
    .filter((step) => !Number.isNaN(step.at.getTime()));
}

/** The tools a change of each kind is made with, when the change doesn't name its tool. */
const CHANGE_TOOLS: Record<string, string[]> = {
  budget: ["set_budget"],
  decision: ["record_decision"],
  goal: ["save_metric"],
  agent: ["update_agent", "create_agent"],
  setting: ["update_agent"],
};
const ASKING_TOOLS = ["ask", "need_connection"];

/**
 * One event per real thing: a step that became a change, an approval card, a
 * question or a checklist is told by that event, not twice. Each of those
 * claims one step of its own turn.
 */
function unclaimedSteps(steps: Step[], changes: Change[], cards: CardRow[], questions: Question[], checklists: Checklist[]): Step[] {
  const claimed = new Set<Step>();
  const claim = (runId: string | null | undefined, fits: (step: Step) => boolean) => {
    if (!runId) return;
    const step = steps.find((s) => s.runId === runId && !claimed.has(s) && fits(s));
    if (step) claimed.add(step);
  };
  for (const change of changes) {
    const named = (change.meta as { tool?: unknown } | null)?.tool;
    const tools = typeof named === "string" ? [bareTool(named)] : (CHANGE_TOOLS[change.kind] ?? []);
    claim(change.runId, (s) => tools.includes(s.tool));
  }
  for (const card of cards) claim(card.routeRunId, (s) => s.blocked);
  for (const question of questions) claim(question.runId, (s) => ASKING_TOOLS.includes(s.tool));
  for (const checklist of checklists) claim(checklist.runId, (s) => s.tool === "checklist");
  return steps.filter((s) => !claimed.has(s));
}

// ---- the change feed ------------------------------------------------------------------

function changeActor(cast: Cast, change: Change): string {
  if (change.actorKind === "person") return personNode(cast.personByName(change.actor));
  return nodeOf(change.actorKind === "agent" ? cast.agentByTag(change.actor) : null);
}

function changeTarget(cast: Cast, change: Change, from: string): string {
  if (change.connector) return connectionNodeId(change.connector);
  const about = cast.agentByTag((change.meta as { agentTag?: unknown } | null)?.agentTag as string | undefined);
  if (about) return agentNodeId(about.tag);
  return change.kind === "goal" ? stationNodeId("goals") : from;
}

/**
 * A change made through a connector outside tethr (mail, a calendar, files, payments). The gate logs those by
 * their MCP tool name ("mcp__claude_ai_Gmail__send_message"); tethr's own tools (Google Ads) by their bare name.
 */
const outsideAction = (change: Change): boolean => {
  if (change.kind !== "action" && change.kind !== "spend") return false;
  const tool = (change.meta as { tool?: unknown } | null)?.tool;
  return typeof tool === "string" && tool.startsWith("mcp__") && !tool.startsWith("mcp__tethr__");
};

/**
 * What a change says on the map. A decision and an action in an outside
 * connector are told by their kind only (security audit C5): the words of a
 * decision, a subject line or a file name never reach the map.
 */
function changeText(change: Change): string {
  if (change.kind === "decision") return "recorded a decision from a person's message";
  if (outsideAction(change)) return `made ${change.kind === "spend" ? "a spending change" : "a change"} in ${change.connector ?? "a connected tool"}`;
  return change.summary;
}

function changeEvent(cast: Cast, change: Change): Draft {
  const from = changeActor(cast, change);
  const approved = change.how === "approved" ? `, approved by ${change.approvedBy ?? "a person"}` : "";
  return {
    id: `change:${change.id}`,
    at: change.at,
    kind: "change",
    from,
    to: changeTarget(cast, change, from),
    tone: "ok",
    text: `${change.actor} ${changeText(change)}${approved}`,
    ...(change.runId ? { runId: change.runId } : {}),
    ...(change.threadId ? { threadId: change.threadId } : {}),
  };
}

// ---- approval cards -------------------------------------------------------------------

const CARD_WORDS: Record<string, string> = {
  team_agent: "a new agent",
  agent_proposal: "a new agent",
  team_change: "a change to an agent",
  org_change: "a change to the team",
  budget_change: "a budget",
  drive_change: "archiving files",
  skill_change: "a skill",
  memory_change: "a change to memory",
};
const ACTION_WORDS: Record<string, string> = { spend: "spending", public: "a message to someone outside", destructive: "a deletion", medical: "a medical item" };

/** What a card asks for, by its kind (never its title, which can quote what would be sent). */
function cardWords(card: CardRow): string {
  if (CARD_WORDS[card.kind]) return CARD_WORDS[card.kind]!;
  if (card.kind !== "external_action") return "a draft";
  return `${ACTION_WORDS[card.sensitivity] ?? "an action"}${card.connector ? ` in ${card.connector}` : ""}`;
}

function cardMade(cast: Cast, card: CardRow): Draft {
  const asker = cast.agentById(card.agentId);
  const person = cast.ownerOf(asker);
  return {
    id: `card.made:${card.id}`,
    at: card.createdAt,
    kind: "card.made",
    from: nodeOf(asker),
    to: personNode(person),
    tone: "waiting",
    text: `${nameOf(asker)} asked ${personName(person)} to approve ${cardWords(card)}`,
    cardId: card.id,
    ...(card.routeRunId ? { runId: card.routeRunId } : {}),
    ...(card.threadId ? { threadId: card.threadId } : {}),
  };
}

/** "auto:@tag": the agent's own automatic approval. Nobody was asked, so only the outcome is told. */
const decidedOnItsOwn = (card: CardRow) => !!card.decidedBy?.startsWith("auto:");

function cardDecided(cast: Cast, card: CardRow): Draft | null {
  if (!card.decidedAt || !card.decidedBy || !card.decision || card.decision === "pending") return null;
  const asker = cast.agentById(card.agentId);
  const who = nameOf(asker);
  const base = { id: `card.decided:${card.id}`, at: card.decidedAt, kind: "card.decided" as const, to: nodeOf(asker), cardId: card.id, ...(card.threadId ? { threadId: card.threadId } : {}) };
  if (decidedOnItsOwn(card)) return { ...base, from: base.to, tone: "ok", text: `${who}'s request for ${cardWords(card)} was approved on its own` };
  const person = cast.personOfUser(card.decidedBy);
  const name = personName(person);
  const from = personNode(person);
  if (card.decision === "approved") return { ...base, from, tone: "ok", text: `${name} approved ${who}'s request for ${cardWords(card)}` };
  if (card.decision === "revision_requested") return { ...base, from, tone: "neutral", text: `${name} asked ${who} for changes` };
  return { ...base, from, tone: "neutral", text: card.closedBy === "comment" ? `${name} answered ${who}'s request with a comment` : `${name} turned down ${who}'s request for ${cardWords(card)}` };
}

// ---- questions and checklists ---------------------------------------------------------

const linkOf = (item: { runId: string | null; threadId: string }) => ({ threadId: item.threadId, ...(item.runId ? { runId: item.runId } : {}) });

const CONNECTION_ANSWER_WORDS: Record<string, (who: string, key: string) => string> = {
  connected: (who, key) => `connected ${key} for ${who}`,
  without: (who, key) => `told ${who} to carry on without ${key}`,
  grant: (who, key) => `gave ${who} access to ${key}`,
  grant_auto: (who, key) => `gave ${who} access to ${key}`,
};

function questionEvents(cast: Cast, q: Question): Draft[] {
  const asker = cast.agentByTag(q.agentTag);
  const who = nameOf(asker);
  const person = cast.ownerOf(asker);
  const key = q.connection?.key;
  const asked: Draft = {
    id: `question.asked:${q.id}`,
    at: new Date(q.askedAt),
    kind: "question.asked",
    from: nodeOf(asker),
    to: personNode(person),
    tone: key ? "bad" : "waiting",
    text: key ? `${who} can't run until ${key} is connected` : `${who} asked ${personName(person)} a question`,
    ...linkOf(q),
  };
  if (!q.answer) return [asked];
  const answerer = cast.personOfUser(q.answer.by);
  const name = personName(answerer);
  const connectionWords = key ? CONNECTION_ANSWER_WORDS[q.answer.choice ?? ""]?.(who, key) : undefined;
  const answered: Draft = {
    id: `question.answered:${q.id}`,
    at: new Date(q.answer.at),
    kind: "question.answered",
    from: personNode(answerer),
    to: nodeOf(asker),
    tone: "ok",
    text: connectionWords ? `${name} ${connectionWords}` : `${name} answered ${who}'s question`,
    ...linkOf(q),
  };
  return [asked, answered];
}

function checklistEvents(cast: Cast, list: Checklist): Draft[] {
  const maker = cast.agentByTag(list.agentTag);
  const who = nameOf(maker);
  const person = cast.ownerOf(maker);
  const base = { from: nodeOf(maker), to: personNode(person), ...linkOf(list) };
  const made: Draft = { ...base, id: `checklist.made:${list.id}`, at: new Date(list.createdAt), kind: "checklist.made", tone: "waiting", text: `${who} gave ${personName(person)} a checklist` };
  if (list.status !== "done" || !list.doneAt) return [made];
  return [made, { ...base, from: base.to, to: base.from, id: `checklist.done:${list.id}`, at: new Date(list.doneAt), kind: "checklist.done", tone: "ok", text: `${personName(person)} finished ${who}'s checklist` }];
}

// ---- studies --------------------------------------------------------------------------

const STUDY_WORDS: Record<NonNullable<Study["kind"]>, string> = { learn: "a study", review: "a review of the skills", tidy: "tidying memory", fit: "matching skills to agents" };

function studyEvents(cast: Cast, study: Study, learner: NonNullable<Actor>): Draft[] {
  const me = agentNodeId(learner.tag);
  const what = STUDY_WORDS[study.kind ?? "learn"];
  const link = { threadId: learner.threadId, ...(study.cardRunId ? { runId: study.cardRunId } : {}) };
  const asker = study.by === learner.tag ? me : study.by === "@tethr" ? TETHR_NODE : personNode(cast.personByName(study.by));
  const started: Draft = { id: `study.started:${study.id}`, at: new Date(study.startedAt), kind: "study.started", from: asker, to: me, tone: "working", text: `${learner.tag} started ${what}`, ...link };
  if (!study.finishedAt) return [started];
  const saved = study.skills.filter((s) => s.status === "applied").length;
  const base = { id: `study.ended:${study.id}`, at: new Date(study.finishedAt), kind: "study.ended" as const, from: me, to: me, ...link };
  if (study.status === "failed") return [started, { ...base, tone: "bad", text: `${learner.tag} couldn't finish ${what}` }];
  if (study.status === "stopped") return [started, { ...base, tone: "neutral", text: `${learner.tag} was stopped before it finished ${what}` }];
  const outcome = saved ? `saved ${saved === 1 ? "a skill" : `${saved} skills`}` : "changed nothing";
  // What it learned goes to tethr: the pulse back.
  return [started, { ...base, to: saved ? TETHR_NODE : me, tone: "ok", text: `${learner.tag} finished ${what} and ${outcome}` }];
}

// ---- together -------------------------------------------------------------------------

/** Everything that happened since `since`, newest first. */
export async function gatherEvents(db: Db, cast: Cast, since: Date): Promise<ActivityEvent[]> {
  const { companyId } = cast;
  const [runs, changes, cards] = await Promise.all([readRuns(db, companyId, since), recentChanges(db, companyId, { since, limit: ROWS_READ }), readCards(db, companyId, since)]);
  const questions = questionStore.get(companyId).questions ?? [];
  const checklists = checklistStore.get(companyId).checklists ?? [];
  const reports = runs.filter((run) => run.sourceKey === AGENT_REPORT_SOURCE);
  const reportedAt = new Map<string, Date[]>();
  for (const report of reports) if (report.agentId) reportedAt.set(report.agentId, [...(reportedAt.get(report.agentId) ?? []), report.createdAt]);
  const decidedCards = new Set(cards.filter((c) => c.decidedAt).map((c) => c.id));
  // A decided card is told once: by the card, not again by the change feed's record of the decision.
  const told = changes.filter((c) => !(c.kind === "approval" && decidedCards.has(String((c.meta as { outputId?: unknown } | null)?.outputId ?? ""))));
  const learner = cast.roster.find((a) => a.sandbox) ?? null;
  const steps = unclaimedSteps(runs.flatMap((run) => stepsOf(cast, run)), changes, cards, questions, checklists);
  const drafts: Array<Draft | null> = [
    ...runs.flatMap((run) => turnEvents(cast, run, reportedAt)),
    ...reports.map((run) => reportEvent(cast, run)),
    ...runs.filter((run) => run.sourceKey === AGENT_JOINED_SOURCE).map((run) => joinedEvent(cast, run)),
    ...steps.map((step) => step.event),
    ...told.map((change) => changeEvent(cast, change)),
    ...cards.flatMap((card) => (decidedOnItsOwn(card) ? [cardDecided(cast, card)] : [cardMade(cast, card), cardDecided(cast, card)])),
    ...questions.flatMap((q) => questionEvents(cast, q)),
    ...checklists.flatMap((list) => checklistEvents(cast, list)),
    ...(learner ? listStudies(companyId).flatMap((study) => studyEvents(cast, study, learner)) : []),
  ];
  return drafts
    .filter((d): d is Draft => !!d && !Number.isNaN(d.at.getTime()) && d.at >= since)
    .sort((a, b) => b.at.getTime() - a.at.getTime() || a.id.localeCompare(b.id))
    .map((d) => ({ ...d, at: d.at.toISOString() }));
}
