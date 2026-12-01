import { eq } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrRouteRuns } from "@paperclipai/db";
import { logFailure } from "../best-effort.js";
import { chatHref } from "../chats.js";
import { connections, findConnection } from "../connections.js";
import { orgService } from "../org.js";
import { applyCleanup, checkCleanup, cleanupCardBody, cleanupDestination, CLEANUP_LIMITS } from "./cleanup.js";
import { autonomyFor, getIntegrations, modeFor } from "../integrations.js";
import { recordChange } from "../spend/log.js";
import { madeInPersonTurn } from "../person-turns.js";
import { waitingChanged } from "../waiting-events.js";

/** The Integrations label of tethr's own tools (tethr-tools.ts TETHR_TOOLS_LABEL; not imported, which would be a cycle). */
const TETHR_TOOLS = "Tethr tools";
import { ChecklistInputError, createChecklist, parseChecklist } from "./checklists.js";
import { teamService, type NeedCause, type TeamAgent } from "../team.js";
import { brainFromKey, MAC_LOGIN_ID } from "./logins.js";
import { loginServersOfLabel } from "../connections/labels.js";
import { isNotLoaded, loadStateOn, loginWords, notLoadedWords } from "../connections/loaded.js";
import { isPersonalLabel, noteLoadedOnLogin } from "../connections/loans.js";
import { blockCardText, connectionBlock } from "../connections/owners.js";
import { askQuestion, buttonsOf, parseAsk, QuestionInputError, type Question } from "./questions.js";
import type { McpToolDef, TethrToolContext, TethrToolResult } from "./tethr-tools.js";

// Phase 27: how tethr and its agents reach a person without burying the ask in
// prose. `ask` puts a question in front of them as a card with buttons. Every
// agent on the team has these whatever its connectors (team-spec.ts
// AGENT_ALWAYS_TOOLS); a private turn and the sealed learner don't.

export const PERSON_TOOL_NAMES = ["ask", "need_connection", "delete_files", "checklist"] as const;
export const PERSON_TOOL_SET = new Set<string>(PERSON_TOOL_NAMES);

export const PERSON_TOOL_DEFS: McpToolDef[] = [
  {
    name: "ask",
    description:
      'Ask the person a question as a card with buttons, instead of asking in your text. Use it whenever you need a yes or no, a go-ahead or a choice before you can go on ("Save these goals as they are?", "Which of these should I draft first?"). With no options the card has Approve, Reject and Comment; with 2 to 4 options it has a button for each, plus Comment. After calling it, end your reply: the answer arrives as their next message. Don\'t use it for something that has its own approval card (a new agent, anything outward): make that call instead. Don\'t ask something that\'s still waiting.',
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", description: "The question, in one line (at most 200 characters), clear without reading your message." },
        detail: { type: "string", description: "Optional: what they need to decide, in a few plain lines (at most 1,200 characters). Shown as plain text under the question." },
        options: {
          type: "array",
          minItems: 2,
          maxItems: 4,
          description: "Leave out for a yes/no (Approve / Reject). Otherwise 2 to 4 choices, your recommendation first.",
          items: {
            type: "object",
            properties: {
              label: { type: "string", description: "The button's text, at most 40 characters." },
              description: { type: "string", description: "Optional: one line about this choice." },
            },
            required: ["label"],
          },
        },
      },
      required: ["question"],
    },
  },
  {
    name: "need_connection",
    description:
      "Say that a job can't be done without a tool or connection that's missing, switched off or not answering (see the Connections section). The person gets a card with the fix in place, plus \"I've connected it\" and \"Carry on without it\". Call it once per connection, then finish with what you have and say what you couldn't do. From an agent's chat it also stops that agent's runs until the card is answered, so nothing is spent waiting. Don't use it for something that's merely nice to have.",
    inputSchema: {
      type: "object",
      properties: {
        connector: { type: "string", description: 'What\'s missing, by its name in the Connections section (e.g. "Google Ads", "PostHog").' },
        why: { type: "string", description: "What can't be done without it, in a sentence or two. Shown on the card." },
      },
      required: ["connector", "why"],
    },
  },
  {
    name: "checklist",
    description:
      "Hand the person a step-by-step checklist for something only they can do outside tethr (set up a campaign in Google Ads, connect a tool, change a setting in Stripe or on the website). It shows as a card they tick off as they go; each step can carry the exact text to paste. When they tick the last step you're told, so you can check it took. Use this instead of describing the steps in your reply or offering a doc. Steps in order, one action each, the way they'd click through it; put the values to paste in copy and the page it happens on in url.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "What it gets done, in a few words (\"Launch the spring search campaign\")." },
        why: { type: "string", description: "Optional: one line on why it matters." },
        steps: {
          type: "array",
          minItems: 2,
          maxItems: 12,
          items: {
            type: "object",
            properties: {
              do: { type: "string", description: "The action, in one line (\"In Google Ads, create a Search campaign named …\")." },
              detail: { type: "string", description: "Optional: where to find it or what to check, in a line or two." },
              copy: { type: "string", description: "Optional: exact text to paste (headlines, a keyword list, a budget)." },
              url: {
                type: "string",
                description:
                  "Optional: the https:// address of the page this step happens on (the Google Ads campaign, the Stripe setting, the Search Console report). The card shows an Open button for it. Only an address you know is right; when you don't know the exact page, give the closest one you do know and say in do where to click from there.",
              },
            },
            required: ["do"],
          },
        },
      },
      required: ["title", "steps"],
    },
  },
  {
    name: "delete_files",
    description:
      "Remove files from ./files/ that aren't needed any more (drafts that were replaced, duplicates, scratch files), so tethr's folder doesn't get clogged. The person gets an approval card listing them; approving moves them to the archive (nothing is erased). Up to 20 files per call, paths like \"files/content/draft.md\". Use this instead of overwriting a file to \"discard\" it. Never for anything you didn't make or that someone may still use without asking first.",
    inputSchema: {
      type: "object",
      properties: {
        paths: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 20, description: "Files in ./files/ to remove." },
        why: { type: "string", description: "Why they can go, in a sentence. Shown on the card." },
      },
      required: ["paths", "why"],
    },
  },
];

