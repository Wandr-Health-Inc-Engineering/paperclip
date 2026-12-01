import type { Db } from "@paperclipai/db";
import type { AdapterExecutionContext } from "@paperclipai/adapter-utils";
import { answerQuestion, askQuestion, cardAgents, joinConnectionCard, openQuestions, QuestionInputError, QUESTION_LIMITS, type Question } from "./assistant/questions.js";
import { loginWords, notLoadedWords } from "./connections/loaded.js";
import { loadedOnLogin } from "./connections/loans.js";
import { logFailure } from "./best-effort.js";
import * as chats from "./chats.js";
import { findConnection } from "./connections.js";
import { DEFAULT_CONNECTOR_AUTONOMY } from "./integrations.js";
import { deliverAgentReport } from "./team-report.js";
import { teamService, type NeedCause, type TeamAgent, type UnmetNeed } from "./team.js";
import type { TaskService } from "./tasks.js";

// Phase 27: an agent whose job needs a connection that's missing waits, and
// spends nothing, until a person connects it or says to carry on without it
// (Mark: "ensure that it doesn't endlessly waste budget without using the actual
// connector it needs unless I explicitly tell it forget it").
//
// The check runs before any turn (team-run.ts). The person sees one card per
// missing connection, with the fix in place: a question card with a
// `connection` on it, in the chat of the agent whose need it is.

/** What a connection card asks. One per agent and connection, however often the agent is held. */
export function needCardText(agent: Pick<TeamAgent, "tag" | "name">, need: UnmetNeed): { question: string; detail: string } {
  // Phase 36: it loaded, but this agent may not use it there: whose it is and who can lend it, in place of "Right now".
  const now = need.cause?.kind === "blocked" ? need.cause.text : `Right now: ${need.detail}.`;
  return {
    question: `${agent.tag} needs ${need.key}`,
    detail: [need.why, now, `${agent.name} won't run, or spend anything, until this is connected or you say to carry on without it.`].filter(Boolean).join("\n"),
  };
}

const cap = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/**
 * Phase 36: the card for a connection that didn't load on a Claude login. The
 * same for every agent on that login, so it is one card for the team: it says
 * what happened there, what to do, and who waits on it.
 */
export function notLoadedCardText(companyId: string, input: { key: string; loginId: string; state: "missing" | "needs_auth" | "failed"; waiting: string[]; why: string | null }): { question: string; detail: string } {
  const { cause, fix } = notLoadedWords(input.state);
  const waiting = input.waiting.length
    ? `Waiting on it: ${input.waiting.join(", ")}. ${input.waiting.length === 1 ? "It won't" : "They won't"} run, or spend anything, until it's connected or you say to carry on without it.`
    : "";
  return {
    question: cap(`${input.key} didn't load for ${loginWords(companyId, input.loginId)}`, QUESTION_LIMITS.question),
    detail: cap([`${cause} ${fix}`, waiting, input.why ? `Why it's needed: ${input.why}` : ""].filter(Boolean).join("\n"), QUESTION_LIMITS.detail),
  };
}

/** The open card for a connection that didn't load on this login, if there is one. */
export function notLoadedCard(companyId: string, key: string, loginId: string): Question | null {
  return openQuestions(companyId).find((q) => q.connection?.key === key && q.connection.login?.id === loginId) ?? null;
}

/** What a connection card is about, from the cause tethr found when the need was raised. */
export function cardConnection(key: string, cause: NeedCause | null | undefined, waiting: string[]): NonNullable<Question["connection"]> {
  if (cause?.kind === "not_loaded") return { key, login: { id: cause.loginId, state: cause.state }, waiting };
  if (cause?.kind === "blocked") return { key, blocked: cause.block as NonNullable<Question["connection"]>["blocked"] };
  return { key };
}

/** Is this agent already on an open card for this connection (its own, or one it joined)? */
const onACard = (companyId: string, tag: string, key: string) => openQuestions(companyId).some((q) => q.connection?.key === key && cardAgents(q).includes(tag));

