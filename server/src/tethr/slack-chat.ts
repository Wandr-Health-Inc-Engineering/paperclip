import path from "node:path";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrOutputs, tethrRouteRuns } from "@paperclipai/db";
import { logger } from "../middleware/logger.js";
import { ATTACH_LIMITS, saveAttachment, withAttachments } from "./assistant/attachments.js";
import type { SlackReplyTarget } from "./assistant/gate.js";
import { closeQuestionsAnsweredInChat, openQuestions, type Question } from "./assistant/questions.js";
import { AnswerRefused, answerQuestionAs } from "./answer-question.js";
import { resolveInFiles } from "./assistant/files.js";
import { workspaceDir } from "./assistant/workspace.js";
import { mirrorDir } from "./mirror.js";
import { logFailure } from "./best-effort.js";
import * as chats from "./chats.js";
import { cardRightsService } from "./card-rights.js";
import { companyProfileService } from "./company.js";
import { linkSlackByEmail, memberForSlackId, whoIsMember, type MemberRow } from "./identity.js";
import { getIntegrations } from "./integrations.js";
import { ownChatsService } from "./own-chats.js";
import { can, type Who } from "./rights.js";
import {
  chunkSlackText,
  isSlackFileUrl,
  type SlackFileRef,
  normalizeToClaudeImage,
  slackBotToken,
  slackDecisionIntent,
  slackSourceKey,
  slackUserEmail,
  slackUserName,
  toSlackMrkdwn,
} from "./slack.js";
import { getSetup, updateSetup } from "./setup.js";
import { slackCardCode, slackDecisionCode, slackDecisionWords } from "./slack-codes.js";
import { slackLimitText } from "./assistant/limits.js";
import { postOnlyClient, slackClient, type SlackClient } from "./slack-client.js";
import { prepareForSlack, sendWithFiles, turnFiles, type PrepareDeps } from "./slack-files.js";
import { slackLine } from "./slack-words.js";
import { HOUR, SECOND } from "./time.js";

// Phase 26.1: one brain behind every door. A message to tethr in Slack from a
// person on the team whose Slack account is linked (phase 31; it was admins only)
// reaches the same tethr as the app's chat (memory, recall, connectors, goals,
// team), not the old classic engine, and runs as that person:
// - a DM with the bot is the sender's own main chat (phase 33), the same ongoing
//   conversation as theirs in the app;
// - a channel thread gets its own side chat ("Slack: …"), owned by the person who
//   mentioned tethr, the same one for every reply of theirs in that thread.
// The answer is posted back where it was asked. Nobody else in Slack reaches it:
// the chat brain uses the company's connectors, so tethr has to know who is asking.
// What a person may approve from Slack follows the same rights as in the app.
//
// A channel thread can be read by others there, so an answer from a chat that
// has read connector data goes to the asker privately, with a note in the thread.

/** The Slack poster (swappable in tests). */
export type ChatSlackPoster = (input: { channel?: string; threadTs?: string; text: string }) => Promise<{ ok: boolean; ts?: string; channel?: string; error?: string }>;
let override: SlackClient | null = null;
/** Tests only: a stand-in that can only post (no placeholder is posted, since it can't be edited). */
export function setSlackChatPosterForTests(p: ChatSlackPoster | null): void {
  override = p ? postOnlyClient(p) : null;
}
/** Tests only: a full stand-in for Slack (post, edit, delete, upload). */
export function setSlackChatClientForTests(client: SlackClient | null): void {
  override = client;
}
const client = (): SlackClient => override ?? slackClient();
const post = (input: { channel?: string; threadTs?: string; text: string }) => client().post(input);

let fileDeps: PrepareDeps = {};
/** Tests only: how Markdown becomes a PDF (a stand-in for Chromium). */
export function setSlackChatFileDepsForTests(deps: PrepareDeps | null): void {
  fileDeps = deps ?? {};
}

/** Phase 35: what tethr posts when someone asks in Slack; the answer replaces it. */
export const SLACK_PLACEHOLDER = "Working on it…";

/**
 * One line into the Slack conversation a turn came from (phase 34: "this was cut
 * off by a restart"). It replaces the turn's placeholder when there is one, so the
 * ask still has one message.
 */