/** Tell the person a question is waiting when they aren't in the chat it was asked in:
 * an agent's own chat, or a turn tethr started itself (a task, a check-in, a routine). */
export async function tellPersonAboutQuestion(db: Db, companyId: string, question: Question, startedByTethr: boolean): Promise<void> {
  if (!question.agentTag && !startedByTethr) return;
  const who = question.agentTag ?? "tethr";
  const { notificationService } = await import("../notify.js");
  // Phase 33: for whoever it is put to (the asking agent's person, or the person whose chat it is), and the admins.
  const { cardRightsService } = await import("../card-rights.js");
  const person = await cardRightsService(db)
    .askPerson(companyId, question)
    .catch(() => null);
  await notificationService(db)
    .send({
      companyId,
      kind: "approval",
      title: question.connection ? question.question : `${who} asks: ${question.question}`,
      body: question.detail ?? undefined,
      href: chatHref(companyId, question.threadId, question.runId),
      agentTag: question.agentTag ?? "@tethr",
      to: { memberId: person, admins: true },
    })
    .catch(logFailure("question bell", { questionId: question.id }));
  // Phase 35: on Slack it joins that person's "waiting on you" list (slack-waiting.ts), with its
  // words, instead of a ping that said only "a question is waiting". One asked in a person's own
  // turn in an agent's chat is in front of them: it joins the list without a ping.
  const inFront = await madeInPersonTurn(db, question.runId).catch(() => false);
  waitingChanged(companyId, inFront ? {} : { loud: question.id });
}

async function ask(args: Record<string, unknown>, ctx: TethrToolContext & { db: Db; companyId: string; threadId: string }): Promise<TethrToolResult> {
  const parsed = parseAsk(args);
  const member = await teamService(ctx.db).byThread(ctx.companyId, ctx.threadId);
  const question = await askQuestion(ctx.companyId, { ...parsed, threadId: ctx.threadId, runId: ctx.runId ?? null, agentTag: member?.tag ?? null }, ctx.now?.() ?? new Date());
  const [run] = ctx.runId ? await ctx.db.select({ sourceKey: tethrRouteRuns.sourceKey }).from(tethrRouteRuns).where(eq(tethrRouteRuns.id, ctx.runId)) : [];
  await tellPersonAboutQuestion(ctx.db, ctx.companyId, question, run?.sourceKey === "chat-system").catch(logFailure("telling the person about a question", { questionId: question.id }));
  return {
    text: `Shown to the person as a card with ${buttonsOf(question)}. End your reply here: their answer arrives as their next message. Don't ask it again in your text, and don't act as if they had answered.`,
    meta: { questionId: question.id, options: question.options?.length ?? 0 },
  };
}