/** Make sure each missing connection has its card. Returns the ones made just now. */
export async function openNeedCards(db: Db, companyId: string, unmet: UnmetNeed[], runId: string | null = null): Promise<Question[]> {
  const team = teamService(db);
  const made: Question[] = [];
  for (const need of unmet) {
    const owner = await team.get(companyId, need.ofTag);
    if (!owner) continue;
    if (onACard(companyId, owner.tag, need.key)) continue;
    // Phase 36: it didn't load on a login. One card for the whole team: an agent whose need is
    // the same joins the open card (no new card, nothing rung), else the first one makes it.
    const cause = need.cause?.kind === "not_loaded" ? need.cause : null;
    if (cause) {
      const words = (waiting: string[]) => notLoadedCardText(companyId, { key: need.key, loginId: cause.loginId, state: cause.state, waiting, why: need.why });
      const shared = notLoadedCard(companyId, need.key, cause.loginId);
      if (shared) {
        await joinConnectionCard(companyId, shared.id, owner.tag, words);
        continue;
      }
    }
    try {
      const text = cause ? notLoadedCardText(companyId, { key: need.key, loginId: cause.loginId, state: cause.state, waiting: [owner.tag], why: need.why }) : needCardText(owner, need);
      const card = await askQuestion(companyId, { ...text, options: null, threadId: owner.threadId, runId, agentTag: owner.tag, connection: cardConnection(need.key, need.cause, [owner.tag]) });
      made.push(card);
      const { tellPersonAboutQuestion } = await import("./assistant/person-tools.js");
      await tellPersonAboutQuestion(db, companyId, card, true).catch(logFailure("telling the person about a missing connection", { tag: owner.tag }));
    } catch (err) {
      if (!(err instanceof QuestionInputError)) throw err; // already asked: nothing to add
    }
  }
  return made;
}

/**
 * Hold a task instead of running it: no turn, nothing spent. A scheduled run is
 * skipped; a task someone handed over waits and starts when the need is settled.
 * The main chat hears once, when the card is first made.
 */
export async function holdTaskForNeeds(
  db: Db,
  input: { companyId: string; agent: TeamAgent; issueId: string; issue: { title: string; identifier: string | null; originKind: string }; unmet: UnmetNeed[]; tasks: TaskService; ctx: AdapterExecutionContext },
): Promise<string> {
  const { companyId, agent, issueId, issue, unmet, tasks, ctx } = input;
  const names = [...new Set(unmet.map((n) => n.key))].join(", ");
  const viaLead = unmet.every((n) => n.ofTag !== agent.tag) ? ` (its lead ${unmet[0]!.ofTag} needs it)` : "";
  const scheduled = issue.originKind === "routine_execution";
  const why = `${agent.tag} didn't run ${issue.identifier ?? "this"}: it's waiting for ${names}${viaLead}. ${
    scheduled ? "This scheduled run was skipped." : "The task starts by itself once that's sorted."
  } Connect it, or say to carry on without it, in tethr (Needs you).`;
  await ctx.onLog("stdout", `[tethr] ${why}\n`);
  await tasks.comment(issueId, why, { agentId: ctx.agent.id }).catch(logFailure("hold comment", { issueId }));
  if (scheduled) {
    await tasks.setStatus(issueId, "cancelled", { agentId: ctx.agent.id });
  } else {
    await tasks.setStatus(issueId, "blocked", { agentId: ctx.agent.id });
    await teamService(db).holdTask(agent, issueId);
  }
  const made = await openNeedCards(db, companyId, unmet);
  // A sub-agent held by its lead's need has nothing of its own to report; the lead's card says it.
  if (made.length && !agent.leadTag) {
    await deliverAgentReport(db, { companyId, agent, title: names, outcome: "held", text: why, runId: null }).catch(logFailure("hold report", { tag: agent.tag }));
  }
  return why;
}

/** Whether a "connected" answer can stand: tethr has to be able to use it now. Null when it can. */
/**
 * The connection works for the company, but this agent (or, for a sub-agent, its
 * lead) isn't given it: what it needs is access, not a key or a login.
 */