export async function postToSlackTarget(target: SlackReplyTarget, text: string): Promise<{ ok: boolean; error?: string }> {
  if (target.placeholder && client().edits !== false) {
    const edited = await client().update({ ...target.placeholder, text }).catch((err) => ({ ok: false, error: String(err) }));
    if (edited.ok) return edited;
  }
  return post({ channel: target.channel, threadTs: target.threadTs, text });
}

const MAX_ANSWER_CHUNKS = 4;

/** A Slack reply target read back from stored meta (an approval card's), or undefined. */
export function slackReplyTargetOf(raw: unknown): SlackReplyTarget | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.channel !== "string" || !r.channel || typeof r.askedBy !== "string" || !r.askedBy) return undefined;
  return {
    channel: r.channel,
    ...(typeof r.threadTs === "string" && r.threadTs ? { threadTs: r.threadTs } : {}),
    dm: r.dm === true,
    askedBy: r.askedBy,
  };
}

/** Slack's own email for an account (swappable in tests). */
export type SlackEmailLookup = (slackUserId: string) => Promise<string | null>;
let emailLookup: SlackEmailLookup = (id) => slackUserEmail(id);
export function setSlackEmailLookupForTests(lookup: SlackEmailLookup | null): void {
  emailLookup = lookup ?? ((id) => slackUserEmail(id));
}

/**
 * Who a Slack sender is on the team: the active person with that Slack account.
 * An account nobody has yet is tied to the one person whose email Slack says is
 * that account's (never an admin's seat: that stays a person's tap in setup).
 */
export async function slackMember(db: Db, companyId: string, slackUserId: string | undefined): Promise<MemberRow | null> {
  if (!slackUserId) return null;
  const known = await memberForSlackId(db, companyId, slackUserId);
  if (known) return known;
  const email = await emailLookup(slackUserId).catch(() => null);
  return linkSlackByEmail(db, companyId, slackUserId, email);
}

export interface SlackAsker {
  slackId: string;
  name: string;
  /** Their row on the team (always set by chatBrainAsker). */
  member?: MemberRow;
}

/** The person driving tethr from Slack, when the sender is on the team and the chat
 * brain is the company's engine. Anyone else is told tethr doesn't know them. */
export async function chatBrainAsker(db: Db, companyId: string, slackUserId: string | undefined): Promise<SlackAsker | null> {
  if (!slackUserId) return null;
  if (getIntegrations(companyId).assistant.engine !== "session") return null;
  const member = await slackMember(db, companyId, slackUserId);
  return member ? { slackId: slackUserId, name: member.name, member } : null;
}

// ---- a sender tethr doesn't know ----------------------------------------------------

const UNKNOWN_BELL_EVERY = HOUR;
const lastUnknownBell = new Map<string, number>();

/** What tethr says in Slack to someone it can't act for. `adminNames`: the people whose Slack accounts are linked. */
export function unknownSenderText(input: { slackUserId?: string; adminNames: string[] }): string {
  if (input.adminNames.length) {
    const who = input.adminNames.map((n) => n.split(/\s+/)[0]).join(" or ");
    return `For now I take requests in Slack from ${who} only, so I haven't acted on that. Ask them, or use tethr directly.`;
  }
  if (!input.slackUserId) return "I couldn't tell who sent that, so I haven't acted on it.";
  return (
    "I don't know who you are in Slack yet, so I haven't acted on that. If you run tethr for your company, open tethr → Setup → Connections and link " +
    `your Slack member ID there (yours is ${input.slackUserId}). Then ask me again.`
  );
}

/**
 * Phase 27: a Slack message from someone who isn't a known admin, while the chat
 * brain is the engine. It never reaches the old engine. tethr says why it didn't
 * act; when no admin has linked a Slack ID yet, the sender is kept as a claim that
 * Setup → Connections offers back as "That's me".
 */
