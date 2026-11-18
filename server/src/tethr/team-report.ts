import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrOutputs, tethrRouteRuns } from "@paperclipai/db";
import type { TethrRouteHop } from "@paperclipai/db";
import { logger } from "../middleware/logger.js";
import { logFailure } from "./best-effort.js";
import * as chats from "./chats.js";
import { companyProfileService } from "./company.js";
import { ownChatsService } from "./own-chats.js";
import { teamService, type TeamAgent } from "./team.js";
import { leadNudgeText, reportBody, splitSlackSummary } from "./team-spec.js";
import type { SlackPoster } from "./watch.js";
import { openChecklists } from "./assistant/checklists.js";
import { openQuestions } from "./assistant/questions.js";
import { maskPrivate, needsPersonReason } from "./screen.js";
import { postOnlyClient, slackClient, slackReady, type SlackClient } from "./slack-client.js";
import { prepareForSlack, sendWithFiles, turnFiles, type PrepareDeps, type PreparedFiles } from "./slack-files.js";
import { countWords, listWords, slackLine, tethrLink } from "./slack-words.js";

// Phase 23: an agent reports back. When an agent finishes work tethr started
// (a task, or the follow-up after an approval), the result lands in four
// places (Mark: "main chat, but also DM or message the appropriate person"):
// 1. a card in the main chat of the person the agent answers to (phase 33; the
//    first admin's when nobody is named): a route run, sourceKey
//    "tethr-agent-report", with the agent's report and its files, so they open
//    in the side panel;
// 2. a note on that chat's next turn, so tethr knows what came back;
// 3. the bell, for that person;
// 4. Slack, only when it's worth it (phase 35): it carries files, something
//    waits on the person, or the urgency check says now. One message to the
//    agent's owner (the person it answers to, else the admin), else #tethr: the
//    agent's name, one sentence of result, what waits on them, a link, and the
//    files the turn wrote attached. Never the report itself (it can mention
//    customers), never a task id or "finished … scheduled run". A daily limit, a
//    pause, a missing connection or an approved action's follow-up never goes.

export const AGENT_REPORT_SOURCE = "tethr-agent-report";

export type ReportOutcome = "done" | "failed" | "skipped" | "capped" | "waiting" | "update" | "held";

export interface AgentReport {
  companyId: string;
  agent: TeamAgent;
  title: string;
  identifier?: string | null;
  outcome: ReportOutcome;
  /** The agent's answer (or why it didn't run). */
  text: string;
  /** The agent's turn, for its files. */
  runId: string | null;
  /** A sub-task its lead handed out (the lead rolls those up; no nudge). */
  partOfLeadTask?: boolean;
  /**
   * Phase 35: the follow-up after a person approved an action. The chat and the
   * change feed already have it, so nothing goes to Slack.
   */
  afterApproval?: boolean;
}

/** "@scout finished WD-12: Check competitor prices" and friends. */
export function reportHeadline(r: Pick<AgentReport, "agent" | "title" | "identifier" | "outcome">): string {
  const what = `${r.identifier ? `${r.identifier}: ` : ""}${r.title}`;
  switch (r.outcome) {
    case "done":
      return `${r.agent.tag} finished ${what}`;
    case "update":
      return `${r.agent.tag} has an update: ${what}`;
    case "waiting":
      return `${r.agent.tag} needs your approval to finish ${what}`;
    case "held":
      // Phase 27: it didn't run because a connection its job needs is missing (the title names it).
      return `${r.agent.tag} is waiting on a connection: ${r.title}`;
    case "capped":
      return `${r.agent.tag} hit its daily limit before ${what}`;
    case "skipped":
      return `${r.agent.tag} skipped ${what} (agents were paused)`;
    default:
      return `${r.agent.tag} couldn't finish ${what}`;
  }
}

const HEADLINE_OUTCOMES: Array<[opening: string, outcome: ReportOutcome]> = [
  ["finished ", "done"],
  ["has an update: ", "update"],
  ["needs your approval to finish ", "waiting"],
  ["is waiting on a connection: ", "held"],
  ["hit its daily limit before ", "capped"],
  ["skipped ", "skipped"],
  ["couldn't finish ", "failed"],
];

/** A report card's outcome and task id, read back from its headline (reportHeadline, above). */
export function readReportHeadline(headline: string): { outcome: ReportOutcome; identifier: string | null } {
  const rest = headline.replace(/^@\S+ /, "");
  const found = HEADLINE_OUTCOMES.find(([opening]) => rest.startsWith(opening));
  if (!found) return { outcome: "failed", identifier: null };
  const identifier = found[1] === "held" ? null : (/^([A-Z][A-Z0-9]{0,9}-\d+): /.exec(rest.slice(found[0].length))?.[1] ?? null);
  return { outcome: found[1], identifier };
}