export function needsAccess(companyId: string, agent: { connectors: string[] } | null, lead: { connectors: string[] } | null, key: string): boolean {
  if (!agent || findConnection(companyId, key)?.ok !== true) return false;
  return !agent.connectors.includes(key) || (!!lead && !lead.connectors.includes(key));
}

/** Connection cards, each marked when what it needs is access (the UI shows "Give it access" then). */
export async function withAccess<T extends Question>(db: Db, companyId: string, questions: T[]): Promise<Array<T & { access: boolean }>> {
  // A connection that didn't load on a login, or one the agent may not use there, isn't fixed by access.
  const askable = (q: Question) => !!q.connection && !!q.agentTag && q.status === "open" && !q.connection.login && !q.connection.blocked;
  const cards = questions.filter(askable);
  if (!cards.length) return questions.map((q) => ({ ...q, access: false }));
  const agents = await teamService(db).list(companyId);
  return questions.map((q) => {
    if (!askable(q) || !q.connection || !q.agentTag) return { ...q, access: false };
    const agent = agents.find((a) => a.tag === q.agentTag) ?? null;
    const lead = agent?.leadTag ? (agents.find((a) => a.tag === agent.leadTag) ?? null) : null;
    return { ...q, access: needsAccess(companyId, agent, lead, q.connection.key) };
  });
}

/** Give an agent a connection it lacks (a sub-agent's lead too, whose settings it works under). A person's call. */
async function grantAccess(db: Db, companyId: string, agent: TeamAgent, key: string, auto: boolean, actor: { userId: string | null }): Promise<void> {
  const team = teamService(db);
  const lead = agent.leadTag ? await team.get(companyId, agent.leadTag) : null;
  // Its own settings, or its lead's: Automatic or Approval needed for this tool, the sensitive kinds asking.
  const owner = lead ?? agent;
  const setting = { [key]: { mode: auto ? ("auto" as const) : ("ask" as const), autonomy: owner.settings[key]?.autonomy ?? { ...DEFAULT_CONNECTOR_AUTONOMY, spend: { ...DEFAULT_CONNECTOR_AUTONOMY.spend } } } };
  if (lead && !lead.connectors.includes(key)) {
    await team.update(companyId, lead.tag, { connectors: [...lead.connectors, key], settings: setting }, actor);
  } else if (lead) {
    await team.update(companyId, lead.tag, { settings: setting }, actor);
  }
  if (!agent.connectors.includes(key)) {
    await team.update(companyId, agent.tag, { connectors: [...agent.connectors, key], ...(lead ? {} : { settings: setting }) }, actor);
  } else if (!lead) {
    await team.update(companyId, agent.tag, { settings: setting }, actor);
  }
}

export function stillMissing(companyId: string, key: string): string | null {
  const connection = findConnection(companyId, key);
  if (connection?.ok) return null;
  return `tethr still can't use ${key}: ${connection?.detail ?? "it isn't a connection tethr knows"}.`;
}

/**
 * A person answered a connection card. For an agent's card this settles the
 * need (throws TeamInputError when "connected" isn't true yet) and starts what
 * waited. Returns whether the agent already has work starting, in which case
 * the news rides along as a note instead of a turn of its own.
 */