export async function answerUnknownSlackSender(
  db: Db,
  companyId: string,
  from: { channel?: string; threadTs?: string; userId?: string },
  now = Date.now(),
): Promise<void> {
  const profile = await companyProfileService(db).get(companyId);
  const linked = (profile?.members ?? []).filter((m) => m.status === "active" && m.slackUserId);
  await post({ channel: from.channel, threadTs: from.threadTs, text: unknownSenderText({ slackUserId: from.userId, adminNames: linked.map((m) => m.name) }) });
  // The "That's me" claim is for a company where no admin is linked yet.
  if (linked.some((m) => m.role === "admin") || !from.userId) return;

  const slackUserId = from.userId;
  const name = await slackUserName(slackUserId).catch(() => null);
  await updateSetup(companyId, (s) => ({ ...s, slackClaim: { slackUserId, name, at: new Date(now).toISOString() } }));

  const key = `${companyId}:${slackUserId}`;
  if (now - (lastUnknownBell.get(key) ?? 0) < UNKNOWN_BELL_EVERY) return;
  lastUnknownBell.set(key, now);
  const { notificationService } = await import("./notify.js");
  await notificationService(db)
    .send({
      companyId,
      kind: "system",
      title: "Someone wrote to tethr in Slack",
      body: `${name ?? slackUserId} isn't linked to a person in tethr, so the message wasn't acted on. If that's you, link it in Setup → Connections.`,
      href: "/setup?step=connect",
      agentTag: "@tethr",
      to: { admins: true },
    })
    .catch(logFailure("unknown Slack sender bell", { companyId }));
}

// ---- files ------------------------------------------------------------------------

export { extractSlackFiles, type SlackFileRef } from "./slack.js";

export type SlackDownloader = (file: SlackFileRef) => Promise<Buffer>;

/** Download a Slack file with the bot token, only from Slack's own file host. */
const downloadFromSlack: SlackDownloader = async (file) => {
  const token = slackBotToken();
  if (!token) throw new Error("the Slack bot token isn't set");
  if (!isSlackFileUrl(file.url)) throw new Error("it isn't on Slack's file host");
  if (file.size && file.size > ATTACH_LIMITS.bytes) throw new Error("it's over 20 MB");
  const res = await fetch(file.url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30 * SECOND) });
  if (!res.ok) throw new Error(`Slack answered ${res.status}`);
  // Without the files:read scope, Slack answers a file link with its login page.
  if ((res.headers.get("content-type") ?? "").includes("text/html")) throw new Error("the Slack app needs the files:read permission");
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength === 0) throw new Error("it was empty");
  if (buf.byteLength > ATTACH_LIMITS.bytes) throw new Error("it's over 20 MB");
  return buf;
};

/** Any image Slack sends (HEIC from an iPhone, oversized photos) becomes a JPEG the chat can open. */
async function forTheChat(file: SlackFileRef, data: Buffer): Promise<{ name: string; data: Buffer }> {
  const isImage = file.mimeType.startsWith("image/") || /\.(heic|heif|tiff?|avif|bmp|png|jpe?g|gif|webp)$/i.test(file.name);
  if (!isImage) return { name: file.name, data };
  const stem = path.basename(file.name, path.extname(file.name)) || "image";
  return { name: `${stem}.jpg`, data: await normalizeToClaudeImage(data) };
}

/** Save what someone sent into the chat's uploads. Returns the saved paths and what was skipped (with why). */
export async function saveSlackFiles(
  files: SlackFileRef[],
  download: SlackDownloader = downloadFromSlack,
): Promise<{ paths: string[]; skipped: Array<{ name: string; why: string }> }> {
  const paths: string[] = [];
  const skipped: Array<{ name: string; why: string }> = [];
  for (const file of files) {
    try {
      const { name, data } = await forTheChat(file, await download(file));
      const saved = await saveAttachment(workspaceDir().dir, name, data);
      if ("error" in saved) skipped.push({ name: file.name, why: saved.error });
      else paths.push(saved.path);
    } catch (err) {
      skipped.push({ name: file.name, why: err instanceof Error ? err.message : String(err) });
    }
  }
  return { paths, skipped };
}

// ---- starting a turn ----------------------------------------------------------

export interface SlackChatRequest {
  requestText: string;
  channel: string;
  threadTs?: string;
  isDM?: boolean;
  userId: string;
  files?: SlackFileRef[];
}

/**
 * The side chat a Slack channel thread drives for this person, and the key it is
 * (or will be) linked under. The thread's chat belongs to whoever mentioned tethr
 * there first; someone else who mentions it in the same thread gets a side chat
 * of their own, so nobody writes in another person's chat from Slack.
 */
async function slackChatOf(db: Db, companyId: string, sourceKey: string | null, member: MemberRow, who: Who): Promise<{ key: string; threadId: string | null } | null> {
  if (!sourceKey) return null;
  const first = chats.slackLinkedThread(companyId, sourceKey);
  if (!first) return { key: sourceKey, threadId: null };
  if ((await ownChatsService(db).accessFor(companyId, who, first)).write) return { key: sourceKey, threadId: first };
  const own = `${sourceKey}|${member.id}`;
  return { key: own, threadId: chats.slackLinkedThread(companyId, own) };
}