/** Where an agent's cards land: the main chat of the person it answers to, else the first admin's. */
export function personsMainChat(db: Db, companyId: string, agent: Pick<TeamAgent, "owner">): Promise<string> {
  return ownChatsService(db).mainThreadOfMember(companyId, agent.owner?.memberId ?? null);
}

/** The files an agent's turn wrote, as tool hops the chat shows as chips. */
async function fileHops(db: Db, runId: string | null): Promise<TethrRouteHop[]> {
  if (!runId) return [];
  const [run] = await db.select({ hops: tethrRouteRuns.hops }).from(tethrRouteRuns).where(eq(tethrRouteRuns.id, runId));
  return (run?.hops ?? []).filter((h) => h.layer === "tool" && h.file && h.status === "ok");
}

/** Where an agent's Slack heads-up goes: its owner, else the admin, else #tethr. */
async function ownerChannel(db: Db, companyId: string, agent: TeamAgent): Promise<string> {
  const slack = await import("./slack.js");
  const owner = await slack.resolveOverseer(db, companyId, agent.tag);
  if (owner.slackId) return owner.slackId;
  const admin = (await companyProfileService(db).adminSlackIds(companyId))[0];
  return admin?.slackId ?? slack.slackChannel();
}

/** Outcomes that are work done (or not done) for the person: the others (a daily limit, a pause, a missing connection) never reach Slack. */
const FINISHED_WORK: ReadonlySet<ReportOutcome> = new Set(["done", "update", "waiting", "failed"]);

/** What waits on the agent's person from this agent and its sub-team. */
export interface WaitingCounts {
  approvals: number;
  questions: number;
  checklists: number;
}

const waitingTotal = (w: WaitingCounts) => w.approvals + w.questions + w.checklists;

async function waitingFrom(db: Db, companyId: string, agent: TeamAgent): Promise<WaitingCounts> {
  const team = [agent, ...(agent.lead ? await teamService(db).subTeam(companyId, agent.tag) : [])];
  const pending = await db
    .select({ id: tethrOutputs.id })
    .from(tethrOutputs)
    .where(and(eq(tethrOutputs.companyId, companyId), inArray(tethrOutputs.agentId, team.map((a) => a.agentId)), inArray(tethrOutputs.status, ["gated", "changes_requested"])));
  return {
    approvals: pending.length,
    questions: team.reduce((n, a) => n + openQuestions(companyId, { agentTag: a.tag }).length, 0),
    checklists: team.reduce((n, a) => n + openChecklists(companyId, { agentTag: a.tag }).length, 0),
  };
}

