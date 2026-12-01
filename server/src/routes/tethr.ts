import { execFile } from "node:child_process";
import fs from "node:fs";
import { promisify } from "node:util";
import { Router, type Request, type Response } from "express";
import { and, desc, eq, gte, inArray, like, or, sql } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { isTethrPersonTurn } from "@paperclipai/shared";
import {
  activityLog,
  agents,
  approvals,
  budgetPolicies,
  costEvents,
  heartbeatRuns,
  routineTriggers,
  routines,
  tethrOutputs,
  tethrRouteRuns,
  tethrSubagents,
} from "@paperclipai/db";
import { loadConfig } from "../config.js";
import { logger } from "../middleware/logger.js";
import { logActivity } from "../services/activity-log.js";
import {
  getTethrLLMProvider,
  getTethrLlmBackend,
  getTethrLlmMode,
  setTethrLlmMode,
  tethrLiveKeyPresent,
} from "../tethr/llm/index.js";
import {
  NoCeoError,
  ProposalRejectedError,
  proposeAgent,
} from "../tethr/proposals.js";
import { driveService } from "../tethr/drive.js";
import { CARD_COMMENT_MAX, CardCommentError, cardCommentFallbackNote, cardCommentText, gatingService } from "../tethr/gating.js";
import { memoryService } from "../tethr/memory.js";
import { notificationService } from "../tethr/notify.js";
import { orgService } from "../tethr/org.js";
import { routingService } from "../tethr/routing.js";
import * as chats from "../tethr/chats.js";
import { CARD_SOURCES, getAssistantRunner } from "../tethr/assistant/runner.js";
import { resolveHookToken } from "../tethr/assistant/gate.js";
import { FILES_DIR, readableRoots, workspaceDir } from "../tethr/assistant/workspace.js";
import { memoryToolRefusal } from "../tethr/assistant/memory-tools.js";
import { memoryBackend } from "../tethr/hermes/memory-layer.js";
import { handlePostToolUse, handlePreToolUse } from "../tethr/assistant/hook-handler.js";
import { runTethrTool, TETHR_TOOL_DEFS, TETHR_TOOLS_LABEL, TETHR_TOOLS_SERVER } from "../tethr/assistant/tethr-tools.js";
import { classify, decide, kindsForConnector } from "../tethr/assistant/policy.js";
import { AGENT_ALWAYS_TOOLS, agentToolRefusal, TEAM_TOOL_NAMES, TeamInputError } from "../tethr/team-spec.js";
import { closeQuestionsAnsweredInChat, QUESTION_LIMITS, questionsByRun } from "../tethr/assistant/questions.js";
import { checklistAskedNote, checklistAskFallbackNote, checklistAskText, checklistDismissedNote, checklistDoneText, ChecklistInputError, checklistsByRun, dismissChecklist, getChecklist, setChecklistStep } from "../tethr/assistant/checklists.js";
import { withAccess } from "../tethr/team-needs.js";
import { AnswerRefused, answerQuestionAs, sendCardAnswer as sendCardAnswerInChat } from "../tethr/answer-question.js";
import { connectionCardsOnCreationTurns, needsYouOnReportCards } from "../tethr/needs-you.js";
import { teamService } from "../tethr/team.js";
import {
  ATTACH_LIMITS,
  attachmentKind,
  panelPathFor,
  saveAttachment,
  splitAttachments,
  validateAttachments,
  withAttachments,
} from "../tethr/assistant/attachments.js";
import { jevHealth, jevHealthText } from "../tethr/jev.js";
import * as envFile from "../tethr/env-file.js";
import { planReset, resetAllowed, runReset } from "../tethr/reset.js";
import { seedTethrCore } from "../tethr/seed/tethr-core.js";
import { logFailure } from "../tethr/best-effort.js";
import { mirrorDir } from "../tethr/mirror.js";
import multer from "multer";
import { autonomyFor, getIntegrations, KNOWN_CONNECTORS, modeFor, sanitizeIntegrationsPatch, updateIntegrations } from "../tethr/integrations.js";
import { nativeConnectorOf } from "../tethr/native-connectors.js";
import { effectiveSettings, settingsOwner } from "../tethr/agent-settings.js";
import { checkSpend, withSpendLock } from "../tethr/spend/guard.js";
import { recentChanges as recentConnectorChanges, spentThisMonth } from "../tethr/spend/log.js";
import { actionRan, approverName } from "../tethr/facts/actions.js";
import { holdFor, teamOf } from "../tethr/facts/holds.js";
import { budgetSetBy } from "../tethr/facts/budget.js";
import { canOwn, connectionOwner, ownsSpendingConnection } from "../tethr/facts/owners.js";
import { recordIntegrationsChanges } from "../tethr/facts/settings-feed.js";
import { tethrFactsRoutes } from "./tethr-facts.js";
import { tethrActivityRoutes } from "./tethr-activity.js";
import { tethrStoresRoutes } from "./tethr-stores.js";
import { reportTethrRouteErrors } from "./tethr-errors.js";
import { CARD_NOTE_MAX, CHAT_MESSAGE_MAX, refuseTooLong } from "../tethr/message-size.js";
import { isCutOffTurn } from "../tethr/assistant/restart.js";
import { spendAdapterFor } from "../tethr/spend/adapters.js";
import { claimApprovedCall, committedByApprovals, inputHash } from "../tethr/assistant/grants.js";
import { adsBackend } from "../tethr/tools/google-ads-write.js";
import {
  interpretSlackEvent,
  routeInboundKickoff,
  slackConfigured,
  verifySlackSignature,
} from "../tethr/slack.js";
import { workerService } from "../tethr/worker.js";
import { toolsetForSubagent } from "../tethr/tools/index.js";
import { assertCompanyAccess, getActorInfo } from "./authz.js";
import { isInstanceAdmin, refuse, requirePerson, requireRight } from "./tethr-people.js";
import { chatGuards } from "./tethr-chat-access.js";
import { actedBy, callerOf, deciderOf, meView, signInNames, type Caller } from "../tethr/identity.js";
import { canAnswer, canChangeMessage } from "../tethr/rights.js";
import { cardRightsService, shownReviewer, withoutSignIns, type AskedItem } from "../tethr/card-rights.js";
import { cardVisibilityService } from "../tethr/card-visibility.js";
import { connectionRefusal } from "../tethr/connections/owners.js";
import { tethrSetupRoutes } from "./tethr-setup.js";
import { tethrTeamRoutes } from "./tethr-team.js";
import { tethrModelRoutes } from "./tethr-model.js";
import { tethrBrainRoutes } from "./tethr-brains.js";
import { connectionOwnersView, tethrConnectionRoutes } from "./tethr-connections.js";
import { tethrMemoryRoutes } from "./tethr-memory.js";
import { tethrGrowthMapRoutes } from "./tethr-growth-map.js";
import { tethrDecisionRoutes } from "./tethr-decisions.js";
import { tethrInboxRoutes } from "./tethr-inbox.js";
import { tethrLearningRoutes } from "./tethr-learning.js";
import { roomTools, sandboxRefusal, STUDY_TOOL_SET } from "../tethr/assistant/sandbox.js";
import { sealedThreadTag } from "../tethr/learn/learner.js";
import { roomDir } from "../tethr/learn/rooms.js";
import { STUDY_CARD_SOURCE } from "../tethr/learn/study.js";
import { studyCardOf } from "../tethr/learn/studies.js";
import { systemThreads } from "../tethr/own-chats.js";

const execFileAsync = promisify(execFile);
let cachedSha: string | null = null;
async function getPaperclipSha(): Promise<string> {
  if (cachedSha) return cachedSha;
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], {
      cwd: process.cwd(),
      timeout: 3000,
    });
    cachedSha = stdout.trim();
  } catch {
    cachedSha = "unknown";
  }
  return cachedSha;
}

/** A chat (thread) id: always a uuid. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Fields of an activity entry that hold a person's contact or sign-in, shown to an admin only by name. */
const AUDIT_PRIVATE_DETAILS = ["slackUserId", "email", "userId"];

/**
 * The activity log as the app gets it (security audit 2026-11-13, A8): a person
 * by name, never by sign-in id; a Slack ID or email in an entry only for an admin.
 */
function auditView<R extends { actorType: string; actorId: string; details: Record<string, unknown> | null }>(rows: R[], nameOf: (userId: string) => string | null, forAdmin: boolean): R[] {
  const named = (id: unknown, byName?: unknown) => shownReviewer(id) ?? (typeof byName === "string" && byName ? byName : null) ?? (typeof id === "string" ? nameOf(id) : null) ?? "someone signed in";
  return rows.map((row) => {
    const details = row.details ? { ...row.details } : null;
    if (details) {
      if ("reviewer" in details) details.reviewer = named(details.reviewer, details.byName);
      for (const key of AUDIT_PRIVATE_DETAILS) if (key in details && (key === "userId" || !forAdmin)) delete details[key];
    }
    return { ...row, actorId: row.actorType === "user" ? named(row.actorId, row.details?.byName) : row.actorId, details };
  });
}