const WAITING = ["gated", "changes_requested"];

/** The cards still waiting on a person in this chat, newest first. */
async function pendingCardsInThread(db: Db, companyId: string, threadId: string) {
  const rows = await db
    .select({ output: tethrOutputs })
    .from(tethrOutputs)
    .innerJoin(tethrRouteRuns, eq(tethrRouteRuns.id, tethrOutputs.routeRunId))
    .where(and(eq(tethrOutputs.companyId, companyId), eq(tethrRouteRuns.threadId, threadId), inArray(tethrOutputs.status, WAITING)))
    .orderBy(desc(tethrOutputs.createdAt))
    .limit(20);
  return rows.map((r) => r.output);
}

/** The one waiting card a reply's code names. Two waiting cards with one code: neither (decide it in tethr). */
async function pendingCardByCode(db: Db, companyId: string, code: string) {
  const rows = await db.select().from(tethrOutputs).where(and(eq(tethrOutputs.companyId, companyId), inArray(tethrOutputs.status, WAITING)));
  const named = rows.filter((o) => o.approvalId && slackCardCode(o.id) === code);
  return named.length === 1 ? named[0]! : null;
}

/** What tethr says to a bare "approve" while cards wait: which code to send. In a channel, no titles. Titles are never bold (a link in one would break). */
function whichCardText(decision: "approve" | "reject", cards: Array<{ id: string; title: string }>, dm: boolean): string {
  if (!dm || cards.length > 5) return `Say which card: ${decision} it with the code from its message (e.g. *${decision} 1234*), or decide it in tethr.`;
  return `Say which card: ${cards.map((c) => `${slackLine(c.title, 120)} · ${slackDecisionWords(c.id)}`).join("; ")}. Or decide it in tethr.`;
}

// ---- answering a question from Slack (phase 35) ----------------------------------------

/** A reply that opens with a code ("4037 yes", "4037 2, but next week"): the code and what follows. */
export function slackAnswerReply(text: string): { code: string; rest: string } | null {
  const m = /^\s*(\d{4})(?:[\s:.,)-]+([\s\S]*))?$/.exec(text ?? "");
  return m ? { code: m[1]!, rest: (m[2] ?? "").trim() } : null;
}

/** The answer a reply gives this question (a yes or no, a choice by number or label, "without"), plus any comment after it; null when it gives none. */
export function questionChoiceFrom(q: Pick<Question, "options" | "connection">, rest: string): { choice: string; comment: string | null } | null {
  const tail = (n: number) => rest.slice(n).replace(/^[\s,.:;-]+/, "").trim() || null;
  if (q.connection) {
    const m = /^(without|connected)\b/i.exec(rest);
    return m ? { choice: m[1]!.toLowerCase(), comment: tail(m[0].length) } : null;
  }
  if (!q.options) {
    const m = /^(yes|y|approved?|no|n|reject(?:ed)?)\b/i.exec(rest);
    return m ? { choice: /^(y|approve)/i.test(m[1]!) ? "approve" : "reject", comment: tail(m[0].length) } : null;
  }
  const n = /^(\d{1,2})\b/.exec(rest);
  if (n) {
    const option = q.options[Number(n[1]) - 1];
    return option ? { choice: option.label, comment: tail(n[0].length) } : null;
  }
  const lower = rest.toLowerCase();
  const label = [...q.options].sort((a, b) => b.label.length - a.label.length).find((o) => lower.startsWith(o.label.toLowerCase()));
  return label ? { choice: label.label, comment: tail(label.label.length) } : null;
}

/** How a question's answers are replied from Slack ("*4037 yes* or *4037 no*"). */
function answerHint(q: Question): string {
  const code = slackCardCode(q.id);
  if (q.connection) return `*${code} without* (or connect it in tethr)`;
  if (!q.options) return `*${code} yes* or *${code} no*`;
  return q.options.map((_, i) => `*${code} ${i + 1}*`).join(", ");
}

/** The one open question a code names (two with one code: none, it's decided in tethr). */
function openQuestionByCode(companyId: string, code: string): Question | null {
  const named = openQuestions(companyId).filter((q) => slackCardCode(q.id) === code);
  return named.length === 1 ? named[0]! : null;
}