/** Markdown down to plain words on one line (no marks; a link as its text). */
function plainWords(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/[*_`~|]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^report\s*:\s*/i, "");
}

/** A report's first sentence (agents are told to make it the result and what they need). */
export function leadSentence(body: string): string {
  const text = plainWords(body);
  const end = text.search(/[.!?](\s|$)/);
  return slackLine(end >= 0 ? text.slice(0, end + 1) : text, 240);
}

/**
 * The one sentence of result a report's Slack message carries: the agent's
 * "Slack summary:" line, else its report's first sentence. Either only when it
 * holds nothing private (a person's health details, a key, an email, a phone
 * number, a link). The first sentence is the report's own words, so it goes only
 * to a person's DM and never from a chat that has read connector data. With
 * neither, a plain line by the outcome.
 */
export function reportSentence(r: Pick<AgentReport, "agent" | "outcome" | "identifier">, summary: string | null, body: string, where: { dm: boolean; tainted: boolean }): string {
  const clean = (text: string) => slackLine((r.identifier ? text.split(r.identifier).join("") : text).replace(/\s+([.,;:])/g, "$1"), 240);
  const safe = (text: string | null): text is string => !!text && needsPersonReason(text) === null && maskPrivate(text) === text;
  if (safe(summary)) return clean(summary);
  const lead = r.agent.sandbox || !where.dm || where.tainted ? null : leadSentence(body);
  if (safe(lead)) return clean(lead);
  switch (r.outcome) {
    case "waiting":
      return "It needs your approval to go on.";
    case "failed":
      return "It couldn't finish this time; the report says why.";
    default:
      return "It has a new report for you.";
  }
}

/** The Slack message for a report: the agent's name, one sentence, what waits on the person, a link to the report. */
export function reportSlackText(input: { name: string; sentence: string; waiting: WaitingCounts; href: string | null }): string {
  const w = input.waiting;
  const parts = [w.approvals ? countWords(w.approvals, "approval") : null, w.questions ? countWords(w.questions, "question") : null, w.checklists ? countWords(w.checklists, "checklist") : null].filter((p): p is string => !!p);
  return [
    `*${slackLine(input.name, 80).replace(/\*/g, "")}*`,
    input.sentence,
    parts.length ? `Waiting on you: ${listWords(parts)} (in your waiting list here, or in tethr).` : null,
    input.href ? tethrLink(input.href, "Open the report in tethr") : null,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * What the agent's turn changed, from the change feed, for the note its report
 * sends (phase 30): the reader shouldn't depend on the agent remembering to say
 * it. These are tethr's own records of what ran, not the agent's words.
 */
async function changedInTurn(db: Db, r: Pick<AgentReport, "companyId" | "runId">): Promise<string> {
  if (!r.runId) return "";
  const { changeSummaries, recentChanges } = await import("./facts/changes.js");
  const changes = await recentChanges(db, r.companyId, { runId: r.runId, limit: 20 }).catch(() => []);
  return changes.length ? ` In that turn it changed, by tethr's record: ${changeSummaries(changes).join("; ")}.` : "";
}

export interface ReportDeps {
  /** A stand-in that can only post (older tests). */
  post?: SlackPoster;
  /** A full stand-in for Slack (post, edit, delete, upload). */
  client?: SlackClient;
  /** How Markdown becomes a PDF (a stand-in for Chromium). */
  files?: PrepareDeps;
}

export async function deliverAgentReport(db: Db, r: AgentReport, deps: ReportDeps = {}): Promise<{ cardRunId: string }> {
  const split = splitSlackSummary(r.text);
  const body = reportBody(split.body);
  // Phase 26.6: a sandboxed agent read the open web, so its own summary never
  // goes into tethr's notes or a Slack DM; the headline does, the report stays on its card.
  const summary = r.agent.sandbox ? null : split.summary;
  const headline = reportHeadline(r);
  // Phase 24: a sub-agent reports to its lead (a card and a note in the lead's
  // chat), not to the main chat, the bell or Slack; the lead reports for its team.
  const lead = r.agent.leadTag ? await teamService(db).get(r.companyId, r.agent.leadTag) : null;
  const threadId = lead?.threadId ?? (await personsMainChat(db, r.companyId, r.agent));
  const now = new Date();
  const [card] = await db
    .insert(tethrRouteRuns)
    .values({
      companyId: r.companyId,
      requestText: headline,
      invocationSource: "chat",
      threadId,
      sourceKey: AGENT_REPORT_SOURCE,
      status: "done",
      resultText: body.slice(0, 8_000),
      hops: await fileHops(db, r.runId),
      agentId: r.agent.agentId,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  await chats
    .addNote(r.companyId, threadId, `${headline}${summary ? `: ${summary}` : ""}.${await changedInTurn(db, r)} The full report is in ${r.agent.tag}'s chat and on its card in this chat.`)
    .catch(logFailure("agent report note", { tag: r.agent.tag }));
  if (lead) {
    // A report the lead didn't ask for in a task (a first task, a scheduled
    // run) wakes the lead, so the work keeps moving without anyone prompting it.
    if (!r.partOfLeadTask && !lead.paused) {
      const { getAssistantRunner } = await import("./assistant/runner.js");
      await getAssistantRunner(db)
        .send({
          companyId: r.companyId,
          threadId: lead.threadId,
          kind: "system",
          text: leadNudgeText({ tag: r.agent.tag, title: r.title, identifier: r.identifier, summary }),
        })
        .catch(logFailure("lead nudge", { tag: lead.tag }));
    }
    return { cardRunId: card.id };
  }

  // tethr may check in on it (if the person turned that on). Check-ins run in the
  // first admin's chat, so they cover the reports that landed there.
  if (threadId === chats.mainThreadId(r.companyId)) {
    const { noteReport } = await import("./team-brain.js");
    await noteReport(r.companyId, { tag: r.agent.tag, title: r.title, outcome: r.outcome }, now).catch(logFailure("brain report note", { tag: r.agent.tag }));
  }

  const { notificationService } = await import("./notify.js");
  await notificationService(db)
    // Tapping it opens the report's card in the chat, read in full.
    // A report is for the person the agent answers to; with nobody named, the admins.
    .send({
      companyId: r.companyId,
      kind: "run",
      title: headline,
      body: summary ?? undefined,
      href: chats.chatHref(r.companyId, threadId, card.id),
      agentTag: r.agent.tag,
      to: r.agent.owner ? { memberId: r.agent.owner.memberId } : { admins: true },
    })
    .catch(logFailure("agent report bell", { tag: r.agent.tag }));

  // Phase 26.4: Jev may judge whether it needs the owner now (report.urgency;
  // a suggestion shows on the card). A report that can wait is held for the daily
  // review only when that kind is Automatic and Jev is above its confidence bar.
  const { reportUrgency, URGENCY_NOW } = await import("./decide/points.js");
  const urgency = await reportUrgency(db, r.companyId, { cardRunId: card.id, agentTag: r.agent.tag, headline, summary, body }).catch(() => null);
  // Phase 35: Slack only for finished work, and only when it's worth a person's attention.
  if (urgency?.hold || r.afterApproval || !FINISHED_WORK.has(r.outcome)) return { cardRunId: card.id };
  const client = deps.client ?? (deps.post ? postOnlyClient(deps.post) : slackReady() ? slackClient() : null);
  if (!client) return { cardRunId: card.id };
  const channel = await ownerChannel(db, r.companyId, r.agent);
  const dm = /^[UWD][A-Z0-9]+$/.test(channel);
  const tainted = chats.isTainted(r.companyId, r.agent.threadId);
  // Files the turn wrote: never from a sealed room, never into a channel from a chat that read connector data.
  const written = r.agent.sandbox || (!dm && tainted) ? [] : turnFiles(await fileHops(db, r.runId));
  const waiting = await waitingFrom(db, r.companyId, r.agent).catch(() => ({ approvals: 0, questions: 0, checklists: 0 }));
  if (!written.length && !waitingTotal(waiting) && urgency?.pick !== URGENCY_NOW) return { cardRunId: card.id };
  const files: PreparedFiles = written.length ? await prepareForSlack(written, deps.files).catch(() => ({ upload: [], inTethr: [], notSent: [] })) : { upload: [], inTethr: [], notSent: [] };
  const text = reportSlackText({
    name: r.agent.name,
    sentence: reportSentence(r, summary, body, { dm, tainted }),
    waiting,
    href: chats.chatHref(r.companyId, threadId, card.id),
  });
  const sent = await sendWithFiles(client, { channel, text, files }).catch((err) => {
    logger.warn({ err, tag: r.agent.tag }, "[tethr] agent report Slack post failed");
    return { ok: false, filesSent: false };
  });
  if (!sent.ok) logger.warn({ companyId: r.companyId, tag: r.agent.tag }, "[tethr] agent report Slack post failed");
  return { cardRunId: card.id };
}

/** tethr added an agent on its own (Automatic): the bell, and a Slack heads-up to the admin. */
export const AGENT_JOINED_SOURCE = "tethr-agent-joined";

/**
 * A card in its person's main chat when an agent joins (approved or made automatically):
 * when it runs and when next, what happens first, where its reports land, then
 * what it does. A sub-agent's card says whose team it joined. Best effort: a
 * failure here never undoes the agent.
 */
export async function postJoinedCard(
  db: Db,
  companyId: string,
  agent: TeamAgent,
  opts: { firstTask?: string | null; waitingFor?: string[] } = {},
): Promise<string | null> {
  try {
    const { getSetup } = await import("./setup.js");
    const { joinedText } = await import("./team-spec.js");
    const timezone = getSetup(companyId).timezone;
    const nextRunAt = await teamService(db).nextRunAt(agent);
    const now = new Date();
    const [card] = await db
      .insert(tethrRouteRuns)
      .values({
        companyId,
        requestText: agent.leadTag ? `${agent.tag} joined ${agent.leadTag}'s team` : `${agent.tag} joined the team`,
        invocationSource: "chat",
        threadId: await personsMainChat(db, companyId, agent),
        sourceKey: AGENT_JOINED_SOURCE,
        status: "done",
        resultText: joinedText(agent, { timezone, nextRunAt, firstTask: opts.firstTask, waitingFor: opts.waitingFor }),
        hops: [],
        agentId: agent.agentId,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: tethrRouteRuns.id });
    return card?.id ?? null;
  } catch (err) {
    logger.warn({ err, tag: agent.tag }, "[tethr] couldn't post the joined card");
    return null;
  }
}

export async function announceNewAgent(db: Db, companyId: string, agent: TeamAgent, why: string, deps: { post?: SlackPoster } = {}): Promise<void> {
  const title = `tethr added ${agent.tag} to the team: ${agent.title}`;
  const { notificationService } = await import("./notify.js");
  await notificationService(db)
    .send({ companyId, kind: "run", title, body: why || agent.mission, href: `/chat?chat=${agent.threadId}`, agentTag: "@tethr" })
    .catch(logFailure("new agent bell", { tag: agent.tag }));
  const slack = await import("./slack.js");
  if (!deps.post && !slack.slackConfigured()) return;
  const post: SlackPoster = deps.post ?? ((message) => slack.postSlackMessage(message));
  const admin = (await companyProfileService(db).adminSlackIds(companyId))[0];
  const channel = admin?.slackId ?? slack.slackChannel();
  await post({ channel, text: `*${title}*\n${agent.mission}` }).catch(logFailure("new agent Slack post", { tag: agent.tag }));
}