/** Where loans are made, as a link in the agent's own answer (it reads as the place on a card). */
const INTEGRATIONS_LINK = "[Integrations](/tethr-settings)";

/**
 * Why a connection the turn needs isn't there (phase 36), from what tethr can see:
 * - it didn't load on the Claude login this turn runs on (its startup line, else the
 *   login's last record): missing, needs signing in again, or failed;
 * - it loaded, but this agent may not use it there (not lent to it, lent for another
 *   person, or this work came from someone else; or someone else's in a person's chat).
 * Null when it is something else: tethr's own or a company connection, a tool the agent
 * isn't given (giving it access is the fix: the access card), or nothing tethr can see.
 * `said` is the same in a sentence for the agent's own answer (it may pass the link on).
 */
async function causeOfNeed(
  ctx: TethrToolContext & { db: Db; companyId: string; threadId: string },
  key: string,
  member: TeamAgent | null,
  lead: TeamAgent | null,
): Promise<{ cause: NeedCause; said: string } | null> {
  if (!isPersonalLabel(key)) return null;
  const servers = loginServersOfLabel(key);
  if (!servers.length) return null;
  const brain = brainFromKey(ctx.brain) ?? { kind: "login" as const, loginId: MAC_LOGIN_ID };
  const at = (ctx.now?.() ?? new Date()).toISOString();
  if (brain.kind === "login") {
    const state = loadStateOn(ctx.companyId, brain.loginId, key, ctx.runId);
    if (isNotLoaded(state)) {
      return { cause: { kind: "not_loaded", loginId: brain.loginId, state, at }, said: `${key} didn't load for ${loginWords(ctx.companyId, brain.loginId)}. ${notLoadedWords(state).cause}` };
    }
  }
  const { needsAccess } = await import("../team-needs.js");
  if (member && needsAccess(ctx.companyId, member, lead, key)) return null;
  const block = await connectionBlock(ctx.db, ctx.companyId, `mcp__${servers[0]}__need_connection`, {
    threadId: ctx.threadId,
    runId: ctx.runId ?? null,
    ...(ctx.brain ? { brain: ctx.brain } : {}),
    ...(ctx.job ? { job: ctx.job } : {}),
    agent: member,
  });
  if (!block) return null;
  return { cause: { kind: "blocked", loginId: brain.kind === "login" ? brain.loginId : null, block: block.kind, text: blockCardText(block), at }, said: blockCardText(block, INTEGRATIONS_LINK) };
}