/** Answer a question from Slack by the same path and rights as in the app. Returns what to say back. */
async function answerFromSlack(db: Db, companyId: string, q: Question, answer: { choice: string; comment: string | null }, member: MemberRow, who: Who, asker: SlackAsker): Promise<string> {
  try {
    const answerer = { ...who, name: member.name, by: `${asker.name} (Slack)`, userId: member.userId ?? null };
    const { startedTasks } = await answerQuestionAs(db, companyId, answerer, q.id, { choice: answer.choice, comment: answer.comment });
    const what = answer.choice === "approve" ? "yes" : answer.choice === "reject" ? "no" : answer.choice;
    const whose = q.agentTag ?? "tethr";
    return startedTasks > 0 ? `Done: "${slackLine(q.question, 120)}" (${what}). The work that waited on it has started.` : `Answered "${slackLine(q.question, 120)}": ${what}. ${whose} has it now.`;
  } catch (err) {
    if (err instanceof AnswerRefused) return err.message;
    throw err;
  }
}

/**
 * Hand a Slack message from an admin to the chat brain. Returns the turn, or
 * null when the message was handled without one (an approve/reject reply).
 */
export async function startSlackChatTurn(
  db: Db,
  companyId: string,
  req: SlackChatRequest,
  asker: SlackAsker,
  deps: { download?: SlackDownloader } = {},
): Promise<{ routeRunId: string; threadId: string } | null> {
  const member = asker.member ?? (await memberForSlackId(db, companyId, asker.slackId));
  const reply = (text: string) => post({ channel: req.channel, threadTs: req.threadTs, text });
  // The chat brain acts for a person on the team; with nobody behind the message there is no chat to run it in.
  if (!member) {
    await reply("I couldn't tell who sent that, so I haven't acted on it.");
    return null;
  }
  // What they may do, capped like their sign-in (core's read-only access reads only, in Slack too).
  const who = await whoIsMember(db, companyId, member);
  if (!can(who, "work")) {
    await reply("You can read tethr, but not use it to do things yet, so I haven't acted on that. Ask an admin.");
    return null;
  }
  // A DM is the sender's own main chat; a channel thread is a side chat of theirs.
  const link = req.isDM ? null : await slackChatOf(db, companyId, slackSourceKey(req), member, who);
  const threadId = req.isDM ? await ownChatsService(db).mainThreadOfMember(companyId, member.id) : (link?.threadId ?? null);

  // Phase 35: "4037 yes" / "4037 2" answers the open question with that code (the waiting list shows
  // each one's code), by the same path and rights as answering it in the app.
  // A longer message that only happens to open with a number is an ordinary message.
  const coded = req.files?.length ? null : slackAnswerReply(req.requestText);
  const asked = coded ? openQuestionByCode(companyId, coded.code) : null;
  const answer = coded && asked ? questionChoiceFrom(asked, coded.rest) : null;
  if (coded && asked && (answer || coded.rest.split(/\s+/).filter(Boolean).length <= 3)) {
    await reply(answer ? await answerFromSlack(db, companyId, asked, answer, member, who, asker) : `To answer "${slackLine(asked.question, 120)}" here, reply ${answerHint(asked)}. Or answer it in tethr.`);
    return null;
  }

  // "approve 4821" / "reject 4821" decides the waiting card with that code (audit A5): a bare word
  // decides nothing, it asks which card.
  const decision = slackDecisionIntent(req.requestText);
  if (decision && !req.files?.length) {
    const code = slackDecisionCode(req.requestText);
    const card = code ? await pendingCardByCode(db, companyId, code) : null;
    // A yes-or-no question by its code: "approve 4037" answers it like "4037 yes".
    const question = code ? openQuestionByCode(companyId, code) : null;
    if (card && question) {
      await reply(`Two things wait with the code ${code}. Decide them in tethr.`);
      return null;
    }
    if (question && !question.options && !question.connection) {
      await reply(await answerFromSlack(db, companyId, question, { choice: decision, comment: null }, member, who, asker));
      return null;
    }
    const waiting = card || !threadId ? [] : await pendingCardsInThread(db, companyId, threadId);
    if (!card && waiting.length) {
      await reply(`${code ? `No card is waiting with the code ${code}. ` : ""}${whichCardText(decision, waiting, req.isDM === true)}`);
      return null;
    }
    if (card) {
      // The same rights as in the app: an admin, the asking agent's person, or (an ordinary card) whoever asked.
      // A money card's budget is checked again on approval. No answer about their rights is a no.
      const view = (await cardRightsService(db).decideViews(companyId, who, [card], { deciding: decision === "approve" })).get(card.id);
      if (!view?.can) {
        await reply(`"${card.title}" waits on ${view?.waitingOn ?? "an admin"}: only they or an admin can ${decision} it.`);
        return null;
      }
      const { gatingService } = await import("./gating.js");
      try {
        await gatingService(db).decide({
          companyId,
          outputId: card.id,
          decision,
          reviewer: `${asker.name} (Slack)`,
          decidedBy: { memberId: member.id, name: member.name },
        });
        await reply(
          decision === "approve"
            ? card.kind === "external_action"
              ? `Approved: ${card.title}. Running it now; the result comes here.`
              : `Approved: ${card.title}.`
            : `Rejected: ${card.title}. Nothing was done.`,
        );
      } catch (err) {
        await reply(`Couldn't ${decision} that: ${err instanceof Error ? err.message : String(err)}`);
      }
      return null;
    }
  }

  let text = req.requestText;
  if (req.files?.length) {
    const { paths, skipped } = await saveSlackFiles(req.files, deps.download);
    if (skipped.length) {
      await reply(`I couldn't open ${skipped.map((s) => `${s.name} (${s.why})`).join(", ")}.`);
    }
    if (!paths.length && !req.requestText.trim()) return null;
    // Phase 26.3: files sent with no message go to tethr's Inbox to be filed.
    if (!req.requestText.trim() && mirrorDir()) {
      const { inboxService } = await import("./inbox/pipeline.js");
      const names: string[] = [];
      for (const rel of paths) {
        const resolved = resolveInFiles(workspaceDir().dir, rel, "file");
        if ("error" in resolved) continue;
        const item = await inboxService(db).takeWorkspaceFile(companyId, resolved.abs, "slack").catch(logFailure("Slack file to the Inbox"));
        if (item) names.push(item.name);
      }
      if (names.length) {
        await reply(`Put ${names.join(", ")} in tethr's Inbox. Where ${names.length === 1 ? "it goes" : "they go"} is waiting for you in tethr.`);
        return null;
      }
    }
    text = withAttachments(text, paths);
  }

  // Phase 35: one message per ask. A short placeholder now, edited into the answer when it's
  // ready (text past one message continues as replies in the thread). No separate "on it".
  let placeholder: { channel: string; ts: string } | undefined;
  if (client().edits !== false) {
    const posted = await post({ channel: req.channel, threadTs: req.threadTs, text: SLACK_PLACEHOLDER }).catch(() => null);
    if (posted?.ok && posted.ts) placeholder = { channel: posted.channel ?? req.channel, ts: posted.ts };
  }
  const { getAssistantRunner } = await import("./assistant/runner.js");
  const target: SlackReplyTarget = {
    channel: req.channel,
    ...(req.threadTs ? { threadTs: req.threadTs } : {}),
    dm: req.isDM === true,
    askedBy: req.userId,
    ...(placeholder ? { placeholder } : {}),
  };
  // A message in Slack is an answer to what was open in that chat, like one typed in the app.
  if (threadId) {
    const answerer = { by: `${asker.name} (Slack)`, memberId: member.id, name: member.name };
    await closeQuestionsAnsweredInChat(companyId, threadId, answerer, new Date(), await cardRightsService(db).answerable(companyId, who, threadId));
  }
  // The turn runs as the person who wrote it: their name opens the message, and the run records them.
  let ids: { routeRunId: string; threadId: string };
  try {
    ids = await getAssistantRunner(db).send({
      companyId,
      threadId,
      text,
      kind: "user",
      slack: target,
      requestedByUserId: member.userId ?? null,
      fromMemberId: member.id,
    });
  } catch (err) {
    if (placeholder) await client().update({ ...placeholder, text: `That didn't work: ${err instanceof Error ? err.message : String(err)}`.slice(0, 500) }).catch(() => null);
    throw err;
  }
  if (!threadId && link) {
    await chats.linkSlackThread(companyId, link.key, ids.threadId);
    await chats.addSideChat(companyId, ids.threadId, `Slack: ${chats.chatTitle(req.requestText || "files")}`, member.id);
  }
  return ids;
}