export async function settleConnectionCard(
  db: Db,
  companyId: string,
  question: Question,
  answer: "connected" | "without" | "grant" | "grant_auto",
  actor: { userId: string | null; mayChange?: (agent: TeamAgent) => boolean },
): Promise<{ startedTasks: number; stillWaiting: string[] }> {
  const key = question.connection!.key;
  const tags = cardAgents(question);
  if (!tags.length) return { startedTasks: 0, stillWaiting: [] };
  const team = teamService(db);
  const choice = answer === "without" ? "without" : "connected";
  let startedTasks = 0;
  const left: TeamAgent[] = [];
  for (const tag of tags) {
    const before = await team.get(companyId, tag);
    if (!before) continue;
    // Phase 36: a card several agents wait on. "I've connected it" is a fact about the
    // connection, true for all of them; "Carry on without it" changes what an agent does,
    // so it applies to the ones this person may change, and the rest keep waiting.
    if (choice === "without" && tag !== question.agentTag && actor.mayChange && !actor.mayChange(before)) {
      left.push(before);
      continue;
    }
    // Giving it access: the connection works, the agent just wasn't given it.
    if (answer === "grant" || answer === "grant_auto") await grantAccess(db, companyId, before, key, answer === "grant_auto", actor);
    const waiting = before.heldIssues.length + (await team.subTeam(companyId, before.tag)).reduce((n, a) => n + a.heldIssues.length, 0);
    await team.settleNeed(companyId, before.tag, key, choice, actor);
    const after = await team.get(companyId, before.tag);
    const stillWaiting = (after?.heldIssues.length ?? 0) + (await team.subTeam(companyId, before.tag)).reduce((n, a) => n + a.heldIssues.length, 0);
    const started = Math.max(0, waiting - stillWaiting);
    startedTasks += started;
    if (started) {
      const note =
        choice === "connected"
          ? `The team connected ${key}. Check that it answers, then carry on.`
          : `The team said to carry on without ${key}. Don't ask for it again; do what you can and say what you couldn't.`;
      await chats.addNote(companyId, before.threadId, note).catch(logFailure("need note", { tag: before.tag }));
    }
  }
  // The ones still waiting get a card of their own again once this one is closed (reopenForWaiting).
  return { startedTasks, stillWaiting: left.map((a) => a.tag) };
}

/** After a shared card closed with some agents still waiting on the connection: their card again. */
export async function reopenForWaiting(db: Db, companyId: string, key: string, tags: string[]): Promise<void> {
  const team = teamService(db);
  for (const tag of tags) {
    const agent = await team.get(companyId, tag);
    if (agent) await openNeedCards(db, companyId, (await team.unmetNeeds(companyId, agent)).filter((n) => n.key === key));
  }
}

/**
 * A key or a connector setting was just saved. Connections tethr can now see for
 * itself close their cards and start what waited. A need the agent raised
 * against something tethr thought was on stays open: only a person's word
 * ("I've connected it") clears that.
 */
export async function recheckConnections(db: Db, companyId: string): Promise<{ closed: number; startedTasks: number }> {
  const team = teamService(db);
  let closed = 0;
  for (const card of openQuestions(companyId)) {
    if (!card.connection) continue;
    // Phase 36: a connection that didn't load on a login closes once a later turn there found it loaded
    // (and it isn't switched off meanwhile). Every agent on the card goes back to a plain need.
    const login = card.connection.login;
    if (login) {
      if (loadedOnLogin(companyId, login.id)[card.connection.key]?.state !== "connected" || stillMissing(companyId, card.connection.key)) continue;
      for (const tag of cardAgents(card)) await team.needLoaded(companyId, tag, card.connection.key, login.id).catch(logFailure("a need that loaded", { tag }));
      await answerQuestion(companyId, card.id, { choice: "connected", by: "tethr" }).catch(logFailure("closing a connection card", { questionId: card.id }));
      closed += 1;
      // An agent on it whose need has another cause by now (it loaded, but isn't lent) still waits: its own card.
      await reopenForWaiting(db, companyId, card.connection.key, cardAgents(card)).catch(logFailure("a card for an agent still waiting", { questionId: card.id }));
      continue;
    }
    if (!card.agentTag) continue;
    const agent = await team.get(companyId, card.agentTag);
    if (!agent) continue;
    if ((await team.unmetNeeds(companyId, agent)).some((n) => n.key === card.connection!.key && n.ofTag === agent.tag)) continue;
    await answerQuestion(companyId, card.id, { choice: "connected", by: "tethr" }).catch(logFailure("closing a connection card", { questionId: card.id }));
    closed += 1;
  }
  return { closed, startedTasks: await team.recheckHolds(companyId) };
}