/** A missing connection, as a card with the fix. In an agent's chat it also holds the agent. */
async function needConnection(args: Record<string, unknown>, ctx: TethrToolContext & { db: Db; companyId: string; threadId: string }): Promise<TethrToolResult> {
  const name = typeof args.connector === "string" ? args.connector.trim() : "";
  const connection = name ? findConnection(ctx.companyId, name) : null;
  if (!connection) {
    return { text: `need_connection: "${name}" isn't a connection tethr knows. Use one of: ${connections(ctx.companyId).map((c) => c.key).join(", ")}. For anything else, ask the person with the ask tool.`, isError: true };
  }
  const why = typeof args.why === "string" ? args.why.replace(/\s+/g, " ").trim().slice(0, 400) : "";
  if (!why) return { text: "need_connection: say in a sentence what can't be done without it (why).", isError: true };
  const team = teamService(ctx.db);
  const member = await team.byThread(ctx.companyId, ctx.threadId);
  const lead = member?.leadTag ? await team.get(ctx.companyId, member.leadTag) : null;
  const found = await causeOfNeed(ctx, connection.key, member, lead);
  const cause = found?.cause ?? null;
  // What this turn's startup line found is the newest word on that login: recorded now, so an older
  // "connected" there can't read the need as met before the turn ends (and only a later turn closes it).
  if (cause?.kind === "not_loaded") await noteLoadedOnLogin(ctx.companyId, cause.loginId, { [connection.key]: cause.state }, ctx.now?.() ?? new Date());
  if (!member) {
    // tethr's own chat: a card, no hold (tethr isn't on a schedule here).
    const { cardConnection, notLoadedCard, notLoadedCardText } = await import("../team-needs.js");
    if (cause?.kind === "not_loaded" && notLoadedCard(ctx.companyId, connection.key, cause.loginId)) {
      return { text: `${connection.key} didn't load for ${loginWords(ctx.companyId, cause.loginId)}, and the person already has a card for it. Carry on with what you can do without it and say what you couldn't.` };
    }
    try {
      const text =
        cause?.kind === "not_loaded"
          ? notLoadedCardText(ctx.companyId, { key: connection.key, loginId: cause.loginId, state: cause.state, waiting: [], why })
          : cause?.kind === "blocked"
            ? { question: `${connection.key} isn't available in this chat`, detail: `${why}\n${cause.text}` }
            : { question: `Connect ${connection.key}`, detail: `${why}\nRight now: ${connection.detail}.` };
      const card = await askQuestion(
        ctx.companyId,
        { ...text, options: null, threadId: ctx.threadId, runId: ctx.runId ?? null, agentTag: null, connection: cardConnection(connection.key, cause, []) },
        ctx.now?.() ?? new Date(),
      );
      const said = found ? `${found.said} ` : "";
      return { text: `${said}Shown to the person as a card with ${buttonsOf(card)}. Carry on with what you can do without ${connection.key} and say what you couldn't; don't ask for it again.`, meta: { questionId: card.id, connection: connection.key, ...(cause ? { cause: cause.kind } : {}) } };
    } catch (err) {
      if (err instanceof QuestionInputError) return { text: `The person already has a card for ${connection.key}. Carry on with what you can do without it.` };
      throw err;
    }
  }
  const raised = await team.raiseNeed(ctx.companyId, member.tag, connection.key, why, cause);
  if (raised === "waived") return { text: `The team already said to work without ${connection.key}. Don't ask for it again: do what you can and say what you couldn't.` };
  const { needsAccess, openNeedCards } = await import("../team-needs.js");
  const fresh = await team.get(ctx.companyId, member.tag);
  const made = await openNeedCards(ctx.db, ctx.companyId, fresh ? await team.unmetNeeds(ctx.companyId, fresh) : [], ctx.runId ?? null);
  const finish = "Finish this turn with what you have and say plainly what you couldn't do.";
  if (cause?.kind === "not_loaded") {
    const mine = made.some((q) => q.connection?.key === connection.key);
    return {
      text: `Recorded: ${found!.said} That's the same for every agent on that login, so the person has one card for it${mine ? "" : " (you were added to the one already open)"}, and it closes by itself once a turn there finds ${connection.key} loaded. ${finish} You won't be run again until then or until they answer, so nothing is spent waiting.`,
      meta: { connection: connection.key, raised, cause: cause.kind, state: cause.state },
    };
  }
  if (cause?.kind === "blocked") {
    return {
      text: `Recorded: ${found!.said} The person has a card saying so. ${finish} You won't be run again until they answer, so nothing is spent waiting.`,
      meta: { connection: connection.key, raised, cause: cause.kind, block: cause.block },
    };
  }
  // It works for the company; this agent just isn't given it: the card asks for access.
  const access = needsAccess(ctx.companyId, member, lead, connection.key);
  return {
    text: access
      ? `Recorded: ${connection.key} works for the company, but it isn't one of your tools. The person has a card to give you access (or to tell you to carry on without it). ${finish} You won't be run again until they answer, so nothing is spent waiting.`
      : `Recorded: the person has a card to connect ${connection.key} or to tell you to carry on without it. ${finish} You won't be run again until they answer, so nothing is spent waiting.`,
    meta: { connection: connection.key, raised },
  };
}

/** A step-by-step checklist the person ticks off; the chat hears when it's done. */
async function makeChecklist(args: Record<string, unknown>, ctx: TethrToolContext & { db: Db; companyId: string; threadId: string }): Promise<TethrToolResult> {
  const parsed = parseChecklist(args);
  const member = await teamService(ctx.db).byThread(ctx.companyId, ctx.threadId);
  const list = await createChecklist(ctx.companyId, { ...parsed, threadId: ctx.threadId, runId: ctx.runId ?? null, agentTag: member?.tag ?? null }, ctx.now?.() ?? new Date());
  // Phase 35: a checklist from work the person didn't start in front of them reaches their Slack list.
  if (!(await madeInPersonTurn(ctx.db, ctx.runId).catch(() => false))) waitingChanged(ctx.companyId, { loud: list.id });
  return {
    text: `The checklist "${list.title}" (${list.steps.length} steps) is a card right under your reply. Say in a line what it's for and end your reply; don't repeat the steps. You'll be told when they've ticked the last one.`,
    meta: { checklistId: list.id, steps: list.steps.length },
  };
}