// ---- the answer ---------------------------------------------------------------

function answerChunks(text: string, after: string | null): string[] {
  const chunks = chunkSlackText(toSlackMrkdwn(text));
  const shown = chunks.slice(0, MAX_ANSWER_CHUNKS);
  if (chunks.length > MAX_ANSWER_CHUNKS) shown[shown.length - 1] += "\n\n_(The rest is in tethr's chat.)_";
  // tethr's own line (the cards waiting) rides on the last message when it fits.
  if (after) {
    if (shown.length && shown[shown.length - 1]!.length + after.length < 3_800) shown[shown.length - 1] += `\n\n${after}`;
    else shown.push(after);
  }
  return shown;
}

/** The cards a turn left waiting, and how to decide each from Slack. Titles are never bold. */
export function cardsWaitingLine(cards: Array<{ id: string; title: string }>): string | null {
  if (!cards.length) return null;
  if (cards.length === 1) return `Waiting for your approval: ${slackLine(cards[0]!.title)} · ${slackDecisionWords(cards[0]!.id)}, or decide it in tethr.`;
  return ["Waiting for your approval:", ...cards.map((c) => `• ${slackLine(c.title)} · ${slackDecisionWords(c.id)}`), "Or decide them in tethr."].join("\n");
}

/**
 * Post a finished turn's answer to the Slack conversation it came from (the
 * runner calls this when a Slack turn ends). Phase 35: the answer replaces the
 * turn's "Working on it…" message (a long one continues in the thread), with the
 * cards it left waiting under it, and the files it wrote attached as real files.
 * In a channel thread, a chat that has read connector data answers the asker
 * privately instead, files and all: never a file into a channel from such a chat.
 */