export function tethrRoutes(db: Db) {
  const router = Router();
  const org = orgService(db);
  const routing = routingService(db);
  const gating = gatingService(db);
  const drive = driveService(db);
  const memory = memoryService(db);
  const notify = notificationService(db);
  const worker = workerService(db);
  const cardRights = cardRightsService(db);
  const chatGuard = chatGuards(db);
  /**
   * An answer given on a card (a question, a finished checklist, a comment) goes into the
   * chat that asked (security re-review R4). In the answerer's own chat it is their turn, as
   * before; in anyone else's it is a turn tethr starts there for that chat's owner (on their
   * brain, with their connections), naming who answered: the answerer's login, connections
   * and notes never enter a conversation that isn't theirs.
   */
  const sendCardAnswer = (caller: Caller, companyId: string, threadId: string, text: string, requestedByUserId: string | null) =>
    sendCardAnswerInChat(db, companyId, { role: caller.role, memberId: caller.memberId, name: caller.name, userId: requestedByUserId }, threadId, text);
  /**
   * Security re-review R5: a core run of a team agent or of tethr is a turn of a chat (the
   * agent's own, or tethr's Operations chat), and its summary, log excerpt and error carry
   * that turn's words. Who may read each one's text: someone who may open that chat (an
   * agent's key, nobody).
   */
  const runTextReader = async (req: Request, companyId: string, agentIds: string[]): Promise<(agentId: string) => boolean> => {
    if (getActorInfo(req).actorType !== "user") return () => false;
    const roster = await teamService(db).list(companyId);
    const [operations] = systemThreads(companyId);
    const chatOf = (agentId: string) => roster.find((a) => a.agentId === agentId)?.threadId ?? operations!;
    const readable = await chatGuard.own.readable(companyId, await callerOf(req, db, companyId), [...new Set(agentIds)].map(chatOf));
    return (agentId) => readable.has(chatOf(agentId));
  };
  /** A core run's text, or none for someone who may not read its chat. */
  const runText = (shown: boolean, run: { error: string | null; resultJson: unknown; stdoutExcerpt?: string | null }) =>
    shown
      ? { error: run.error, summary: (run.resultJson as Record<string, unknown> | null)?.summary ?? null, stdoutExcerpt: run.stdoutExcerpt ?? null }
      : { error: null, summary: null, stdoutExcerpt: null };
  const cardVisibility = cardVisibilityService(db);
  /** Phase 33: the cards the caller may see (an agent's key: only work that came from no chat). */
  const visibleCards = async <O extends typeof tethrOutputs.$inferSelect>(req: Request, companyId: string, outputs: O[]): Promise<O[]> => {
    const who = getActorInfo(req).actorType === "user" ? await callerOf(req, db, companyId) : null;
    const seen = new Set((await cardVisibility.visibleTo(companyId, who, outputs)).map((o) => o.id));
    return outputs.filter((o) => seen.has(o.id));
  };

  // ---- Phase 31: who may act on a card, a question or a checklist ---------------
  /**
   * Approve, reject, comment on or revise a card: an admin, the asking agent's person, or (for an
   * ordinary card) the person who asked. `approving`: a money card's budget is checked again now.
   */
  const mayDecide = async (caller: Caller, companyId: string, outputId: string, res: Response, opts: { approving?: boolean } = {}): Promise<boolean> => {
    if (caller.role === "admin") return true;
    const output = await gating.getOutput(companyId, outputId);
    // A card that isn't there is answered by the route itself (404 or 409).
    if (!output) return true;
    const view = (await cardRights.decideViews(companyId, caller, [output], { deciding: opts.approving })).get(output.id);
    if (view?.can) return true;
    refuse(res, `This one waits on ${view?.waitingOn ?? "an admin"}: only they or an admin can decide it.`);
    return false;
  };
  /** An agent's report card: what it waits on a person for, each item marked for the person looking. */
  const markNeedsYou = <A extends { id: string }, Q extends { id: string }, C extends { id: string }>(
    n: { approvals: A[]; questions: Q[]; checklists: C[] },
    mark: Awaited<ReturnType<typeof cardRights.marker>>,
    markAccess: (q: Q) => Q & { access: boolean },
  ) => ({ approvals: n.approvals.map(mark.card), questions: n.questions.map(markAccess).map(mark.ask), checklists: n.checklists.map(mark.ask) });
  /** Who answered, for the record: the sign-in, and the person on the team behind it. */
  const answererOf = (caller: Caller, by: string) => ({ by, memberId: caller.memberId, name: caller.name });
  /** Writing in a chat answers the open questions there that the writer may answer. */
  const closeAnswered = async (caller: Caller, companyId: string, threadId: string, by: string) =>
    closeQuestionsAnsweredInChat(companyId, threadId, answererOf(caller, by), new Date(), await cardRights.answerable(companyId, caller, threadId));
  /** Answer a question or tick a checklist: an admin, the asking agent's person, or the person it was put to. */
  const mayAnswer = async (caller: Caller, companyId: string, item: AskedItem, res: Response): Promise<boolean> => {
    if (caller.role === "admin" || canAnswer(caller, await cardRights.askFactsFor(companyId, item))) return true;
    refuse(res, item.agentTag ? `Only an admin or ${item.agentTag}'s person can answer this.` : "Only an admin or the person this was put to can answer it.");
    return false;
  };

  // The app asks who it is talking to: the person, their role and what they may do.
  router.get("/tethr/:companyId/me", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (getActorInfo(req).actorType !== "user") {
      res.status(403).json({ error: "Only a person has a place on the team" });
      return;
    }
    res.json(meView(await callerOf(req, db, companyId)));
  });


  // ---- Chat approval gate (phase 18) ----------------------------------------
  // Called by the hook script Claude Code runs before/after every tool call in
  // a chat turn. Authenticated by the per-turn token (not a browser session),
  // like the Slack webhook below. Pre decides allow/deny; it fails closed.
  router.post("/tethr/hooks/:phase", async (req, res) => {
    const phase = req.params.phase === "post" ? "post" : "pre";
    const auth = String(req.headers.authorization ?? "");
    const ctx = resolveHookToken(auth.startsWith("Bearer ") ? auth.slice(7) : null);
    if (!ctx) {
      res.status(401).json(
        phase === "pre"
          ? { exitCode: 2, stderr: "Tethr approval gate: this chat turn is no longer authorized, so the action was blocked." }
          : { exitCode: 0 },
      );
      return;
    }
    try {
      const payload = (req.body ?? {}) as Record<string, unknown>;
      res.json(phase === "pre" ? await handlePreToolUse(db, ctx, payload) : await handlePostToolUse(db, ctx, payload));
    } catch (err) {
      logger.warn({ err }, "tethr approval gate failed");
      res.json(phase === "pre" ? { exitCode: 2, stderr: "Tethr approval gate: something went wrong, so the action was blocked." } : { exitCode: 0 });
    }
  });

  // Tethr's own tools for the chat (phase 19): the "tethr" MCP bridge script the
  // chat's Claude session runs forwards tools/list and tools/call here, with the
  // turn's hook token. Every call has already passed the PreToolUse gate.
  router.post("/tethr/assistant/tools/:op", async (req, res) => {
    const auth = String(req.headers.authorization ?? "");
    const ctx = resolveHookToken(auth.startsWith("Bearer ") ? auth.slice(7) : null);
    if (!ctx) {
      res.status(401).json({ error: "This chat turn is no longer authorized." });
      return;
    }
    // Phase 23: an agent's thread gets Tethr's tools minus tethr's team tools.
    // Whose chat this is decides what's allowed: if that can't be looked up, nothing runs.
    let roster: Awaited<ReturnType<ReturnType<typeof teamService>["list"]>>;
    try {
      roster = await teamService(db).list(ctx.companyId);
    } catch {
      res.status(503).json({ error: "Tethr couldn't check whose chat this is. Try again." });
      return;
    }
    const member = roster.find((a) => a.threadId === ctx.threadId) ?? null;
    const leadOf = (agent: typeof member) => (agent?.leadTag ? (roster.find((a) => a.tag === agent.leadTag) ?? null) : null);
    // Phase 26.6: the learner's chat with no agent behind it gets no tools.
    if (!member && sealedThreadTag(ctx.companyId, ctx.threadId)) {
      res.status(403).json({ error: "The learner isn't on the team any more." });
      return;
    }
    // A one-off private turn (the idea check) reads other people's Slack words, so
    // it only gets tools that look things up: nothing that saves, assigns or creates.
    const readOnly = (toolName: string) =>
      classify(`mcp__${TETHR_TOOLS_SERVER}__${toolName}`, {}, { workspaceDir: workspaceDir().dir, readableRoots: readableRoots(), internalAddresses: [] }).cls === "read";
    if (req.params.op === "list") {
      const isTeamTool = (name: string) => (TEAM_TOOL_NAMES as readonly string[]).includes(name);
      // tethr: everything. A lead: its team tools, plus the rest if it has "Tethr tools". Any other agent: no team tools.
      // Memory tools only where they work (phase 25: Hermes-only ones, never in a private turn).
      const backend = memoryBackend(ctx.companyId);
      const listCfg = getIntegrations(ctx.companyId);
      // A tool that is its own connector (Google Ads) is listed only to an agent given it:
      // its changes while that connector can change things, its reads while it isn't Off.
      const listLead = leadOf(member);
      const nativeOk = (name: string) => {
        const connector = nativeConnectorOf(name);
        if (!connector) return true;
        const mode = member ? effectiveSettings(listCfg, settingsOwner(member, listLead), connector).mode : modeFor(listCfg, connector);
        const modeOk = readOnly(name) ? mode !== "off" : mode === "ask" || mode === "auto";
        return modeOk && (connector !== "Google Ads" || adsBackend().configured()) && (!member || member.connectors.includes(connector));
      };
      const tools = (
        !member
          ? TETHR_TOOL_DEFS.filter((d) => !STUDY_TOOL_SET.has(d.name))
          : member.sandbox
            ? TETHR_TOOL_DEFS.filter((d) => roomTools(ctx.room ?? "desk").has(d.name))
            : TETHR_TOOL_DEFS.filter(
                (d) =>
                  !STUDY_TOOL_SET.has(d.name) &&
                  (isTeamTool(d.name)
                    ? member.lead || (d.name === "set_budget" && ownsSpendingConnection(listCfg, roster, member))
                    : nativeConnectorOf(d.name)
                      ? true
                      : (AGENT_ALWAYS_TOOLS as readonly string[]).includes(d.name) || member.connectors.includes(TETHR_TOOLS_LABEL)),
              )
      )
        .filter((d) => nativeOk(d.name))
        .filter((d) => !memoryToolRefusal(d.name, { private: ctx.privateTurn === true, member }, backend))
        .filter((d) => ctx.privateTurn !== true || readOnly(d.name));
      res.json({ tools });
      return;
    }
    if (req.params.op !== "call") {
      res.status(404).json({ error: "Unknown tools operation." });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = String(body.name ?? "");
    // The same decision the PreToolUse gate makes (Off denies everything, Read
    // denies the goal-saving tools), enforced here too: this is where the work
    // happens, whoever holds the turn's token.
    const cfg = getIntegrations(ctx.companyId);
    const args = body.arguments && typeof body.arguments === "object" && !Array.isArray(body.arguments) ? (body.arguments as Record<string, unknown>) : {};
    const fullName = `mcp__${TETHR_TOOLS_SERVER}__${name}`;
    let classified = classify(fullName, args, {
      workspaceDir: workspaceDir().dir,
      readableRoots: readableRoots(),
      internalAddresses: cfg.internalAddresses,
    });
    // A tool that is its own connector (Google Ads) follows that connector's mode,
    // autonomy and spending cap, exactly as the PreToolUse gate decided.
    const connector = classified.connector ?? TETHR_TOOLS_LABEL;
    // An agent goes by its own settings (a sub-agent by its lead's); tethr by Integrations.
    const settings = member ? effectiveSettings(cfg, settingsOwner(member, leadOf(member)), connector) : { mode: modeFor(cfg, connector), autonomy: autonomyFor(cfg, connector) };
    const autonomy = settings.autonomy;
    // A call that may spend is checked, run and recorded under one lock per connection,
    // so turns side by side can't each fit under the cap and go over it together (audit M9).
    const spends = connector !== TETHR_TOOLS_LABEL && (classified.cls === "money" || classified.cls === "write");
    const work = async (): Promise<{ text: string; isError: boolean }> => {
      const hash = inputHash(fullName, args);
      // Money approved on cards and not yet run counts like money spent (audit A4).
      const spend = spends
        ? await checkSpend(ctx.companyId, classified, args, autonomy, await committedByApprovals(db, ctx.companyId, connector, { threadId: ctx.threadId, hash }))
        : null;
      if (spend) classified = spend.classified;
      // Someone else owns the account, or changed this last: it runs only on an approval, as the gate decided.
      const held = await holdFor(db, ctx.companyId, { cfg, roster, classified, toolName: fullName, toolInput: args, actor: member });
      const decision = decide(classified, { mode: settings.mode, shell: cfg.shell, autonomy, withinCap: spend?.withinCap, spendNote: spend?.spendNote, held });
      // The gate held it for a person and they approved it: the grant it just used lets it run here, once.
      const approvedCard = decision.action === "ask" && connector !== TETHR_TOOLS_LABEL ? await claimApprovedCall(db, ctx.companyId, ctx.threadId, hash) : null;
      const approved = !!approvedCard;
      // The study tools exist only in the learner's rooms; the learner gets only its room's tools.
      const room = member?.sandbox ? (ctx.room ?? "desk") : null;
      // Phase 33: the same person check as the hook (tethr's own tools are the company's, so it passes them).
      const notTheirs = await connectionRefusal(db, ctx.companyId, fullName, { threadId: ctx.threadId, runId: ctx.runId, brain: ctx.brain, job: ctx.job, agent: member }).catch(
        () => "Tethr approval gate: couldn't check whose connection this is, so this was not done. Try again.",
      );
      const refusal =
        notTheirs ??
        (member && room ? sandboxRefusal(member.tag, fullName, room) : null) ??
        (!room && STUDY_TOOL_SET.has(name) ? `Tethr approval gate: blocked. ${name} is only for the learner's study.` : null) ??
        (member ? agentToolRefusal({ ...member, setsBudgets: ownsSpendingConnection(cfg, roster, member) }, fullName, connector) : null) ??
        (ctx.privateTurn === true && classified.cls !== "read" ? `Tethr approval gate: blocked. ${name} isn't available in this one-off check.` : null);
      if ((decision.action !== "allow" && !approved) || refusal) {
        const text = refusal ?? (decision.action === "deny" ? decision.reason : `Tethr approval gate: ${name} can't run from here.`);
        return { text, isError: true };
      }
      const result = await runTethrTool(name, body.arguments, {
        workspaceDir: member && room ? roomDir(member.tag, room) : workspaceDir().dir,
        db,
        companyId: ctx.companyId,
        threadId: ctx.threadId,
        runId: ctx.runId,
        ...(ctx.brain ? { brain: ctx.brain } : {}),
        ...(ctx.job ? { job: ctx.job } : {}),
        privateTurn: ctx.privateTurn === true,
        ...(room ? { room } : {}),
        ...(ctx.studyId ? { studyId: ctx.studyId } : {}),
      });
      await logActivity(db, {
        companyId: ctx.companyId,
        actorType: "agent",
        actorId: member?.tag ?? "@tethr",
        action: "tethr_tool_used",
        entityType: "tethr_route_run",
        entityId: ctx.runId,
        details: { tool: name, ok: result.isError !== true, file: result.file ?? null, ...(result.meta ?? {}) },
      }).catch(() => {});
      if (connector !== TETHR_TOOLS_LABEL && classified.cls !== "read") {
        await actionRan(
          db,
          ctx.companyId,
          {
            connector,
            tool: name,
            summary: classified.summary,
            cls: classified.cls,
            how: approved ? "approved" : "auto",
            by: member?.tag ?? "@tethr",
            team: teamOf(member),
            amount: spend?.amount ?? null,
            hash,
            ok: result.isError !== true,
            approvedBy: await approverName(db, ctx.companyId, approvedCard),
            threadId: ctx.threadId,
            runId: ctx.runId,
          },
          result.change ?? null,
        ).catch(logFailure("logging a connector change", { tool: name }));
      }
      return { text: result.text, isError: result.isError === true };
    };
    const out = spends ? await withSpendLock(ctx.companyId, connector, work) : await work();
    res.json({ content: [{ type: "text", text: out.text }], isError: out.isError });
  });

  // ---- Slack inbound events (Phase 2) -------------------------------------
  // Public webhook — authenticated by Slack's request signature, not a
  // Paperclip session (so it is deliberately NOT behind assertCompanyAccess).
  // `../scout` was absent at build time, so this is a fresh intake surface on
  // the notify seam: a tagged link/photo becomes a routed Helm task.
  router.post("/tethr/slack/events", async (req, res) => {
    const rawBody =
      (req as unknown as { rawBody?: Buffer }).rawBody?.toString("utf8") ??
      JSON.stringify(req.body ?? {});
    const verified = verifySlackSignature({
      timestamp: req.header("x-slack-request-timestamp"),
      signature: req.header("x-slack-signature"),
      rawBody,
    });
    if (!verified) {
      res.status(401).json({ error: "invalid signature" });
      return;
    }
    const interp = interpretSlackEvent(req.body);
    if (interp.type === "challenge") {
      res.json({ challenge: interp.challenge });
      return;
    }
    // Ack within Slack's 3s window; route asynchronously (shared with Socket Mode).
    res.status(200).json({ ok: true });
    // Phase 21: the watcher hears channel conversations tethr is in (memory only).
    void import("../tethr/watch.js").then((w) => w.hearSlackEvent(req.body)).catch(logFailure("watcher hearing a Slack event"));
    if (interp.type !== "kickoff") return;
    void routeInboundKickoff(db, interp).catch((err) =>
      logger.warn({ err }, "tethr slack inbound routing failed"),
    );
  });

  // ---- Company overview (org view) ----------------------------------------
  // Phase 16: the growth board — workflows (on/off) + every agent task by lane.
  router.get("/tethr/:companyId/growth", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const { growthBoard } = await import("../tethr/growth.js");
    res.json(await growthBoard(db, companyId));
  });

  router.get("/tethr/:companyId/overview", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);

    const [divisions, profiles, subagents] = await Promise.all([
      org.listDivisions(companyId),
      org.listProfiles(companyId),
      org.listSubagents(companyId),
    ]);

    const pendingByAgent = await db
      .select({
        agentId: approvals.requestedByAgentId,
        count: sql<number>`count(*)::int`,
      })
      .from(approvals)
      .where(
        and(eq(approvals.companyId, companyId), eq(approvals.status, "pending")),
      )
      .groupBy(approvals.requestedByAgentId);
    const pendingMap = new Map(
      pendingByAgent.map((r) => [r.agentId ?? "", r.count]),
    );

    const lastRuns = await db
      .select({
        agentId: heartbeatRuns.agentId,
        lastRunAt: sql<string>`max(coalesce(${heartbeatRuns.finishedAt}, ${heartbeatRuns.startedAt}, ${heartbeatRuns.createdAt}))`,
      })
      .from(heartbeatRuns)
      .where(eq(heartbeatRuns.companyId, companyId))
      .groupBy(heartbeatRuns.agentId);
    const lastRunMap = new Map(lastRuns.map((r) => [r.agentId, r.lastRunAt]));

    res.json({
      divisions,
      agents: profiles.map(({ profile, agent }) => ({
        agent: {
          id: agent.id,
          name: agent.name,
          title: agent.title,
          icon: agent.icon,
          status: agent.status,
          reportsTo: agent.reportsTo,
          budgetMonthlyCents: agent.budgetMonthlyCents,
          spentMonthlyCents: agent.spentMonthlyCents,
          pauseReason: agent.pauseReason,
        },
        profile,
        pendingApprovals: pendingMap.get(agent.id) ?? 0,
        lastRunAt: lastRunMap.get(agent.id) ?? null,
        subagents: subagents
          .filter((s) => s.agentId === agent.id)
          .map((s) => ({
            id: s.id,
            key: s.key,
            tag: s.tag,
            name: s.name,
            job: s.job,
            sensitivity: s.sensitivity,
            lastRunAt: s.lastRunAt,
          })),
      })),
    });
  });

  // ---- Agent detail ---------------------------------------------------------
  router.get("/tethr/:companyId/agents/:agentId", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const agentId = req.params.agentId as string;

    const row = await org.getProfileByAgentId(companyId, agentId);
    if (!row) {
      res.status(404).json({ error: "No Tethr profile for this agent" });
      return;
    }
    const [subagents, outputs, runs, policies] = await Promise.all([
      org.listSubagents(companyId, agentId),
      db
        .select()
        .from(tethrOutputs)
        .where(
          and(
            eq(tethrOutputs.companyId, companyId),
            eq(tethrOutputs.agentId, agentId),
          ),
        )
        .orderBy(desc(tethrOutputs.createdAt))
        .limit(12),
      db
        .select()
        .from(heartbeatRuns)
        .where(
          and(
            eq(heartbeatRuns.companyId, companyId),
            eq(heartbeatRuns.agentId, agentId),
          ),
        )
        .orderBy(desc(heartbeatRuns.createdAt))
        .limit(12),
      db
        .select()
        .from(budgetPolicies)
        .where(
          and(
            eq(budgetPolicies.companyId, companyId),
            eq(budgetPolicies.scopeType, "agent"),
            eq(budgetPolicies.scopeId, agentId),
          ),
        ),
    ]);

    res.json({
      agent: row.agent,
      profile: row.profile,
      // Resolve each subagent's EFFECTIVE toolset (its "skills") — the DB `tools`
      // grant is null for the hand-built agents, which fall back to the static
      // allowlist, so the raw column reads empty. This surfaces what each one can
      // actually do at run time.
      subagents: subagents.map((s) => ({
        ...s,
        effectiveTools: toolsetForSubagent(s).map((t) => ({
          name: t.name,
          description: t.description,
        })),
      })),
      outputs: (await visibleCards(req, companyId, outputs)).map((o) => ({ ...o, body: o.body.slice(0, 400) })),
      runs: await (async () => {
        const mayRead = await runTextReader(req, companyId, [agentId]);
        return runs.map((r) => {
          const { error, summary } = runText(mayRead(agentId), r);
          return { id: r.id, status: r.status, invocationSource: r.invocationSource, triggerDetail: r.triggerDetail, startedAt: r.startedAt, finishedAt: r.finishedAt, error, summary };
        });
      })(),
      budgetPolicies: policies,
    });
  });

  // ---- Helm console: route a request ----------------------------------------
  // Returns immediately with the run id; the engine works in the background
  // and the Console polls the run, so hops stream live as they happen.
  router.post("/tethr/:companyId/route", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const actor = getActorInfo(req);
    const requestText = String(req.body?.request ?? "").trim();
    if (!requestText) {
      res.status(400).json({ error: "request is required" });
      return;
    }
    if (refuseTooLong(res, requestText, CHAT_MESSAGE_MAX, "message")) return;
    const threadId = req.body?.threadId ? String(req.body.threadId) : null;
    if (threadId && !UUID_RE.test(threadId)) {
      res.status(400).json({ error: "threadId isn't a chat id" });
      return;
    }
    // Phase 26.1: a person (the terminal client, the bell's "ask tethr") reaches
    // the chat brain, the same tethr as the app. A new conversation is a side
    // chat, so it shows in the app too. An agent's key gets nothing here (audit
    // A7): no tethr agent calls it, and a key can be made by any sign-in.
    const caller = await requireRight(req, res, db, companyId, "work", "use the chat");
    if (!caller) return;
    // Phase 33: a named chat has to be one this person may write in.
    if (threadId && !(await chatGuard.requireChat(res, companyId, caller, threadId, "write"))) return;
    if (getIntegrations(companyId).assistant.engine === "session") {
      if (threadId) await closeAnswered(caller, companyId, threadId, actor.actorId);
      const ids = await getAssistantRunner(db).send({ companyId, threadId, text: requestText, requestedByUserId: actor.actorId, fromMemberId: caller.memberId });
      if (!threadId) await chats.addSideChat(companyId, ids.threadId, requestText, caller.memberId);
      res.json(ids);
      return;
    }
    const ids = await new Promise<{ routeRunId: string; threadId: string }>(
      (resolve, reject) => {
        routing
          .routeRequest({
            companyId,
            requestText,
            invocationSource: "console",
            requestedByUserId: actor.actorId,
            threadId,
            hopDelayMs: 350,
            onStarted: resolve,
          })
          .catch((err) => {
            logger.warn({ err }, "tethr console route failed");
            reject(err instanceof Error ? err : new Error(String(err)));
          });
      },
    );
    res.json(ids);
  });

  /** A run as the app gets it: who asked is on it by name (run_meta.from, the member id), never by sign-in id (audit A8). */
  const runView = <R extends { requestedByUserId?: string | null }>({ requestedByUserId: _signIn, ...run }: R) => run;

  // Phase 33: a run is a turn of someone's chat. A person sees the runs of chats
  // they may open; an agent's key only the runs no person asked for.
  const visibleRuns = async <R extends { id: string; threadId: string | null; invocationSource: string; requestedByUserId: string | null }>(req: Request, companyId: string, runs: R[]): Promise<R[]> => {
    if (getActorInfo(req).actorType !== "user") return runs.filter((r) => r.invocationSource !== "chat" && !r.requestedByUserId);
    const readable = await chatGuard.own.readable(companyId, await callerOf(req, db, companyId), runs.map((r) => r.threadId ?? r.id));
    return runs.filter((r) => readable.has(r.threadId ?? r.id));
  };

  router.get("/tethr/:companyId/route-runs", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const limit = Math.min(Number(req.query.limit ?? 30), 100);
    res.json((await visibleRuns(req, companyId, await routing.listRouteRuns(companyId, limit))).map(runView));
  });

  router.get("/tethr/:companyId/route-runs/:id", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const found = await routing.getRouteRun(companyId, req.params.id as string);
    const [run] = found ? await visibleRuns(req, companyId, [found]) : [];
    if (!run) {
      res.status(404).json({ error: "Route run not found" });
      return;
    }
    const outputs = await db
      .select()
      .from(tethrOutputs)
      .where(
        and(
          eq(tethrOutputs.companyId, companyId),
          eq(tethrOutputs.routeRunId, run.id),
        ),
      );
    res.json({ ...runView(run), outputs: outputs.map(withoutSignIns) });
  });

  // ---- Chat (phase 17): one ongoing main chat with @tethr + side chats ----------
  // The main chat's thread id is the company id; side chats are threads the
  // user opened on purpose (listed in the instance-dir tethr-chats.json).

  // Phase 33: the caller's own main chat first, then the side chats they may open
  // (theirs, the ones shared with the team, and for admins tethr's own).
  router.get("/tethr/:companyId/chats", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!requirePerson(req, res, "open the chats")) return;
    const caller = await callerOf(req, db, companyId);
    const mainThreadId = await chatGuard.own.mainThreadFor(companyId, caller);
    const side = await chatGuard.own.listFor(companyId, caller);
    const stats = await routing.threadStats(companyId, [...(mainThreadId ? [mainThreadId] : []), ...side.map((c) => c.threadId)]);
    const sideChats = side
      .map((c) => ({ ...c, runCount: stats[c.threadId]?.runCount ?? 0, lastAt: stats[c.threadId]?.lastAt ?? c.createdAt }))
      .sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt));
    const main = mainThreadId ? stats[mainThreadId] : undefined;
    res.json({
      mainThreadId,
      main: { runCount: main?.runCount ?? 0, lastAt: main?.lastAt ?? null },
      sideChats,
      // Phase 35: where the chat's files/ folder shows in the side panel, so a
      // [link](files/…) in an answer opens there (null: no Drive, no panel).
      filesPanelRoot: panelPathFor(FILES_DIR, workspaceDir().dir, mirrorDir()),
    });
  });

  // Open a side chat with its first message: routes it as a new thread, then
  // lists that thread as a side chat titled from the message.
  // Phase 19.1: a file Mark attaches to a chat message. It's saved in the
  // workspace (files/uploads/<date>/) and the message names it, so Claude reads it.
  const attachmentUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: ATTACH_LIMITS.bytes, files: 1 } });
  router.post("/tethr/:companyId/chats/attachments", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const uploader = await requireRight(req, res, db, companyId, "work", "use the chat");
    if (!uploader) return;
    // Phase 33: a file follows its chat. The app names the chat it is for; one the caller can't write in is refused before the file is read.
    const forChat = typeof req.query.thread === "string" && req.query.thread ? req.query.thread : null;
    if (forChat && !UUID_RE.test(forChat)) {
      res.status(400).json({ error: "thread must be a chat's id" });
      return;
    }
    if (forChat && !(await chatGuard.requireChat(res, companyId, uploader, forChat, "write"))) return;
    try {
      await new Promise<void>((resolve, reject) => attachmentUpload.single("file")(req, res, (err: unknown) => (err ? reject(err) : resolve())));
    } catch (err) {
      const tooBig = err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE";
      res.status(tooBig ? 413 : 400).json({ error: tooBig ? "That file is over 20 MB." : "Couldn't read that upload." });
      return;
    }
    const file = (req as Request & { file?: { buffer: Buffer; originalname: string } }).file;
    if (!file) {
      res.status(400).json({ error: "No file was sent." });
      return;
    }
    // Browsers send multipart file names as latin1; restore UTF-8 names.
    const original = Buffer.from(file.originalname, "latin1").toString("utf8");
    const ws = workspaceDir().dir;
    const saved = await saveAttachment(ws, original, file.buffer);
    if ("error" in saved) {
      res.status(422).json({ error: saved.error });
      return;
    }
    await logActivity(db, {
      companyId,
      actorType: "user",
      actorId: getActorInfo(req).actorId,
      action: "tethr_chat_attachment",
      entityType: "company",
      entityId: companyId,
      details: { path: saved.path, size: saved.size, kind: saved.kind },
    }).catch(() => {});
    res.json({ ...saved, panelPath: panelPathFor(saved.path, ws, mirrorDir()) });
  });

  router.post("/tethr/:companyId/chats", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "use the chat");
    if (!caller) return;
    const actor = getActorInfo(req);
    const typed = String(req.body?.request ?? "").trim();
    if (refuseTooLong(res, typed, CHAT_MESSAGE_MAX, "message")) return;
    const files = await validateAttachments(workspaceDir().dir, req.body?.attachments);
    if (!Array.isArray(files)) {
      res.status(400).json({ error: files.error });
      return;
    }
    if (!typed && !files.length) {
      res.status(400).json({ error: "request is required" });
      return;
    }
    const requestText = withAttachments(typed, files);
    const requestedByUserId = actor.actorType === "user" ? actor.actorId : null;
    const ids =
      getIntegrations(companyId).assistant.engine === "session"
        ? await getAssistantRunner(db).send({ companyId, threadId: null, text: requestText, requestedByUserId, fromMemberId: caller.memberId })
        : await new Promise<{ routeRunId: string; threadId: string }>((resolve, reject) => {
            routing
              .routeRequest({
                companyId,
                requestText,
                invocationSource: "console",
                requestedByUserId,
                threadId: null,
                hopDelayMs: 350,
                onStarted: resolve,
              })
              .catch((err) => {
                logger.warn({ err }, "tethr side chat route failed");
                reject(err instanceof Error ? err : new Error(String(err)));
              });
          });
    const chat = await chats.addSideChat(companyId, ids.threadId, typed || files.map((f) => f.split("/").pop()).join(", "), caller.memberId);
    res.json({ ...ids, chat });
  });

  router.delete("/tethr/:companyId/chats/:threadId", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "remove a chat");
    if (!caller) return;
    const threadId = req.params.threadId as string;
    if (!UUID_RE.test(threadId)) {
      res.status(400).json({ error: "threadId must be a uuid" });
      return;
    }
    // A thread that isn't on the list has nothing to take off it, whoever asks.
    const known = await chatGuard.own.accessFor(companyId, caller, threadId);
    if (known.kind === "unlisted" || known.kind === "removed") {
      res.json({ removed: false });
      return;
    }
    const access = await chatGuard.requireChat(res, companyId, caller, threadId, "manage");
    if (!access) return;
    if (access.kind === "main") {
      res.status(400).json({ error: "The main chat can't be removed" });
      return;
    }
    if (access.kind === "agent") {
      res.status(400).json({ error: `${access.agentTag}'s chat stays with ${access.agentTag}: only a side chat can be taken off the list.` });
      return;
    }
    res.json({ removed: await chats.removeSideChat(companyId, threadId) });
  });

  // Phase 33: a side chat is its owner's alone until they share it with the team.
  router.put("/tethr/:companyId/chats/:threadId/share", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "share a chat");
    if (!caller) return;
    const threadId = req.params.threadId as string;
    if (!UUID_RE.test(threadId)) {
      res.status(400).json({ error: "threadId must be a uuid" });
      return;
    }
    if (typeof req.body?.shared !== "boolean") {
      res.status(400).json({ error: "shared must be true or false" });
      return;
    }
    const access = await chatGuard.requireChat(res, companyId, caller, threadId, "manage");
    if (!access) return;
    if (access.kind !== "side") {
      res.status(400).json({ error: "Only a side chat can be shared with the team." });
      return;
    }
    await chats.setSideChatShared(companyId, threadId, req.body.shared);
    await logActivity(db, {
      companyId,
      actorType: "user",
      actorId: getActorInfo(req).actorId,
      action: req.body.shared ? "tethr_chat_shared" : "tethr_chat_unshared",
      entityType: "company",
      entityId: companyId,
      details: { threadId, ...actedBy(caller) },
    }).catch(() => {});
    res.json({ threadId, shared: req.body.shared });
  });

  // A card in the chat (an agent's report, "joined the team", a lesson…) dismissed
  // or brought back by a person. Only cards: a conversation turn can't be hidden.
  router.post("/tethr/:companyId/chats/cards/:runId/dismiss", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "use the chat");
    if (!caller) return;
    const runId = req.params.runId as string;
    if (!UUID_RE.test(runId)) {
      res.status(400).json({ error: "runId must be a uuid" });
      return;
    }
    const [run] = await db
      .select({ id: tethrRouteRuns.id, sourceKey: tethrRouteRuns.sourceKey, threadId: tethrRouteRuns.threadId })
      .from(tethrRouteRuns)
      .where(and(eq(tethrRouteRuns.id, runId), eq(tethrRouteRuns.companyId, companyId)));
    if (!run) {
      res.status(404).json({ error: "No such card" });
      return;
    }
    if (!(await chatGuard.requireChat(res, companyId, caller, run.threadId ?? run.id, "write"))) return;
    if (!CARD_SOURCES.has(run.sourceKey ?? "")) {
      res.status(400).json({ error: "Only cards can be dismissed" });
      return;
    }
    const dismissed = req.body?.dismissed !== false;
    res.json({ dismissed: await chats.setCardDismissed(companyId, runId, dismissed) });
  });

  // A thread's messages for the chat view: the newest runs, oldest first, each
  // with its outputs (so gated items render as inline approval cards).
  router.get("/tethr/:companyId/chats/:threadId/runs", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!requirePerson(req, res, "open a chat")) return;
    const threadId = req.params.threadId as string;
    if (!UUID_RE.test(threadId)) {
      res.status(400).json({ error: "threadId must be a uuid" });
      return;
    }
    // Phase 33: only someone this chat is open to reads its turns.
    if (!(await chatGuard.requireChat(res, companyId, await callerOf(req, db, companyId), threadId, "read"))) return;
    const limit = Math.min(Math.max(Number(req.query.limit ?? 40) || 40, 1), 100);
    const runs = await routing.listThreadRuns(companyId, threadId, limit);
    const outputs = runs.length
      ? await db
          .select()
          .from(tethrOutputs)
          .where(
            and(
              eq(tethrOutputs.companyId, companyId),
              inArray(
                tethrOutputs.routeRunId,
                runs.map((r) => r.id),
              ),
            ),
          )
      : [];
    const ws = workspaceDir().dir;
    const mirror = mirrorDir();
    // Phase 21: idea cards carry their idea (for the Useful / Not now buttons).
    const cardIds = runs.filter((r) => r.sourceKey === "tethr-idea").map((r) => r.id);
    const { tethrIdeas } = await import("@paperclipai/db");
    const ideas = cardIds.length
      ? await db
          .select({ id: tethrIdeas.id, status: tethrIdeas.status, source: tethrIdeas.source, cardRunId: tethrIdeas.cardRunId })
          .from(tethrIdeas)
          .where(and(eq(tethrIdeas.companyId, companyId), inArray(tethrIdeas.cardRunId, cardIds)))
      : [];
    // Phase 26.4: an agent's report card carries Jev's "needs you now / can wait".
    const reportIds = runs.filter((r) => r.sourceKey === "tethr-agent-report").map((r) => r.id);
    const { tethrDecisions } = await import("@paperclipai/db");
    const urgencies = reportIds.length
      ? await db
          .select({ id: tethrDecisions.id, subjectId: tethrDecisions.subjectId, pick: tethrDecisions.pick, mode: tethrDecisions.mode, outcome: tethrDecisions.outcome, correctedTo: tethrDecisions.correctedTo, options: tethrDecisions.options })
          .from(tethrDecisions)
          .where(and(eq(tethrDecisions.companyId, companyId), eq(tethrDecisions.kind, "report.urgency"), inArray(tethrDecisions.subjectId, reportIds)))
      : [];
    // Phase 26.5: lesson cards carry their lesson (Apply / Not for us).
    const lessonCardIds = runs.filter((r) => r.sourceKey === "tethr-lesson").map((r) => r.id);
    const { tethrLessons } = await import("@paperclipai/db");
    const lessonRows = lessonCardIds.length
      ? await db
          .select()
          .from(tethrLessons)
          .where(and(eq(tethrLessons.companyId, companyId), inArray(tethrLessons.cardRunId, lessonCardIds)))
      : [];
    // Phase 26.3: Inbox cards carry their item (for the file / leave / put back buttons).
    const inboxCardIds = runs.filter((r) => r.sourceKey === "tethr-inbox").map((r) => r.id);
    const { tethrInboxItems } = await import("@paperclipai/db");
    const inboxItems = inboxCardIds.length
      ? await db
          .select()
          .from(tethrInboxItems)
          .where(and(eq(tethrInboxItems.companyId, companyId), inArray(tethrInboxItems.cardRunId, inboxCardIds)))
      : [];
    const questionsOfRuns = questionsByRun(companyId, new Set(runs.map((r) => r.id)));
    const checklistsOfRuns = checklistsByRun(companyId, new Set(runs.map((r) => r.id)));
    // Phase 27: an agent's newest report card in this chat carries what it's waiting
    // on a person for (approval cards, questions, missing connections), its sub-team's too.
    const needsYouByCard = await needsYouOnReportCards(db, companyId, runs);
    const waitingOnCreation = await connectionCardsOnCreationTurns(db, companyId, runs, outputs);
    // A connection card whose connection works but the agent isn't given it asks for access instead.
    const allCards = [...[...questionsOfRuns.values()].flat(), ...[...waitingOnCreation.values()].flat(), ...[...needsYouByCard.values()].flatMap((n) => n.questions)];
    const accessIds = new Set((await withAccess(db, companyId, allCards)).filter((q) => q.access).map((q) => q.id));
    const markAccess = <Q extends { id: string }>(q: Q) => ({ ...q, access: accessIds.has(q.id) });
    const dismissed = chats.dismissedCards(companyId);
    // Phase 31: every card says whether the person looking may decide it, and who it waits on if not.
    const waiting = [...needsYouByCard.values()];
    const mark = await cardRights.marker(
      companyId,
      await callerOf(req, db, companyId),
      [...outputs, ...waiting.flatMap((n) => n.approvals)],
      [...allCards, ...[...checklistsOfRuns.values()].flat(), ...waiting.flatMap((n) => n.checklists)],
    );
    res.json(
      runs.map((run) => {
        // Attached files come back as their own list; the bubble shows only the words.
        const { text, files } = run.invocationSource === "chat" ? splitAttachments(run.requestText) : { text: run.requestText, files: [] };
        return {
          ...runView(run),
          requestText: text,
          attachments: files.map((f) => ({ path: f, name: f.split("/").pop() ?? f, kind: attachmentKind(f), panelPath: panelPathFor(f, ws, mirror) })),
          idea: ideas.find((i) => i.cardRunId === run.id) ?? null,
          inbox: inboxItems.find((i) => i.cardRunId === run.id) ?? null,
          urgency: urgencies.find((u) => u.subjectId === run.id) ?? null,
          lesson: lessonRows.find((l) => l.cardRunId === run.id) ?? null,
          // The learner's study card (in its chat, and "Sage learned" in the main chat).
          study: run.sourceKey === STUDY_CARD_SOURCE ? studyCardOf(companyId, run.id) : null,
          outputs: outputs.filter((o) => o.routeRunId === run.id).map(mark.card),
          // Phase 27: questions this turn put to the person, as cards with buttons.
          questions: [...(questionsOfRuns.get(run.id) ?? []), ...(waitingOnCreation.get(run.id) ?? [])].map(markAccess).map(mark.ask),
          // Step-by-step jobs this turn handed the person, ticked off on the card.
          checklists: (checklistsOfRuns.get(run.id) ?? []).map(mark.ask),
          needsYou: needsYouByCard.has(run.id) ? markNeedsYou(needsYouByCard.get(run.id)!, mark, markAccess) : null,
          // A card a person dismissed: the chat leaves it out (what it asked still waits in Needs you).
          dismissed: dismissed.has(run.id),
          // Phase 34: a restart cut this message off; the chat offers "Send again".
          cutOff: isCutOffTurn(run),
        };
      }),
    );
  });

  // Phase 18: send a message into a chat thread. The session engine (default)
  // runs it as a turn of the thread's Claude Code session; "routing" keeps the
  // old multi-agent engine as a rollback switch.
  router.post("/tethr/:companyId/chats/:threadId/messages", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "use the chat");
    if (!caller) return;
    const actor = getActorInfo(req);
    const typed = String(req.body?.text ?? "").trim();
    if (refuseTooLong(res, typed, CHAT_MESSAGE_MAX, "message")) return;
    const files = await validateAttachments(workspaceDir().dir, req.body?.attachments);
    if (!Array.isArray(files)) {
      res.status(400).json({ error: files.error });
      return;
    }
    if (!typed && !files.length) {
      res.status(400).json({ error: "text is required" });
      return;
    }
    const text = withAttachments(typed, files);
    const threadId = req.params.threadId as string;
    if (!UUID_RE.test(threadId)) {
      res.status(400).json({ error: "threadId must be a uuid" });
      return;
    }
    if (!(await chatGuard.requireChat(res, companyId, caller, threadId, "write"))) return;
    const requestedByUserId = actor.actorType === "user" ? actor.actorId : null;
    if (getIntegrations(companyId).assistant.engine === "routing") {
      const ids = await new Promise<{ routeRunId: string; threadId: string }>((resolve, reject) => {
        routing
          .routeRequest({ companyId, requestText: text, invocationSource: "console", requestedByUserId, threadId, hopDelayMs: 350, onStarted: resolve })
          .catch((err) => reject(err instanceof Error ? err : new Error(String(err))));
      });
      res.json(ids);
      return;
    }
    // Writing in the chat instead of tapping a card is an answer too.
    await closeAnswered(caller, companyId, threadId, actor.actorId);
    res.json(await getAssistantRunner(db).send({ companyId, threadId, text, requestedByUserId, fromMemberId: caller.memberId }));
  });

  // Phase 27: answer a question tethr or an agent asked as a card. The answer goes
  // into the chat it was asked in, as the person's own message; it grants nothing
  // by itself (anything outward still gets its own approval card).
  router.post("/tethr/:companyId/questions/:id/answer", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "answer a question");
    if (!caller) return;
    if (refuseTooLong(res, req.body?.comment, QUESTION_LIMITS.comment, "comment")) return;
    const actor = getActorInfo(req);
    const userId = actor.actorType === "user" ? actor.actorId : null;
    try {
      // Phase 35: one path for every door (a reply in Slack answers the same way).
      const answerer = { role: caller.role, memberId: caller.memberId, name: caller.name, by: actor.actorId, userId };
      const { question, startedTasks, ids } = await answerQuestionAs(db, companyId, answerer, req.params.id as string, { choice: req.body?.choice, comment: req.body?.comment });
      // Work that was waiting on it has started: the news rides along as a note, not as a second turn.
      if (startedTasks > 0 || !ids) {
        res.json({ question, startedTasks, threadId: question.threadId, routeRunId: null });
        return;
      }
      res.json({ question, ...ids });
    } catch (err) {
      if (err instanceof AnswerRefused) {
        if (err.status === 403) refuse(res, err.message);
        else res.status(409).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  // A checklist tethr or an agent handed the person: tick steps as they go. Ticking
  // the last one tells that chat, as the person's own message, so it can check it took.
  router.post("/tethr/:companyId/checklists/:id/steps/:stepId", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "tick a checklist");
    if (!caller) return;
    const actor = getActorInfo(req);
    if (typeof req.body?.done !== "boolean") {
      res.status(400).json({ error: "done must be true or false" });
      return;
    }
    const list = getChecklist(companyId, req.params.id as string);
    if (list && !(await mayAnswer(caller, companyId, list, res))) return;
    let result;
    try {
      result = await setChecklistStep(companyId, req.params.id as string, req.params.stepId as string, req.body.done);
    } catch (err) {
      if (err instanceof ChecklistInputError) {
        res.status(409).json({ error: err.message });
        return;
      }
      throw err;
    }
    if (!result.finished) {
      res.json({ checklist: result.checklist, routeRunId: null });
      return;
    }
    const ids = await sendCardAnswer(caller, companyId, result.checklist.threadId, checklistDoneText(result.checklist), actor.actorType === "user" ? actor.actorId : null);
    res.json({ checklist: result.checklist, ...ids });
  });

  // Put a checklist away unfinished. No turn: its chat hears it in a note next time.
  router.post("/tethr/:companyId/checklists/:id/dismiss", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "put a checklist away");
    if (!caller) return;
    const list = getChecklist(companyId, req.params.id as string);
    if (!list) {
      res.status(404).json({ error: "Checklist not found" });
      return;
    }
    if (!(await mayAnswer(caller, companyId, list, res))) return;
    try {
      const checklist = await dismissChecklist(companyId, req.params.id as string);
      await chats.addNote(companyId, checklist.threadId, checklistDismissedNote(checklist)).catch(logFailure("noting a put-away checklist"));
      res.json({ checklist });
    } catch (err) {
      if (err instanceof ChecklistInputError) {
        res.status(409).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  // Phase 37 (Mark: "if I hit ask paid agents… it doesn't dismiss the card then I have to hit not now"):
  // asking a checklist's chat about it closes the card, the way a comment closes an approval card. The
  // question goes in as the person's answer to the card; if it can't, it waits as a note.
  router.post("/tethr/:companyId/checklists/:id/ask", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "ask about a checklist");
    if (!caller) return;
    const actor = getActorInfo(req);
    const message = String(req.body?.message ?? "").trim();
    if (!message) {
      res.status(400).json({ error: "Write your question first." });
      return;
    }
    if (refuseTooLong(res, message, CARD_NOTE_MAX, "question")) return;
    const list = getChecklist(companyId, req.params.id as string);
    if (!list) {
      res.status(404).json({ error: "Checklist not found" });
      return;
    }
    if (!(await mayAnswer(caller, companyId, list, res))) return;
    let checklist;
    try {
      checklist = await dismissChecklist(companyId, list.id, { asked: true });
    } catch (err) {
      if (err instanceof ChecklistInputError) {
        res.status(409).json({ error: err.message });
        return;
      }
      throw err;
    }
    await chats.addNote(companyId, checklist.threadId, checklistAskedNote(checklist)).catch(logFailure("noting a checklist closed by a question"));
    try {
      const ids = await sendCardAnswer(caller, companyId, checklist.threadId, checklistAskText(checklist, message), actor.actorType === "user" ? actor.actorId : null);
      res.json({ checklist, ...ids });
    } catch (err) {
      logger.warn({ err, companyId, checklistId: checklist.id }, "tethr: a question about a checklist couldn't be sent; kept as a note");
      await chats.addNote(companyId, checklist.threadId, checklistAskFallbackNote(checklist, message));
      res.json({ checklist, routeRunId: null, threadId: checklist.threadId });
    }
  });

  // Phase 27: a message sent while tethr is still working waits its turn. Until it
  // starts, the person who sent it can change its words or take it back.
  const waitingMessage = async (req: Request, res: Response): Promise<{ companyId: string; runId: string } | null> => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "use the chat");
    if (!caller) return null;
    const runId = req.params.runId as string;
    const [run] = await db.select().from(tethrRouteRuns).where(and(eq(tethrRouteRuns.id, runId), eq(tethrRouteRuns.companyId, companyId)));
    if (!run) {
      res.status(404).json({ error: "Message not found" });
      return null;
    }
    // Only a person's own message: a turn tethr started (a task, a check-in) isn't theirs to rewrite.
    if (run.invocationSource !== "chat" || !isTethrPersonTurn(run.sourceKey)) {
      res.status(409).json({ error: "Only a message you sent can be changed." });
      return null;
    }
    // Phase 33: only its sender, in a chat they can still write in. A message with nobody on record is the chat owner's.
    const access = await chatGuard.requireChat(res, companyId, caller, run.threadId ?? run.id, "write");
    if (!access) return null;
    const sender = run.requestedByMemberId ? canChangeMessage(caller, { fromMemberId: run.requestedByMemberId }) : access.manage;
    if (!sender) return refuse(res, "Only the person who sent this message can change it.");
    return { companyId, runId };
  };
  const ALREADY_STARTED = "tethr has already started on this one.";
  const MAX_CHAT_MESSAGE_CHARS = 40_000;

  router.patch("/tethr/:companyId/chat-turns/:runId", async (req, res) => {
    const target = await waitingMessage(req, res);
    if (!target) return;
    const text = String(req.body?.text ?? "").trim();
    if (!text) {
      res.status(400).json({ error: "text is required" });
      return;
    }
    if (text.length > MAX_CHAT_MESSAGE_CHARS) {
      res.status(400).json({ error: "That message is too long." });
      return;
    }
    if (!(await getAssistantRunner(db).editQueued(target.runId, text))) {
      res.status(409).json({ error: ALREADY_STARTED });
      return;
    }
    res.json({ ok: true });
  });

  router.delete("/tethr/:companyId/chat-turns/:runId", async (req, res) => {
    const target = await waitingMessage(req, res);
    if (!target) return;
    if (!(await getAssistantRunner(db).cancelQueued(target.runId))) {
      res.status(409).json({ error: ALREADY_STARTED });
      return;
    }
    res.json({ ok: true });
  });

  router.post("/tethr/:companyId/chat-turns/:runId/stop", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "use the chat");
    if (!caller) return;
    const runId = req.params.runId as string;
    const [run] = UUID_RE.test(runId) ? await db.select().from(tethrRouteRuns).where(and(eq(tethrRouteRuns.id, runId), eq(tethrRouteRuns.companyId, companyId))) : [];
    if (!run) {
      res.status(404).json({ error: "Turn not found" });
      return;
    }
    if (!(await chatGuard.requireChat(res, companyId, caller, run.threadId ?? run.id, "write"))) return;
    res.json({ stopped: await getAssistantRunner(db).stop(runId) });
  });

  // Start the thread's Claude session over (the chat history stays on screen).
  // The new session gets no recap of the old turns, so it hasn't seen connector
  // data and web pages are free again.
  router.post("/tethr/:companyId/chats/:threadId/reset", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "use the chat");
    if (!caller) return;
    const threadId = req.params.threadId as string;
    if (!UUID_RE.test(threadId)) {
      res.status(400).json({ error: "threadId must be a uuid" });
      return;
    }
    if (!(await chatGuard.requireChat(res, companyId, caller, threadId, "manage"))) return;
    await chats.startOver(companyId, threadId);
    res.json({ reset: true });
  });

  // Memory (phase 25): routes/tethr-memory.ts.

  // ---- Integrations (phase 18.4): connector modes, rules, chat model/engine ----
  router.get("/tethr/:companyId/integrations", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const cfg = getIntegrations(companyId);
    const seen = cfg.discovered?.connectors ?? {};
    const labels = [...new Set([...KNOWN_CONNECTORS.map((k) => k.label), ...Object.keys(seen), ...Object.keys(cfg.connectors)])];
    const jev = await jevHealth();
    const jevNote =
      jev === "ok" ? "Jev is connected." : jev === "missing" ? "Jev isn't set up yet: add TYPESAFE_API_KEY on the Environment page." : `Jev: ${jevHealthText(jev)}`;
    const roster = await teamService(db).list(companyId);
    // Phase 33: whose each connection is. An agent's key learns nothing about people's logins.
    const whose = getActorInfo(req).actorType === "user" ? await connectionOwnersView(db, companyId, await callerOf(req, db, companyId), labels) : null;
    res.json({
      defaultMode: cfg.defaultMode,
      internalAddresses: cfg.internalAddresses,
      shell: cfg.shell,
      alertsToSlack: cfg.alertsToSlack === true,
      assistant: cfg.assistant,
      team: cfg.team,
      workspace: workspaceDir(),
      connectors: labels.map((label) => {
        const known = KNOWN_CONNECTORS.find((k) => k.label === label);
        return {
          label,
          mode: modeFor(cfg, label),
          explicit: Boolean(cfg.connectors[label]),
          scope: cfg.connectors[label]?.scope ?? "",
          blurb:
            label === TETHR_TOOLS_LABEL
              ? `${known?.blurb ?? ""} ${jevNote}`.trim()
              : (known?.blurb ?? "Connected through your Claude account."),
          scopeHint: known?.scopeHint ?? null,
          toolsKnown: known?.tools ?? 0,
          toolsSeen: seen[label]?.length ?? 0,
          // What it may do on its own once it's on Automatic, and which of those kinds it can do at all.
          autonomy: autonomyFor(cfg, label),
          kinds: kindsForConnector(label),
          // tethr can read this account's planned spend (the cap is checked against the account).
          readsAccount: !!spendAdapterFor(label),
          // The agent that owns this connection (facts/owners.ts), and the agents that could.
          owner: ((o) => (o ? { tag: o.tag, name: o.name, explicit: o.explicit } : null))(connectionOwner(cfg, roster, label)),
          couldOwn: roster.filter((a) => canOwn(a, label)).map((a) => a.tag),
          // The company's, or a person's (and then which logins have it, whose they are, and who it is lent to).
          provider: whose?.byLabel[label]?.provider ?? null,
          viaCompanyKey: whose?.byLabel[label]?.viaCompanyKey ?? false,
          logins: whose?.byLabel[label]?.logins ?? [],
          // The agents that have it as a tool: who it could be lent to.
          usedBy: roster.filter((a) => a.connectors.includes(label)).map((a) => a.tag),
        };
      }),
      // For admins: what each person has connected, by name only.
      people: whose?.people ?? [],
      discoveredAt: cfg.discovered?.at ?? null,
    });
  });

  // One connector's spending against its cap, and what tethr did there lately.
  router.get("/tethr/:companyId/integrations/:label/activity", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const label = String(req.params.label ?? "").slice(0, 80);
    const cfg = getIntegrations(companyId);
    const adapter = spendAdapterFor(label);
    let planned: { amount: number; currency: string } | null = null;
    let plannedError: string | null = null;
    if (adapter) {
      try {
        planned = await adapter.plannedMonthly();
      } catch (err) {
        plannedError = err instanceof Error ? err.message.slice(0, 200) : "couldn't read the account";
      }
    }
    const setBy = await budgetSetBy(db, companyId, label).catch(() => null);
    res.json({
      label,
      // The approved monthly budget: one per connection, for tethr and every agent that uses it.
      cap: autonomyFor(cfg, label).spend.monthlyCapUsd,
      capSetBy: setBy ? { by: setBy.by, at: setBy.at.toISOString() } : null,
      planned,
      plannedError,
      spentThisMonth: spentThisMonth(companyId, label),
      recent: recentConnectorChanges(companyId, label, 20),
    });
  });

  // ---- Environment (phase 19.2): the instance .env, like a hosting dashboard ----
  // Instance admins only (a person, never an agent). Listing never returns a
  // value; a value comes back only from the explicit reveal POST.
  const requireEnvAdmin = (req: Request, res: Response): boolean => {
    assertCompanyAccess(req, req.params.companyId as string);
    if (isInstanceAdmin(req)) return true;
    res.status(403).json({ error: "Only an instance admin can see or change the environment." });
    return false;
  };
  const logEnv = (req: Request, action: string, key: string) =>
    logActivity(db, {
      companyId: req.params.companyId as string,
      actorType: "user",
      actorId: getActorInfo(req).actorId,
      action,
      entityType: "company",
      entityId: req.params.companyId as string,
      details: { key }, // the name only, never the value
    }).catch(() => {});

  router.get("/tethr/:companyId/env", async (req, res) => {
    if (!requireEnvAdmin(req, res)) return;
    const env = await envFile.listEnv();
    const have = new Set(env.entries.map((e) => e.key));
    const suggestions = (await envFile.envSuggestions()).filter((s) => !have.has(s.key));
    res.json({ ...env, suggestions });
  });

  router.post("/tethr/:companyId/env/reveal", async (req, res) => {
    if (!requireEnvAdmin(req, res)) return;
    const key = String(req.body?.key ?? "");
    const value = await envFile.readEnvValue(key);
    if (value === null) {
      res.status(404).json({ error: `${key} isn't in the file.` });
      return;
    }
    await logEnv(req, "tethr_env_revealed", key);
    res.setHeader("Cache-Control", "no-store");
    res.json({ key, value });
  });

  router.put("/tethr/:companyId/env", async (req, res) => {
    if (!requireEnvAdmin(req, res)) return;
    const key = String(req.body?.key ?? "").trim();
    const value = typeof req.body?.value === "string" ? req.body.value : "";
    const result = await envFile.setEnv(key, value);
    if ("error" in result) {
      res.status(400).json({ error: result.error });
      return;
    }
    await logEnv(req, "tethr_env_updated", key);
    // A key an agent was waiting on (the Google Ads settings, say) starts what waited.
    const { recheckConnections } = await import("../tethr/team-needs.js");
    await recheckConnections(db, req.params.companyId as string).catch(() => {});
    res.json({ ok: true });
  });

  router.delete("/tethr/:companyId/env/:key", async (req, res) => {
    if (!requireEnvAdmin(req, res)) return;
    const key = req.params.key as string;
    const result = await envFile.deleteEnv(key);
    if ("error" in result) {
      res.status(400).json({ error: result.error });
      return;
    }
    await logEnv(req, "tethr_env_deleted", key);
    res.json({ ok: true });
  });

  // ---- Fresh-start wipe (phase 20.0) --------------------------------------------
  // Inert unless TETHR_ALLOW_RESET=true. Instance admins only. The run needs a
  // fresh database backup (core POST /instance/database-backups) and a typed
  // confirmation naming the companies.
  const requireResetAdmin = (req: Request, res: Response): boolean => {
    if (!resetAllowed()) {
      res.status(404).json({ error: "Not found" });
      return false;
    }
    if (isInstanceAdmin(req)) return true;
    res.status(403).json({ error: "Only an instance admin can do this." });
    return false;
  };
  const prefixesOf = (raw: unknown) =>
    String(raw ?? "")
      .split(",")
      .map((p) => p.trim().toUpperCase())
      .filter((p) => /^[A-Z0-9]{1,10}$/.test(p));

  router.get("/tethr/admin/reset/plan", async (req, res) => {
    if (!requireResetAdmin(req, res)) return;
    res.json(await planReset(db, prefixesOf(req.query.prefixes)));
  });

  router.post("/tethr/admin/reset", async (req, res) => {
    if (!requireResetAdmin(req, res)) return;
    const prefixes = prefixesOf(req.body?.prefixes);
    if (!prefixes.length || req.body?.confirm !== `WIPE ${prefixes.join(",")}`) {
      res.status(400).json({ error: `Confirm with "WIPE ${prefixes.join(",") || "<prefixes>"}".` });
      return;
    }
    const backupFile = String(req.body?.backupFile ?? "");
    const { recentDatabaseBackup } = await import("../tethr/backup.js");
    if (!backupFile || !(await recentDatabaseBackup(backupFile))) {
      res.status(400).json({ error: "Take a database backup first (one of the server's own backups, under an hour old) and pass its backupFile." });
      return;
    }
    const result = await runReset(db, prefixes);
    // A fresh Wandr with only @tethr, right away (a restart also does this).
    const seeded = await seedTethrCore(db).catch((err) => ({ error: err instanceof Error ? err.message : String(err) }));
    logger.warn({ prefixes, result, backupFile }, "[tethr] fresh-start wipe ran");
    res.json({ ...result, backupFile, seeded });
  });

  // ---- Goals, setup (onboarding) and ideas (phases 20-21): routes/tethr-setup.ts ----
  router.use(tethrSetupRoutes(db));
  // ---- tethr's team of agents (phase 23): routes/tethr-team.ts ----
  router.use(tethrTeamRoutes(db));
  router.use(tethrModelRoutes(db));
  router.use(tethrBrainRoutes(db));
  router.use(tethrMemoryRoutes(db));
  router.use(tethrGrowthMapRoutes(db));
  router.use(tethrDecisionRoutes(db));
  router.use(tethrInboxRoutes(db));
  router.use(tethrLearningRoutes(db));
  router.use(tethrFactsRoutes(db));
  router.use(tethrActivityRoutes(db));
  router.use(tethrStoresRoutes(db));
  router.use(tethrConnectionRoutes(db));

  router.put("/tethr/:companyId/integrations", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const actor = getActorInfo(req);
    if (actor.actorType !== "user") {
      res.status(403).json({ error: "Only a person can change integrations" });
      return;
    }
    const caller = await requireRight(req, res, db, companyId, "integrations");
    if (!caller) return;
    const patch = sanitizeIntegrationsPatch((req.body ?? {}) as Record<string, unknown>);
    const current = getIntegrations(companyId);
    // Each connector's patch fills in from what it has now (the default mode included), so changing only its autonomy or its owner keeps its mode.
    if (patch.connectors) {
      patch.connectors = Object.fromEntries(
        Object.entries(patch.connectors).map(([label, p]) => [label, { ...(current.connectors[label] ?? { mode: modeFor(current, label) }), ...p }]),
      ) as typeof patch.connectors;
    }
    if (patch.assistant) patch.assistant = { ...current.assistant, ...patch.assistant };
    // An owner is an agent on the team that has the connection (a lead or a solo agent).
    const named = Object.entries(patch.connectors ?? {}).filter(([, p]) => typeof p.owner === "string");
    if (named.length) {
      const roster = await teamService(db).list(companyId);
      const bad = named.find(([label, p]) => !roster.some((a) => a.tag === p.owner && canOwn(a, label)));
      if (bad) {
        res.status(400).json({ error: `${bad[1].owner} can't own ${bad[0]}: the owner is a lead or solo agent that has it as one of its tools.` });
        return;
      }
    }
    const cfg = await updateIntegrations(companyId, patch);
    await recordIntegrationsChanges(db, companyId, current, cfg, actor.actorId, caller.name).catch(logFailure("recording Integrations changes"));
    await logActivity(db, {
      companyId,
      actorType: "user",
      actorId: actor.actorId,
      action: "tethr_integrations_updated",
      entityType: "company",
      entityId: companyId,
      details: { patch, ...actedBy(caller) },
    }).catch(() => {});
    const { recheckConnections } = await import("../tethr/team-needs.js");
    await recheckConnections(db, companyId).catch(() => {});
    res.json({ ok: true, defaultMode: cfg.defaultMode });
  });

  router.get("/tethr/:companyId/chat-engine", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    res.json(getIntegrations(companyId).assistant);
  });

  router.post("/tethr/:companyId/chat-engine", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "integrations", "switch the chat engine"))) return;
    const engine = req.body?.engine === "routing" ? "routing" : "session";
    // Same validation as the Integrations page (model names only).
    const { assistant } = sanitizeIntegrationsPatch({ assistant: { engine, model: req.body?.model } });
    const cfg = await updateIntegrations(companyId, { assistant: { ...getIntegrations(companyId).assistant, ...assistant } });
    res.json(cfg.assistant);
  });

  // ---- Queue (gated outputs) --------------------------------------------------
  router.get("/tethr/:companyId/outputs", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const status = req.query.status ? String(req.query.status) : undefined;
    const outputs = await visibleCards(req, companyId, await gating.listOutputs(companyId, { status }));
    const mark = await cardRights.marker(companyId, await callerOf(req, db, companyId), outputs, []);
    res.json(
      outputs.map((o) => mark.card({ ...o, body: undefined, preview: o.body.slice(0, 320) })),
    );
  });

  router.get("/tethr/:companyId/outputs/:id", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const found = await gating.getOutput(companyId, req.params.id as string);
    const [output] = found ? await visibleCards(req, companyId, [found]) : [];
    if (!output) {
      res.status(404).json({ error: "Output not found" });
      return;
    }
    let approval = null;
    if (output.approvalId) {
      const [row] = await db
        .select({ id: approvals.id, status: approvals.status, decisionNote: approvals.decisionNote, decidedByUserId: approvals.decidedByUserId, decidedAt: approvals.decidedAt, createdAt: approvals.createdAt })
        .from(approvals)
        .where(eq(approvals.id, output.approvalId))
        .limit(1);
      // Who decided is on the card by name (meta.decidedBy); a sign-in's id stays here (audit A8).
      approval = row ? { ...row, decidedByUserId: shownReviewer(row.decidedByUserId) } : null;
    }
    let subagent = null;
    if (output.subagentId) {
      const [row] = await db
        .select()
        .from(tethrSubagents)
        .where(eq(tethrSubagents.id, output.subagentId))
        .limit(1);
      subagent = row ?? null;
    }
    // Revision lineage: ancestors and descendants of this draft.
    const revisions = await db
      .select({
        id: tethrOutputs.id,
        title: tethrOutputs.title,
        status: tethrOutputs.status,
        revisionNumber: tethrOutputs.revisionNumber,
        revisionOfId: tethrOutputs.revisionOfId,
        createdAt: tethrOutputs.createdAt,
      })
      .from(tethrOutputs)
      .where(
        and(
          eq(tethrOutputs.companyId, companyId),
          or(
            eq(tethrOutputs.id, output.id),
            eq(tethrOutputs.revisionOfId, output.id),
            output.revisionOfId
              ? or(
                  eq(tethrOutputs.id, output.revisionOfId),
                  eq(tethrOutputs.revisionOfId, output.revisionOfId),
                )!
              : eq(tethrOutputs.id, output.id),
          )!,
        ),
      )
      .orderBy(tethrOutputs.revisionNumber);
    const mark = await cardRights.marker(companyId, await callerOf(req, db, companyId), [output], []);
    res.json({ output: mark.card(output), approval, subagent, revisions });
  });

  // Send a draft back to its producing subagent for a revision.
  router.post("/tethr/:companyId/outputs/:id/revise", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "send work back for a revision");
    if (!caller) return;
    if (!(await mayDecide(caller, companyId, req.params.id as string, res))) return;
    try {
      const result = await worker.reviseOutput({
        companyId,
        outputId: req.params.id as string,
        note: req.body?.note ? String(req.body.note) : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post("/tethr/:companyId/outputs/:id/decide", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const actor = getActorInfo(req);
    const decision = String(req.body?.decision ?? "");
    if (!["approve", "reject", "request_changes"].includes(decision)) {
      res.status(400).json({ error: "decision must be approve | reject | request_changes" });
      return;
    }
    if (actor.actorType !== "user") {
      res.status(403).json({ error: "Only humans decide gated output" });
      return;
    }
    const caller = await requireRight(req, res, db, companyId, "work", "decide a card");
    if (!caller) return;
    if (refuseTooLong(res, req.body?.note, CARD_NOTE_MAX, "note")) return;
    if (!(await mayDecide(caller, companyId, req.params.id as string, res, { approving: decision === "approve" }))) return;
    try {
      const updated = await gating.decide({
        companyId,
        outputId: req.params.id as string,
        decision: decision as "approve" | "reject" | "request_changes",
        reviewer: actor.actorId,
        decidedBy: deciderOf(caller),
        note: req.body?.note ? String(req.body.note) : undefined,
      });
      // Auto-revise: the agent picks the note up and produces v(n+1)
      // (TETHR_AUTO_REVISE=false disables; the Queue also has a manual button).
      if (decision === "request_changes" && updated?.kind !== "external_action" && updated?.kind !== "skill_change" && updated?.kind !== "memory_change" && process.env.TETHR_AUTO_REVISE !== "false") {
        void worker
          .reviseOutput({ companyId, outputId: req.params.id as string })
          .catch((err) => logger.warn({ err }, "tethr auto-revise failed"));
      }
      res.json(updated);
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // A comment on a pending card closes it the way Approve and Reject do (nothing it
  // asked for runs), and goes into the chat that asked as the person's message.
  router.post("/tethr/:companyId/outputs/:id/comment", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "comment on a card");
    if (!caller) return;
    if (!(await mayDecide(caller, companyId, req.params.id as string, res))) return;
    const actor = getActorInfo(req);
    const comment = String(req.body?.comment ?? "").trim();
    if (!comment) {
      res.status(400).json({ error: "Write a comment first." });
      return;
    }
    if (comment.length > CARD_COMMENT_MAX) {
      res.status(400).json({ error: `A comment is at most ${CARD_COMMENT_MAX} characters.` });
      return;
    }
    let closed;
    try {
      closed = await gating.commentOnOutput({ companyId, outputId: req.params.id as string, reviewer: actor.actorId, decidedBy: deciderOf(caller), comment });
    } catch (err) {
      // A card that's gone or already decided, or one with no chat to send it to. Anything else is a real error.
      if (!(err instanceof CardCommentError)) throw err;
      res.status(409).json({ error: err.message });
      return;
    }
    // The card is closed now, so the comment must not be lost: if it can't go in as a message, it waits as a
    // note that the chat's next turn reads.
    try {
      const ids = await sendCardAnswer(caller, companyId, closed.threadId, cardCommentText(closed.output?.title ?? "", comment), actor.actorType === "user" ? actor.actorId : null);
      res.json({ output: closed.output, ...ids });
    } catch (err) {
      logger.warn({ err, companyId, outputId: req.params.id }, "tethr: a card comment couldn't be sent; kept as a note");
      await chats.addNote(companyId, closed.threadId, cardCommentFallbackNote(comment));
      res.json({ output: closed.output, routeRunId: null, threadId: closed.threadId });
    }
  });

  // ---- Drive -------------------------------------------------------------------
  router.get("/tethr/:companyId/drive", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const parentId = req.query.parentId ? String(req.query.parentId) : null;
    res.json(await drive.listChildren(companyId, parentId));
  });

  router.get("/tethr/:companyId/drive/node/:nodeId", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const node = await drive.getNode(companyId, req.params.nodeId as string);
    if (!node) {
      res.status(404).json({ error: "Node not found" });
      return;
    }
    const versions = await drive.listVersions(companyId, node.id);
    res.json({ node, versions });
  });

  router.get("/tethr/:companyId/drive/node/:nodeId/content", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const node = await drive.getNode(companyId, req.params.nodeId as string);
    if (!node) {
      res.status(404).json({ error: "Node not found" });
      return;
    }
    const versionId = req.query.versionId
      ? String(req.query.versionId)
      : node.currentVersionId;
    if (!versionId) {
      res.status(404).json({ error: "No content versions" });
      return;
    }
    const read = await drive.readVersion(companyId, versionId);
    if (!read) {
      res.status(404).json({ error: "Version not found" });
      return;
    }
    res.json({
      versionId: read.version.id,
      versionNumber: read.version.versionNumber,
      contentType: read.version.contentType,
      content: read.content.toString("utf8"),
    });
  });

  router.post("/tethr/:companyId/drive/file", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "work", "change the Drive"))) return;
    const actor = getActorInfo(req);
    const { path: drivePath, content, tags, note } = req.body ?? {};
    if (typeof drivePath !== "string" || typeof content !== "string") {
      res.status(400).json({ error: "path and content are required" });
      return;
    }
    const result = await drive.putFile({
      companyId,
      path: drivePath,
      content,
      tags: Array.isArray(tags) ? tags.map(String) : undefined,
      note: note ? String(note) : undefined,
      createdByTag: actor.actorId,
    });
    res.json(result);
  });

  router.post("/tethr/:companyId/drive/node/:nodeId/tags", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "work", "change the Drive"))) return;
    const tags = Array.isArray(req.body?.tags) ? req.body.tags.map(String) : [];
    const updated = await drive.setTags(companyId, req.params.nodeId as string, tags);
    if (!updated) {
      res.status(404).json({ error: "Node not found" });
      return;
    }
    res.json(updated);
  });

  router.post(
    "/tethr/:companyId/drive/node/:nodeId/permissions",
    async (req, res) => {
      const companyId = req.params.companyId as string;
      assertCompanyAccess(req, companyId);
      if (!(await requireRight(req, res, db, companyId, "work", "change the Drive"))) return;
      const { owner, read, write } = req.body ?? {};
      if (typeof owner !== "string" || !Array.isArray(read) || !Array.isArray(write)) {
        res.status(400).json({ error: "owner, read[], write[] are required" });
        return;
      }
      const updated = await drive.setPermissions(
        companyId,
        req.params.nodeId as string,
        { owner, read: read.map(String), write: write.map(String) },
      );
      if (!updated) {
        res.status(404).json({ error: "Node not found" });
        return;
      }
      res.json(updated);
    },
  );

  // File-manager mutations — manual, human-driven. Agents never hit these; they
  // only ever putFile into their own folders.
  router.post("/tethr/:companyId/drive/folder", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "work", "change the Drive"))) return;
    const actor = getActorInfo(req);
    const { parentId, name } = req.body ?? {};
    if (typeof name !== "string" || !name.trim()) {
      res.status(400).json({ error: "name is required" });
      return;
    }
    try {
      const node = await drive.createFolder(
        companyId,
        parentId == null ? null : String(parentId),
        name,
        actor.actorId,
      );
      res.json(node);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post("/tethr/:companyId/drive/node/:nodeId/move", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "work", "change the Drive"))) return;
    const actor = getActorInfo(req);
    const body = req.body ?? {};
    // newParentId: omit to keep parent (rename), null to move to root.
    const opts: { newParentId?: string | null; newName?: string; actorTag: string } = {
      actorTag: actor.actorId,
    };
    if ("newParentId" in body) {
      opts.newParentId = body.newParentId == null ? null : String(body.newParentId);
    }
    if (typeof body.newName === "string") opts.newName = body.newName;
    try {
      const node = await drive.moveNode(companyId, req.params.nodeId as string, opts);
      if (!node) {
        res.status(404).json({ error: "Node not found" });
        return;
      }
      res.json(node);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post("/tethr/:companyId/drive/node/:nodeId/archive", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "work", "change the Drive"))) return;
    const actor = getActorInfo(req);
    try {
      const node = await drive.archiveNode(
        companyId,
        req.params.nodeId as string,
        actor.actorId,
      );
      if (!node) {
        res.status(404).json({ error: "Node not found" });
        return;
      }
      res.json(node);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- Runs / heartbeats ----------------------------------------------------
  router.get("/tethr/:companyId/runs", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);

    const [routineRows, triggerRows, runRows, profiles] = await Promise.all([
      db.select().from(routines).where(eq(routines.companyId, companyId)),
      db
        .select()
        .from(routineTriggers)
        .where(eq(routineTriggers.companyId, companyId)),
      db
        .select({
          run: heartbeatRuns,
          agentName: agents.name,
          agentIcon: agents.icon,
        })
        .from(heartbeatRuns)
        .innerJoin(agents, eq(heartbeatRuns.agentId, agents.id))
        .where(eq(heartbeatRuns.companyId, companyId))
        .orderBy(desc(heartbeatRuns.createdAt))
        .limit(60),
      org.listProfiles(companyId),
    ]);

    const profileByAgentId = new Map(
      profiles.map((p) => [p.agent.id, p.profile]),
    );
    const mayRead = await runTextReader(req, companyId, runRows.map(({ run }) => run.agentId));
    res.json({
      schedules: routineRows.map((r) => {
        const trigger = triggerRows.find((t) => t.routineId === r.id);
        const profile = r.assigneeAgentId
          ? profileByAgentId.get(r.assigneeAgentId)
          : null;
        return {
          routineId: r.id,
          title: r.title,
          description: r.description,
          status: r.status,
          agentId: r.assigneeAgentId,
          agentTag: profile?.tag ?? null,
          cron: trigger?.cronExpression ?? null,
          timezone: trigger?.timezone ?? null,
          enabled: trigger?.enabled ?? false,
          nextRunAt: trigger?.nextRunAt ?? null,
        };
      }),
      runs: runRows.map(({ run, agentName, agentIcon }) => ({
        id: run.id,
        agentId: run.agentId,
        agentName,
        agentIcon,
        agentTag: profileByAgentId.get(run.agentId)?.tag ?? null,
        status: run.status,
        invocationSource: run.invocationSource,
        triggerDetail: run.triggerDetail,
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
        ...runText(mayRead(run.agentId), run),
      })),
    });
  });

  // Manual "run now": executes the agent's standing heartbeat chain through
  // the routing engine, synchronously, recording a real heartbeat run row.
  router.post("/tethr/:companyId/agents/:agentId/run-now", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "team", "start an agent's run by hand"))) return;
    const actor = getActorInfo(req);
    const agentId = req.params.agentId as string;
    const row = await org.getProfileByAgentId(companyId, agentId);
    if (!row) {
      res.status(404).json({ error: "No Tethr profile for this agent" });
      return;
    }
    const config = (row.agent.adapterConfig ?? {}) as Record<string, unknown>;
    const requestText =
      (typeof req.body?.request === "string" && req.body.request.trim()) ||
      (typeof config.heartbeatRequest === "string" && config.heartbeatRequest) ||
      `Run the standing heartbeat for ${row.profile.tag}.`;
    const chain = Array.isArray(config.subagentChain)
      ? (config.subagentChain as string[])
      : undefined;

    const startedAt = new Date();
    const [run] = await db
      .insert(heartbeatRuns)
      .values({
        companyId,
        agentId,
        invocationSource: "on_demand",
        triggerDetail: `Run now by ${actor.actorId}`,
        status: "running",
        startedAt,
        processStartedAt: startedAt,
      })
      .returning();

    const result = await routing.routeRequest({
      companyId,
      requestText,
      invocationSource: "heartbeat",
      heartbeatRunId: run.id,
      startAtAgentTag: row.profile.tag,
      subagentChain: chain,
    });

    const provider = getTethrLLMProvider();
    const finishedAt = new Date();
    const transcript = result.hops
      .map((h) => `[route] ${h.layer} ${h.actorTag} → ${h.decision} (${h.reason})`)
      .join("\n");
    await db
      .update(heartbeatRuns)
      .set({
        status: result.status === "failed" ? "failed" : "succeeded",
        finishedAt,
        exitCode: result.status === "failed" ? 1 : 0,
        error: result.status === "failed" ? result.resultText : null,
        usageJson: { ...result.usage },
        resultJson: {
          summary: result.resultText.slice(0, 500),
          routeRunId: result.routeRunId,
          outputs: result.outputs,
        },
        stdoutExcerpt: transcript.slice(0, 4000),
        updatedAt: finishedAt,
      })
      .where(eq(heartbeatRuns.id, run.id));

    // Record usage as a cost event (mock runs bill at $0).
    const costCents =
      provider.id === "claude"
        ? Math.max(
            1,
            Math.round(
              (result.usage.inputTokens * 3 + result.usage.outputTokens * 15) / 10000,
            ),
          )
        : 0;
    await db.insert(costEvents).values({
      companyId,
      agentId,
      heartbeatRunId: run.id,
      provider: provider.id === "claude" ? "anthropic" : "tethr-mock",
      biller: provider.id === "claude" ? "anthropic" : "tethr",
      billingType: provider.id === "claude" ? "api" : "fixed",
      model: provider.model,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      costCents,
      occurredAt: finishedAt,
    });

    await logActivity(db, {
      companyId,
      actorType: actor.actorType,
      actorId: actor.actorId,
      action: "tethr_run_now",
      entityType: "heartbeat_run",
      entityId: run.id,
      agentId,
      runId: run.id,
      details: { agentTag: row.profile.tag, status: result.status },
    });

    res.json({ runId: run.id, ...result });
  });

  // ---- Budgets ----------------------------------------------------------------
  router.get("/tethr/:companyId/budgets", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);

    const since = new Date(Date.now() - 30 * 24 * 3600 * 1000);
    // Real month-to-date spend per agent, summed from cost_events (the same
    // source the budget hard-stop enforces on) — so the page shows what actually
    // accrued, not a stale denormalized field.
    const monthStart = new Date();
    monthStart.setUTCDate(1);
    monthStart.setUTCHours(0, 0, 0, 0);
    const [profiles, policies, series, monthSpend] = await Promise.all([
      org.listProfiles(companyId),
      db
        .select()
        .from(budgetPolicies)
        .where(eq(budgetPolicies.companyId, companyId)),
      db
        .select({
          agentId: costEvents.agentId,
          day: sql<string>`to_char(${costEvents.occurredAt}, 'YYYY-MM-DD')`,
          costCents: sql<number>`sum(${costEvents.costCents})::int`,
        })
        .from(costEvents)
        .where(
          and(eq(costEvents.companyId, companyId), gte(costEvents.occurredAt, since)),
        )
        .groupBy(costEvents.agentId, sql`to_char(${costEvents.occurredAt}, 'YYYY-MM-DD')`),
      db
        .select({
          agentId: costEvents.agentId,
          costCents: sql<number>`coalesce(sum(${costEvents.costCents}), 0)::int`,
        })
        .from(costEvents)
        .where(
          and(eq(costEvents.companyId, companyId), gte(costEvents.occurredAt, monthStart)),
        )
        .groupBy(costEvents.agentId),
    ]);
    const spentByAgent = new Map(monthSpend.map((r) => [r.agentId, r.costCents]));

    res.json({
      agents: profiles.map(({ agent, profile }) => ({
        agentId: agent.id,
        name: agent.name,
        tag: profile.tag,
        icon: agent.icon,
        budgetMonthlyCents: agent.budgetMonthlyCents,
        spentMonthlyCents: spentByAgent.get(agent.id) ?? agent.spentMonthlyCents ?? 0,
        approvalGate: profile.approvalGate,
        policy:
          policies.find(
            (p) => p.scopeType === "agent" && p.scopeId === agent.id,
          ) ?? null,
      })),
      companyPolicy: policies.find((p) => p.scopeType === "company") ?? null,
      series,
    });
  });

  // ---- Audit --------------------------------------------------------------------
  router.get("/tethr/:companyId/audit", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!requirePerson(req, res, "read the activity log")) return;
    const caller = await callerOf(req, db, companyId);
    const limit = Math.min(Number(req.query.limit ?? 100), 300);
    const kind = req.query.kind ? String(req.query.kind) : null;
    const actorId = req.query.actor ? String(req.query.actor) : null;
    const search = req.query.q ? String(req.query.q) : null;

    const conditions = [eq(activityLog.companyId, companyId)];
    if (kind === "routing") conditions.push(like(activityLog.action, "tethr_route%"));
    else if (kind === "outputs") conditions.push(like(activityLog.action, "tethr_output%"));
    else if (kind === "approvals")
      conditions.push(
        or(
          like(activityLog.action, "tethr_output_approved%"),
          like(activityLog.action, "tethr_output_rejected%"),
          like(activityLog.action, "tethr_output_changes%"),
          like(activityLog.action, "approval%"),
        )!,
      );
    else if (kind === "runs")
      conditions.push(
        or(
          like(activityLog.action, "tethr_run%"),
          like(activityLog.action, "heartbeat%"),
        )!,
      );
    else if (kind === "drive") conditions.push(like(activityLog.action, "tethr_drive%"));
    if (actorId) conditions.push(eq(activityLog.actorId, actorId));
    if (search) conditions.push(like(activityLog.action, `%${search}%`));

    const rows = await db
      .select()
      .from(activityLog)
      .where(and(...conditions))
      .orderBy(desc(activityLog.createdAt))
      .limit(limit);
    res.json(auditView(rows, await signInNames(db, companyId), caller.role === "admin"));
  });

  // ---- Notifications ---------------------------------------------------------
  // Phase 33: the bell is the caller's own. They see what is for everyone, what is
  // for them, and (an admin) what is for the admins; reading marks it read for them alone.
  const bellViewer = (caller: Caller) => ({ memberId: caller.memberId, admin: caller.role === "admin" });

  router.get("/tethr/:companyId/notifications", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const unreadOnly = req.query.unread === "true";
    // An agent's key reads only what is for everyone.
    const viewer = getActorInfo(req).actorType === "user" ? bellViewer(await callerOf(req, db, companyId)) : { memberId: null, admin: false, agent: true };
    res.json(await notify.list(companyId, viewer, { unreadOnly }));
  });

  router.post("/tethr/:companyId/notifications/:id/read", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "mark notifications read");
    if (!caller) return;
    res.json(await notify.markRead(companyId, bellViewer(caller), req.params.id as string));
  });

  router.post("/tethr/:companyId/notifications/read-all", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "mark notifications read");
    if (!caller) return;
    await notify.markAllRead(companyId, bellViewer(caller));
    res.json({ ok: true });
  });

  // ---- Memory -----------------------------------------------------------------
  router.get("/tethr/:companyId/memories", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const agentId = req.query.agentId ? String(req.query.agentId) : undefined;
    res.json(await memory.list(companyId, { agentId }));
  });

  // Phase 6: idempotently seed published-content memories from a corpus (the
  // blueprint's memory-published-articles.md). Corpus text in the body, or read
  // server-side from TETHR_MEMORY_SEED_PATH. Re-running skips existing fingerprints.
  router.post("/tethr/:companyId/seed-memory", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "memory", "seed memory"))) return;
    const { parsePublishedCorpus, recordPublished } = await import(
      "../tethr/published-memory.js"
    );
    let corpus = typeof req.body?.corpus === "string" ? req.body.corpus : "";
    if (!corpus) {
      const p = process.env.TETHR_MEMORY_SEED_PATH?.trim();
      if (p) {
        try {
          const fs = await import("node:fs");
          corpus = fs.readFileSync(p, "utf8");
        } catch (err) {
          res.status(400).json({ error: `could not read TETHR_MEMORY_SEED_PATH: ${String(err)}` });
          return;
        }
      }
    }
    if (!corpus) {
      res.status(400).json({ error: "provide { corpus } in the body or set TETHR_MEMORY_SEED_PATH" });
      return;
    }
    const items = parsePublishedCorpus(corpus);
    let created = 0;
    let existing = 0;
    for (const item of items) {
      const r = await recordPublished(db, companyId, item, null);
      if (r === "created") created++;
      else existing++;
    }
    res.json({ parsed: items.length, created, existing });
  });

  // ---- Deep health check — for an outside pinger and the Health card ----------
  // Public (like /api/health): 200, or 503 when any check is bad, with each
  // check's name, status and one sentence (counts and states, never a path or a name).
  router.get("/tethr/health/deep", async (_req, res) => {
    const { deepHealthCheck } = await import("../tethr/observability.js");
    const h = await deepHealthCheck(db);
    res.status(h.ok ? 200 : 503).json(h);
  });

  // ---- Digest -------------------------------------------------------------------
  router.post("/tethr/:companyId/digest", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "work", "ask for a digest"))) return;
    const { digestService } = await import("../tethr/digest.js");
    res.json(await digestService(db).generateDigest(companyId));
  });

  // ---- Org building: divisions + agents (the "ready to fill" promise) ------------
  router.post("/tethr/:companyId/divisions", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "team", "add a division"))) return;
    const name = String(req.body?.name ?? "").trim();
    if (!name) {
      res.status(400).json({ error: "name is required" });
      return;
    }
    const key = (String(req.body?.key ?? "") || name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    const { tethrDivisions } = await import("@paperclipai/db");
    const [maxRow] = await db
      .select({ max: sql<number>`coalesce(max(${tethrDivisions.sortOrder}), 0)` })
      .from(tethrDivisions)
      .where(eq(tethrDivisions.companyId, companyId));
    const [division] = await db
      .insert(tethrDivisions)
      .values({
        companyId,
        key,
        name,
        description: req.body?.description ? String(req.body.description) : null,
        status: "shell",
        icon: req.body?.icon ? String(req.body.icon) : "puzzle",
        sortOrder: (maxRow?.max ?? 0) + 1,
      })
      .returning();
    await logActivity(db, {
      companyId,
      actorType: "user",
      actorId: getActorInfo(req).actorId,
      action: "tethr_division_created",
      entityType: "tethr_division",
      entityId: division.id,
      details: { name, key },
    });
    res.json(division);
  });

  router.post("/tethr/:companyId/agents", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "team", "add an agent"))) return;
    const actor = getActorInfo(req);
    const codename = String(req.body?.codename ?? "").trim();
    const title = String(req.body?.title ?? "").trim();
    const mission = String(req.body?.mission ?? "").trim();
    const divisionId = req.body?.divisionId ? String(req.body.divisionId) : null;
    const isHead = req.body?.isHead === true;
    const approvalGate = ["medical", "public", "spend", "pr", "internal", "none"].includes(
      String(req.body?.approvalGate),
    )
      ? String(req.body?.approvalGate)
      : "internal";
    if (!codename || !title) {
      res.status(400).json({ error: "codename and title are required" });
      return;
    }
    const tag = `@${codename.toLowerCase().replace(/[^a-z0-9]+/g, "")}`;

    const existing = await org.getProfileByTag(companyId, tag);
    if (existing) {
      res.status(409).json({ error: `${tag} already exists` });
      return;
    }

    const { agents: agentsTable, tethrAgentProfiles, tethrDivisions, tethrSubagents } =
      await import("@paperclipai/db");
    // New agents report to the division head when one exists, else to Helm.
    const helm = await org.getProfileByTag(companyId, "@helm");
    let reportsTo = helm?.agent.id ?? null;
    let division = null;
    if (divisionId) {
      const [row] = await db
        .select()
        .from(tethrDivisions)
        .where(
          and(eq(tethrDivisions.companyId, companyId), eq(tethrDivisions.id, divisionId)),
        );
      division = row ?? null;
      if (division?.headAgentId && !isHead) reportsTo = division.headAgentId;
    }

    const [agent] = await db
      .insert(agentsTable)
      .values({
        companyId,
        name: codename,
        role: isHead ? "executive" : "general",
        title,
        icon: "bot",
        status: "idle",
        reportsTo,
        capabilities: mission || title,
        adapterType: "tethr_llm",
        adapterConfig: { agentTag: tag },
        budgetMonthlyCents: Number(req.body?.budgetMonthlyCents ?? 5000),
      })
      .returning();

    await db.insert(tethrAgentProfiles).values({
      companyId,
      agentId: agent.id,
      divisionId,
      tag,
      codename,
      mission: mission || title,
      approvalGate,
      routingTable: [],
      standingRules: helm?.profile.standingRules ?? [],
    });

    const subagentSpecs = Array.isArray(req.body?.subagents) ? req.body.subagents : [];
    let order = 0;
    for (const spec of subagentSpecs.slice(0, 6)) {
      const key = String(spec?.key ?? "").trim();
      const job = String(spec?.job ?? "").trim();
      if (!key || !job) continue;
      await db.insert(tethrSubagents).values({
        companyId,
        agentId: agent.id,
        key,
        tag: `${tag}.${key}`,
        name: String(spec?.name ?? key),
        job,
        routeWhen: [key],
        sensitivity: approvalGate === "none" ? "internal" : approvalGate,
        sortOrder: order++,
      });
    }

    if (isHead && division) {
      await db
        .update(tethrDivisions)
        .set({ headAgentId: agent.id, status: "active", updatedAt: new Date() })
        .where(eq(tethrDivisions.id, division.id));
    }

    await logActivity(db, {
      companyId,
      actorType: "user",
      actorId: actor.actorId,
      action: "tethr_agent_created",
      entityType: "agent",
      entityId: agent.id,
      agentId: agent.id,
      details: { tag, title, divisionId, isHead },
    });
    res.json({ agentId: agent.id, tag });
  });

  // ---- Org change log (Tinkr) ------------------------------------------------
  // The revertible history of every applied agent modification.
  router.get("/tethr/:companyId/org-changes", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const { tethrOrgChanges } = await import("@paperclipai/db");
    const { desc: descOp } = await import("drizzle-orm");
    const rows = await db
      .select()
      .from(tethrOrgChanges)
      .where(eq(tethrOrgChanges.companyId, companyId))
      .orderBy(descOp(tethrOrgChanges.appliedAt))
      .limit(100);
    res.json(rows);
  });

  // Revert = stage the INVERSE change through the same human gate (git-revert
  // style). Nothing is undone until the staged revert is approved in the Queue.
  router.post("/tethr/:companyId/org-changes/:id/revert", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "team", "revert a change to the org"))) return;
    const { tethrOrgChanges } = await import("@paperclipai/db");
    const [change] = await db
      .select()
      .from(tethrOrgChanges)
      .where(
        and(
          eq(tethrOrgChanges.companyId, companyId),
          eq(tethrOrgChanges.id, req.params.id as string),
        ),
      )
      .limit(1);
    if (!change) {
      res.status(404).json({ error: "Change not found" });
      return;
    }
    if (change.status === "reverted") {
      res.status(409).json({ error: "This change was already reverted" });
      return;
    }
    const { buildInverseSpec, validateOrgChange, computeBefore, renderChangeBody, changeSummary } =
      await import("../tethr/org-changes.js");
    const inverse = buildInverseSpec(change);
    const validated = await validateOrgChange(db, companyId, inverse);
    if (!validated.ok || !validated.spec || !validated.target) {
      res.status(409).json({
        error: `Cannot revert: ${validated.errors.join("; ")} (the org may have changed since)`,
      });
      return;
    }
    const tinkr = await org.getProfileByTag(companyId, "@tinkr");
    if (!tinkr) {
      res.status(409).json({ error: "No @tinkr agent in this org" });
      return;
    }
    const before = await computeBefore(db, companyId, validated.spec);
    const output = await gating.createOutput({
      companyId,
      agentId: tinkr.agent.id,
      agentTag: "@tinkr",
      kind: "org_change",
      title: `Org change (revert): ${changeSummary(validated.spec, before)}`,
      body:
        renderChangeBody(validated.spec, before, validated.target) +
        `\n\n_Reverts change ${change.id.slice(0, 8)} (${change.summary})._`,
      // Reverting a budget change is still a budget change — gate it as spend
      // (parity with the staging path in worker.ts).
      sensitivity: validated.spec.op === "update_budget" ? "spend" : "org",
      meta: { change: validated.spec, revertOfChangeId: change.id },
    });
    res.json({ outputId: output?.id });
  });

  // The CEO proposes a new agent → gated `agent_proposal` output (Queue + Slack).
  // A human approves it to actually build the agent (gating.approveAgentProposal).
  router.post("/tethr/:companyId/agents/propose", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "team", "propose a new agent"))) return;
    try {
      const { output, spec } = await proposeAgent(db, companyId, {
        brief: typeof req.body?.brief === "string" ? req.body.brief : undefined,
        autonomous: req.body?.autonomous === true,
      });
      res.json({ outputId: output?.id, codename: spec.codename, tag: `@${spec.codename.toLowerCase().replace(/[^a-z0-9]/g, "")}` });
    } catch (err) {
      if (err instanceof NoCeoError) {
        res.status(409).json({ error: err.message });
        return;
      }
      if (err instanceof ProposalRejectedError) {
        res.status(422).json({ error: err.message, errors: err.errors });
        return;
      }
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- Export / import ------------------------------------------------------------
  router.get("/tethr/:companyId/export", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const { exportService } = await import("../tethr/export.js");
    const bundle = await exportService(db).exportCompany(companyId);
    res.setHeader("content-disposition", 'attachment; filename="tethr-export.json"');
    res.json(bundle);
  });

  router.post("/tethr/:companyId/import", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "team", "import a company"))) return;
    const bundle = req.body;
    if (!bundle || bundle.version !== 1 || !Array.isArray(bundle.driveFiles)) {
      res.status(400).json({ error: "Expected a v1 tethr export bundle" });
      return;
    }
    const { exportService } = await import("../tethr/export.js");
    res.json(await exportService(db).importDriveAndMemories(companyId, bundle));
  });

  // ---- Status / settings --------------------------------------------------------
  router.get("/tethr/:companyId/status", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const config = loadConfig();
    const provider = getTethrLLMProvider();
    res.json({
      llm: {
        provider: provider.id,
        model: provider.model,
        mode: getTethrLlmMode(),
        backend: getTethrLlmBackend(),
        liveKeyPresent: tethrLiveKeyPresent(),
      },
      storage: {
        provider: config.storageProvider,
        localDir:
          config.storageProvider === "local_disk" ? config.storageLocalDiskBaseDir : null,
      },
      database: {
        external: Boolean(process.env.DATABASE_URL),
      },
      bundle: {
        path: process.env.TETHR_BUNDLE_PATH ?? null,
      },
      notifications: {
        // Slack posts for real once the bot token is set; SMS and email only log.
        channels: ["in_app (live)", `slack (${slackConfigured() ? "live" : "mock"})`, "sms (mock)", "email (mock)"],
      },
      mirror: await (async () => {
        const m = await import("../tethr/mirror.js");
        return { enabled: m.mirrorConfigured(), dir: m.mirrorDir() };
      })(),
      paperclipSha: await getPaperclipSha(),
    });
  });

  // Shared-workspace mirror (phase 12, v1): the live read-only view of the
  // Google Drive-synced "00 Tethr" folder. Stateless readdir walk — human
  // deletes/moves/renames show up immediately; file CONTENT is never served.
  router.get("/tethr/:companyId/mirror/tree", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const { mirrorTree } = await import("../tethr/mirror.js");
    res.json(await mirrorTree());
  });

  // Human-modifiable file-manager ops over a synced folder (00 Tethr = "mirror",
  // or an added folder = "ext:<id>"). Agents never reach these — UI only.
  const resolveFsRoot = async (companyId: string, mount: unknown) => {
    const { resolveMountRoot } = await import("../tethr/fsdrive.js");
    return resolveMountRoot(companyId, String(mount ?? "mirror"));
  };

  router.get("/tethr/:companyId/fsdrive/list", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const root = await resolveFsRoot(companyId, req.query.mount);
    if (!root) {
      res.status(404).json({ error: "That drive isn't connected." });
      return;
    }
    const { listFsChildren } = await import("../tethr/fsdrive.js");
    res.json({ entries: await listFsChildren(root, req.query.path ? String(req.query.path) : "") });
  });

  router.get("/tethr/:companyId/fsdrive/read", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const root = await resolveFsRoot(companyId, req.query.mount);
    if (!root) return void res.status(404).json({ error: "That drive isn't connected." });
    const { readFsFile } = await import("../tethr/fsdrive.js");
    res.json(await readFsFile(root, String(req.query.path ?? "")));
  });

  // A PDF or image as it is, for the preview (never HTML or SVG: see RAW_TYPES).
  router.get("/tethr/:companyId/fsdrive/raw", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const root = await resolveFsRoot(companyId, req.query.mount);
    if (!root) return void res.status(404).json({ error: "That drive isn't connected." });
    const { rawFsFile } = await import("../tethr/fsdrive.js");
    const file = await rawFsFile(root, String(req.query.path ?? ""));
    if (!file) return void res.status(404).json({ error: "No preview for that file." });
    res.setHeader("Content-Type", file.type);
    res.setHeader("Content-Length", String(file.size));
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Disposition", "inline");
    const { createReadStream } = await import("node:fs");
    createReadStream(file.abs).on("error", () => res.destroy()).pipe(res);
  });

  // Show a file in Finder (macOS `open -R`: it selects the file and never opens
  // or runs it). People only.
  router.post("/tethr/:companyId/fsdrive/reveal", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "work", "open a file"))) return;
    if (process.platform !== "darwin") return void res.status(501).json({ error: "Show in Finder works on a Mac only." });
    const root = await resolveFsRoot(companyId, req.body?.mount);
    if (!root) return void res.status(404).json({ error: "That drive isn't connected." });
    const { existingFsPath } = await import("../tethr/fsdrive.js");
    const abs = await existingFsPath(root, String(req.body?.path ?? ""));
    if (!abs) return void res.status(404).json({ error: "That file is no longer there." });
    try {
      await execFileAsync("open", ["-R", abs], { timeout: 5000 });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post("/tethr/:companyId/fsdrive/folder", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "work", "change the Drive"))) return;
    const root = await resolveFsRoot(companyId, req.body?.mount);
    if (!root) return void res.status(404).json({ error: "That drive isn't connected." });
    try {
      const { fsCreateFolder } = await import("../tethr/fsdrive.js");
      const path = await fsCreateFolder(root, String(req.body?.path ?? ""), String(req.body?.name ?? ""));
      res.json({ path });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post("/tethr/:companyId/fsdrive/move", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "work", "change the Drive"))) return;
    const root = await resolveFsRoot(companyId, req.body?.mount);
    if (!root) return void res.status(404).json({ error: "That drive isn't connected." });
    try {
      const { fsMove } = await import("../tethr/fsdrive.js");
      const path = await fsMove(
        root,
        String(req.body?.from ?? ""),
        String(req.body?.toDir ?? ""),
        typeof req.body?.newName === "string" ? req.body.newName : undefined,
      );
      res.json({ path });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post("/tethr/:companyId/fsdrive/archive", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "work", "change the Drive"))) return;
    const root = await resolveFsRoot(companyId, req.body?.mount);
    if (!root) return void res.status(404).json({ error: "That drive isn't connected." });
    try {
      const { fsArchive } = await import("../tethr/fsdrive.js");
      const path = await fsArchive(root, String(req.body?.path ?? ""));
      res.json({ path });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // The "other Google Drive folders" allowlist — add/list/remove folders the
  // user chooses (each validated to live under their Google Drive mount).
  router.get("/tethr/:companyId/fsdrive/mounts", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const { listMounts, driveMountRoot } = await import("../tethr/fsdrive.js");
    res.json({ mounts: await listMounts(companyId), driveRoot: driveMountRoot() });
  });

  router.post("/tethr/:companyId/fsdrive/mounts", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "setup", "add or remove Drive folders"))) return;
    const { addMount } = await import("../tethr/fsdrive.js");
    const result = await addMount(companyId, { label: req.body?.label, path: String(req.body?.path ?? "") });
    if (!result.ok) return void res.status(400).json({ error: result.error });
    res.json({ mount: result.mount });
  });

  router.delete("/tethr/:companyId/fsdrive/mounts/:id", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "setup", "add or remove Drive folders"))) return;
    const { removeMount } = await import("../tethr/fsdrive.js");
    const removed = await removeMount(companyId, req.params.id as string);
    res.json({ removed });
  });

  // One-time (idempotent) projection of already-published deliverables into
  // the shared folder. Human deletions are final — re-running does not
  // resurrect them (tracked via meta.mirror) unless ?force=true.
  router.post("/tethr/:companyId/mirror/backfill", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "setup", "fill the shared Drive folder"))) return;
    const mirror = await import("../tethr/mirror.js");
    if (!mirror.mirrorConfigured()) {
      res.status(400).json({
        error:
          "TETHR_MIRROR_DIR is not configured or the folder does not exist (is Google Drive mounted?)",
      });
      return;
    }
    const force = req.query.force === "true" || req.body?.force === true;
    res.json(await mirror.backfillMirror(db, companyId, { force }));
  });

  // Per-agent controls: auto/manual approvals + which overseer role gets buzzed.
  router.patch("/tethr/:companyId/agents/:agentId/profile", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "team", "change an agent's approvals or overseer"))) return;
    const agentId = req.params.agentId as string;
    const { tethrAgentProfiles } = await import("@paperclipai/db");
    const { normalizeOverseerRole } = await import("../tethr/overseers.js");
    const patch: Record<string, unknown> = { updatedAt: new Date() };
    if (typeof req.body?.autoApprove === "boolean") patch.autoApprove = req.body.autoApprove;
    if (req.body?.overseerRole !== undefined) patch.overseerRole = normalizeOverseerRole(req.body.overseerRole);
    const [updated] = await db
      .update(tethrAgentProfiles)
      .set(patch)
      .where(and(eq(tethrAgentProfiles.companyId, companyId), eq(tethrAgentProfiles.agentId, agentId)))
      .returning();
    if (!updated) return void res.status(404).json({ error: "Agent not found" });
    res.json({ autoApprove: updated.autoApprove, overseerRole: updated.overseerRole });
  });

  // The overseer roster — who gets buzzed for tech / exec / growth work.
  router.get("/tethr/:companyId/overseers", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const { getRoster } = await import("../tethr/overseers.js");
    res.json({ roster: getRoster(companyId) });
  });

  router.put("/tethr/:companyId/overseers", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "team", "change the overseers"))) return;
    const { setRoster } = await import("../tethr/overseers.js");
    res.json({ roster: await setRoster(companyId, req.body?.roster ?? {}) });
  });

  // Usage throttle: the global "agents paused" switch. GET reads it; POST flips it.
  router.get("/tethr/:companyId/throttle", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const { getThrottleState } = await import("../tethr/throttle.js");
    res.json(getThrottleState(companyId));
  });

  router.post("/tethr/:companyId/throttle", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "pause", "pause or resume the agents");
    if (!caller) return;
    const actor = getActorInfo(req);
    const { setThrottle } = await import("../tethr/throttle.js");
    const paused = Boolean(req.body?.paused);
    // The switch says who flipped it: the person's name when tethr knows it.
    res.json(await setThrottle(companyId, paused, { by: caller.name ?? actor.actorId, reason: req.body?.reason }));
  });

  // Flip the instance between live Claude and the deterministic mock at runtime.
  // In-memory (resets to the env default on restart); "live" needs a key present.
  router.post("/tethr/:companyId/llm-mode", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "integrations", "switch the engine"))) return;
    const mode = req.body?.mode;
    if (mode !== "live" && mode !== "mock") {
      res.status(400).json({ error: "mode must be 'live' or 'mock'" });
      return;
    }
    try {
      const effective = setTethrLlmMode(mode);
      const provider = getTethrLLMProvider();
      res.json({
        mode: effective,
        provider: provider.id,
        model: provider.model,
        liveKeyPresent: tethrLiveKeyPresent(),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- Seed ----------------------------------------------------------------------
  // Default: the Phase 11 clean slate (one coordinator, @tethr). The legacy
  // 12-agent org is still seedable with {"org":"growth"} — the parts bin for
  // re-adding specialists.
  // Instance admins only: seeding creates companies and agents (the growth org
  // even switches on heartbeats), so an anonymous caller on a hosted instance
  // must not reach it. A local curl in local_trusted mode is the admin.
  router.post("/tethr/seed", async (req, res) => {
    if (!isInstanceAdmin(req)) {
      res.status(403).json({ error: "Only an instance admin can seed tethr." });
      return;
    }
    if (req.body?.org === "growth") {
      const { seedWandrGrowth } = await import("../tethr/seed/seed.js");
      const result = await seedWandrGrowth(db, {
        force: req.body?.force === true,
        demo: req.body?.demo !== false,
      });
      res.json(result);
      return;
    }
    const { seedTethrCore } = await import("../tethr/seed/tethr-core.js");
    const result = await seedTethrCore(db, { force: req.body?.force === true });
    const fresh = await import("../tethr/seed/fresh-start.js");
    // Phase 18 fresh start: only @tethr by default. TETHR_SEED_SPECIALISTS=true
    // brings back the old auto-seeded specialists + growth workflows.
    let specialists: Record<string, unknown> = {};
    if (fresh.seedSpecialistsEnabled()) {
      const { seedCeoAgent } = await import("../tethr/seed/ceo.js");
      const ceo = await seedCeoAgent(db, result.companyId);
      const { seedTinkrAgent } = await import("../tethr/seed/tinkr.js");
      const tinkr = await seedTinkrAgent(db, result.companyId);
      const { seedPatchAgent } = await import("../tethr/seed/patch.js");
      const patch = await seedPatchAgent(db, result.companyId);
      const { seedFilerAgent } = await import("../tethr/seed/filer.js");
      const filer = await seedFilerAgent(db, result.companyId);
      const { seedRankAgent } = await import("../tethr/seed/rank.js");
      const rank = await seedRankAgent(db, result.companyId);
      const { seedTankAgent } = await import("../tethr/seed/tank.js");
      const tank = await seedTankAgent(db, result.companyId);
      const { seedGrowthWorkflows } = await import("../tethr/seed/growth-workflows.js");
      const growth = await seedGrowthWorkflows(db, result.companyId);
      specialists = {
        ceoAdded: ceo.created,
        tinkrAdded: tinkr.created,
        patchAdded: patch.created,
        filerAdded: filer.created,
        rankAdded: rank.created,
        tankAdded: tank.created,
        growthWorkflowsAdded: growth.created,
      };
    } else {
      const archive = await fresh.archiveSpecialistsOnce(db, result.companyId);
      specialists = { specialistsArchived: archive?.archived ?? [] };
    }
    const { backfillFactoryAgentTools } = await import("../tethr/seed/backfill-tools.js");
    const toolsHealed = await backfillFactoryAgentTools(db, result.companyId);
    res.json({ ...result, ...specialists, toolsHealed });
  });

  // ---- Fresh start (phase 18): archive / restore the specialists ---------------
  // Archive pauses the nine specialists (recoverably — never terminated), pauses
  // their routines + @tethr's weekly review, and strips @tethr's routing rows to
  // them; restore puts back exactly what the archive stashed. Humans only.
  router.get("/tethr/:companyId/specialists/archive", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const { getArchiveRecord } = await import("../tethr/seed/fresh-start.js");
    const record = getArchiveRecord(companyId);
    res.json({
      state: record?.state ?? "never",
      archivedAt: record?.archivedAt ?? null,
      restoredAt: record?.restoredAt ?? null,
      archivedTags: record?.agents.map((a) => a.tag) ?? [],
    });
  });

  router.post("/tethr/:companyId/specialists/archive", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const actor = getActorInfo(req);
    if (actor.actorType !== "user") {
      res.status(403).json({ error: "Only humans archive or restore agents" });
      return;
    }
    if (!(await requireRight(req, res, db, companyId, "team", "archive or restore agents"))) return;
    const { archiveSpecialists } = await import("../tethr/seed/fresh-start.js");
    const result = await archiveSpecialists(db, companyId, { by: actor.actorId });
    await logActivity(db, {
      companyId,
      actorType: "user",
      actorId: actor.actorId,
      action: "tethr_specialists_archived",
      entityType: "company",
      entityId: companyId,
      details: { ...result },
    }).catch(() => {});
    res.json(result);
  });

  router.post("/tethr/:companyId/specialists/restore", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const actor = getActorInfo(req);
    if (actor.actorType !== "user") {
      res.status(403).json({ error: "Only humans archive or restore agents" });
      return;
    }
    if (!(await requireRight(req, res, db, companyId, "team", "archive or restore agents"))) return;
    const { restoreSpecialists } = await import("../tethr/seed/fresh-start.js");
    const result = await restoreSpecialists(db, companyId, { by: actor.actorId });
    if (!result.hadArchive) {
      res.status(409).json({ error: "Nothing to restore — the specialists aren't archived.", ...result });
      return;
    }
    await logActivity(db, {
      companyId,
      actorType: "user",
      actorId: actor.actorId,
      action: "tethr_specialists_restored",
      entityType: "company",
      entityId: companyId,
      details: { ...result },
    }).catch(() => {});
    res.json(result);
  });

  // Last: an error any tethr route threw reaches people, then goes on to core's handler.
  router.use(reportTethrRouteErrors(db));

  return router;
}