/** Ask the person to remove files from files/: one approval card for the lot. */
async function deleteFiles(args: Record<string, unknown>, ctx: TethrToolContext & { db: Db; companyId: string; threadId: string }): Promise<TethrToolResult> {
  const why = typeof args.why === "string" ? args.why.replace(/\s+/g, " ").trim().slice(0, CLEANUP_LIMITS.why) : "";
  if (!why) return { text: "delete_files: say in a sentence why they can go (why).", isError: true };
  const raw = Array.isArray(args.paths) ? args.paths : [];
  if (!raw.length) return { text: "delete_files: name the files (paths).", isError: true };
  if (raw.length > CLEANUP_LIMITS.files) return { text: `delete_files: at most ${CLEANUP_LIMITS.files} files per card.`, isError: true };
  const { ok, problems } = await checkCleanup(raw, ctx.workspaceDir);
  if (!ok.length) return { text: `delete_files: nothing to remove. ${problems.join(" ")}`, isError: true };
  const member = await teamService(ctx.db).byThread(ctx.companyId, ctx.threadId);
  const router = member ? null : await orgService(ctx.db).getRouterProfile(ctx.companyId);
  const agentId = member?.agentId ?? router?.agent.id;
  if (!agentId) return { text: "delete_files isn't available here.", isError: true };
  const files = ok.map((f) => f.rel);
  // Tethr tools on Automatic with deletes set to run on their own: move them now
  // (still to the archive, never erased) instead of asking.
  const cfg = getIntegrations(ctx.companyId);
  if (modeFor(cfg, TETHR_TOOLS) === "auto" && autonomyFor(cfg, TETHR_TOOLS).deletes === "auto") {
    const { moved, missing } = await applyCleanup({ files, why }, ctx.workspaceDir);
    await recordChange(ctx.companyId, {
      connector: TETHR_TOOLS,
      tool: "delete_files",
      summary: `Moved ${moved.length} file${moved.length === 1 ? "" : "s"} to the archive: ${why}`,
      cls: "destructive",
      how: "auto",
      by: member?.tag ?? "@tethr",
      amount: null,
      hash: null,
      ok: moved.length > 0,
    }).catch(() => {});
    return {
      text: `Moved ${moved.length} file${moved.length === 1 ? "" : "s"} to the archive (${cleanupDestination(ctx.workspaceDir)}); nothing was erased.${missing.length || problems.length ? ` Left out: ${[...problems, ...missing].join(" ")}` : ""}`,
      meta: { moved: moved.length },
    };
  }
  const { gatingService } = await import("../gating.js");
  const output = await gatingService(ctx.db).createOutput({
    companyId: ctx.companyId,
    agentId,
    agentTag: member?.tag ?? router!.profile.tag,
    routeRunId: ctx.runId ?? null,
    kind: "drive_change",
    title: `Delete ${files.length === 1 ? files[0]!.split("/").pop() : `${files.length} files`} from tethr's folder`,
    body: cleanupCardBody(ok, why, cleanupDestination(ctx.workspaceDir)),
    // Destructive: a person's yes (Tethr tools' Deleting setting can make it automatic, above).
    sensitivity: "destructive",
    meta: { cleanup: { files, why }, threadId: ctx.threadId },
  });
  return {
    text: `A card asking to remove ${files.length} file${files.length === 1 ? "" : "s"} is right under your reply; they're moved to the archive when the person approves.${problems.length ? ` Left out: ${problems.join(" ")}` : ""} Don't overwrite them meanwhile.`,
    meta: { outputId: output.id, files: files.length },
  };
}

export async function runPersonTool(name: string, args: Record<string, unknown>, ctx: TethrToolContext): Promise<TethrToolResult> {
  if (!ctx.db || !ctx.companyId || !ctx.threadId) return { text: `${name} isn't available here.`, isError: true };
  const scoped = { ...ctx, db: ctx.db, companyId: ctx.companyId, threadId: ctx.threadId };
  try {
    if (name === "ask") return await ask(args, scoped);
    if (name === "need_connection") return await needConnection(args, scoped);
    if (name === "delete_files") return await deleteFiles(args, scoped);
    if (name === "checklist") return await makeChecklist(args, scoped);
    return { text: `There's no tool called ${name}.`, isError: true };
  } catch (err) {
    if (err instanceof QuestionInputError || err instanceof ChecklistInputError) return { text: `${name}: ${err.message}`, isError: true };
    throw err;
  }
}