export async function deliverSlackTurn(
  db: Db,
  input: { companyId: string; threadId: string; runId: string; target: SlackReplyTarget },
): Promise<void> {
  const [row] = await db.select().from(tethrRouteRuns).where(eq(tethrRouteRuns.id, input.runId));
  if (!row) return;
  // Phase 32: a turn that ran into a usage limit says so in one plain line (never raw error text).
  const limit = row.runMeta?.limit;
  const answer = limit
    ? slackLimitText(limit.until, getSetup(input.companyId).timezone)
    : row.status === "failed"
      ? `That didn't work: ${(row.error ?? row.resultText ?? "unknown error").slice(0, 500)}`
      : row.status === "stopped"
        ? "Stopped."
        : (row.resultText ?? "").trim() || "Done (no text answer; see the chat in tethr).";
  const cards = await db
    .select({ id: tethrOutputs.id, title: tethrOutputs.title })
    .from(tethrOutputs)
    .where(and(eq(tethrOutputs.routeRunId, input.runId), inArray(tethrOutputs.status, ["gated", "changes_requested"])));
  // The files the turn wrote under files/ (screened; Markdown as PDF).
  const written = row.status === "done" ? turnFiles(row.hops) : [];
  const files = written.length ? await prepareForSlack(written, fileDeps).catch(() => null) : null;

  const t = input.target;
  const slack = client();
  /** The first message: the placeholder, edited, else a new post where it was asked. */
  const first = async (text: string) => {
    if (t.placeholder) {
      const edited = await slack.update({ ...t.placeholder, text }).catch((err) => ({ ok: false, error: String(err) }));
      if (edited.ok) return;
    }
    await post({ channel: t.channel, threadTs: t.threadTs, text });
  };
  const privately = !t.dm && chats.isTainted(input.companyId, input.threadId);
  if (privately) {
    await first("This answer uses data from your connected tools, so I sent it to you directly.");
    for (const chunk of answerChunks(answer, cardsWaitingLine(cards))) await post({ channel: t.askedBy, text: chunk });
    if (files && (files.upload.length || files.notSent.length)) await sendWithFiles(slack, { channel: t.askedBy, text: "", files });
    return;
  }
  const chunks = answerChunks(answer, cardsWaitingLine(cards));
  if (chunks[0]) await first(chunks[0]);
  for (const chunk of chunks.slice(1)) await post({ channel: t.channel, threadTs: t.threadTs, text: chunk });
  if (files && (files.upload.length || files.notSent.length)) await sendWithFiles(slack, { channel: t.channel, ...(t.threadTs ? { threadTs: t.threadTs } : {}), text: "", files });
  logger.debug({ runId: input.runId, privately }, "tethr slack: chat answer posted");
}
