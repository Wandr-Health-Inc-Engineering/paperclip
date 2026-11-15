// Slack surface for Tethr (Phase 2).
//
// Outbound: a tiny Web API client (plain fetch — no SDK to vendor, same
// philosophy as the Claude provider). Used by the Notifier's `slack` channel.
// Inbound: signature verification + a PURE event interpreter (unit-tested) that
// the Express events endpoint drives. `../scout` was absent at build time, so
// this is a fresh implementation on the notify.ts seam rather than a port; if
// Scout turns up, reuse its handlers here (see docs/tethr-buildout/scout-audit.md).
//
// Nothing here auto-posts content anywhere: outbound is notifications only,
// inbound turns a tag/DM/link into a routed @tethr task (intake) whose answer
// is posted back into the same thread.

import crypto from "node:crypto";
import path from "node:path";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { companies, tethrAgentProfiles, tethrMembers, tethrOutputs, tethrRouteRuns } from "@paperclipai/db";
import { logger } from "../middleware/logger.js";
import { logFailure } from "./best-effort.js";
import { matchMetaCommand, renderHelpMessage } from "./commands.js";
import type { LLMImageAttachment } from "./llm/types.js";
import { memoryService } from "./memory.js";
import { mirrorDir } from "./mirror.js";
import { getRoster, normalizeOverseerRole, type OverseerRoster } from "./overseers.js";
import { contentPreview, wordCountLabel } from "./preview.js";
import { setThrottle } from "./throttle.js";
import { getIntegrations } from "./integrations.js";
import { ADMIN_CARD_KINDS } from "./rights.js";
import { slackCardCode, slackDecisionCode, slackDecisionWords } from "./slack-codes.js";

export { slackCardCode, slackDecisionCode, slackDecisionWords };

const SLACK_API = "https://slack.com/api";

/** The one channel all Tethr traffic lands in: **#tethr** (private; the bot is a
 * member). Was #scout (`C0AE02FJR5Y`) through Phase 14 — consolidated 2026-07-24
 * on Mark's call, so agent recommendations, approval nudges, digests, and the
 * launcher's up/down posts all share one place. Override with SLACK_SCOUT_CHANNEL
 * (env name kept for continuity with existing deploys). */
export const DEFAULT_TETHR_CHANNEL = "C0BGK29482J";

/** Legacy company-name fallback (pre-Phase-11 orgs). */
const LEGACY_COMPANY_NAME = "Wandr Growth";

/** Never touch real Slack under test — the suite must not post to #scout even
 * if a real token leaks into process.env (e.g. loaded from the instance .env). */
function underTest(): boolean {
  return Boolean(process.env.VITEST) || process.env.NODE_ENV === "test";
}

export function slackBotToken(): string | undefined {
  return process.env.SLACK_BOT_TOKEN?.trim() || undefined;
}

/** True once a bot token is set (cloud). Local dev stays offline without it. */
export function slackConfigured(): boolean {
  if (underTest()) return false;
  return Boolean(slackBotToken());
}

export function slackChannel(): string {
  return process.env.SLACK_SCOUT_CHANNEL?.trim() || DEFAULT_TETHR_CHANNEL;
}

/** A read call to Slack's Web API with the bot token. Null without a token, under
 * tests, or when Slack refuses (a missing permission, an unknown id). */
async function slackRead<T>(method: string, params: Record<string, string>): Promise<T | null> {
  if (underTest()) return null;
  const token = slackBotToken();
  if (!token) return null;
  try {
    const res = await fetch(`${SLACK_API}/${method}?${new URLSearchParams(params)}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8_000),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean } & T;
    return data.ok ? data : null;
  } catch {
    return null;
  }
}

interface SlackUser {
  id?: string;
  real_name?: string;
  profile?: { display_name?: string; real_name?: string; email?: string };
  team_id?: string;
  deleted?: boolean;
  is_bot?: boolean;
  /** A guest (single- or multi-channel). */
  is_restricted?: boolean;
  is_ultra_restricted?: boolean;
  /** Someone tethr only shares a channel with across workspaces. */
  is_stranger?: boolean;
  enterprise_user?: { enterprise_id?: string };
}

/** The workspace tethr's Slack app is installed in. */
export interface SlackHome {
  teamId: string;
  enterpriseId?: string | null;
}

/**
 * Slack's email for a full member of tethr's own workspace, or null: never a guest,
 * a bot, a removed account, or someone from another workspace through Slack Connect
 * (security audit 2026-11-13, A8). Only such an email may tie a Slack account to a
 * person on the team. Unknown workspace = nobody.
 */
export function fullMemberEmail(user: SlackUser | undefined, home: SlackHome | null): string | null {
  if (!user || !home) return null;
  if (user.deleted || user.is_bot || user.is_restricted || user.is_ultra_restricted || user.is_stranger) return null;
  const sameWorkspace = user.team_id === home.teamId || (!!home.enterpriseId && user.enterprise_user?.enterprise_id === home.enterpriseId);
  return sameWorkspace ? user.profile?.email?.trim() || null : null;
}

let home: SlackHome | null = null;
/** tethr's own workspace (auth.test), read once it answers. */
async function slackHome(): Promise<SlackHome | null> {
  if (home) return home;
  const data = await slackRead<{ team_id?: string; enterprise_id?: string }>("auth.test", {});
  if (data?.team_id) home = { teamId: data.team_id, enterpriseId: data.enterprise_id ?? null };
  return home;
}
const slackUserLabel = (u: SlackUser | undefined): string | null =>
  u?.profile?.display_name?.trim() || u?.real_name?.trim() || u?.profile?.real_name?.trim() || null;

/** A Slack member's name (needs the users:read permission), or null. */
export async function slackUserName(userId: string): Promise<string | null> {
  const data = await slackRead<{ user?: SlackUser }>("users.info", { user: userId });
  return slackUserLabel(data?.user);
}

/** The email Slack holds for a full member of this workspace (needs users:read.email), or null. Slack checks its own emails. */
export async function slackUserEmail(userId: string): Promise<string | null> {
  const [data, workspace] = await Promise.all([slackRead<{ user?: SlackUser }>("users.info", { user: userId }), slackHome()]);
  return fullMemberEmail(data?.user, workspace);
}

/** The full member of this workspace with this email (needs users:read.email), or null. */
export async function slackUserByEmail(email: string): Promise<{ slackUserId: string; name: string | null } | null> {
  const [data, workspace] = await Promise.all([slackRead<{ user?: SlackUser }>("users.lookupByEmail", { email }), slackHome()]);
  return data?.user?.id && fullMemberEmail(data.user, workspace) ? { slackUserId: data.user.id, name: slackUserLabel(data.user) } : null;
}

// ---- Slack's control characters ----------------------------------------------
// In Slack text "<...>" is markup: "<!channel>" pings everyone, and
// "<https://x|label>" shows any address under any label. "&" starts an entity.
// Words a model or a person wrote must never be read as markup (security audit).

/**
 * Escape text a model or a person wrote, so Slack shows it as written. A ">"
 * that opens a line stays (it is a quote). Safe to run twice: an entity that is
 * already there is left alone.
 */
export function escapeSlackText(text: string): string {
  return text
    .replace(/&(?!(?:amp|lt|gt);)/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/(?<!^[ \t]*)>/gm, "&gt;");
}

/** The markup tethr's own code writes: a mention of a Slack member, or a link to tethr's own address. */
function isOwnSlackMarkup(inner: string): boolean {
  if (/^@[UW][A-Z0-9]{2,}$/.test(inner)) return true;
  const base = (process.env.PAPERCLIP_PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
  if (!base) return false;
  const url = inner.split("|", 1)[0] ?? "";
  return url === base || url.startsWith(`${base}/`);
}

/**
 * The last step before any text goes to Slack: every "<...>" that isn't tethr's
 * own markup is escaped, so a title, a file name or an answer can't ping a
 * channel or dress up a link, wherever it was put into the message.
 */
export function safeSlackText(text: string): string {
  const own: string[] = [];
  const shielded = text.replace(/\u0000/g, "").replace(/<([^<>\n]{1,2000})>/g, (markup, inner: string) => {
    if (!isOwnSlackMarkup(inner)) return markup;
    own.push(markup);
    return `\u0000${own.length - 1}\u0000`;
  });
  return escapeSlackText(shielded).replace(/\u0000(\d+)\u0000/g, (_, n) => own[Number(n)] ?? "");
}

/** Block Kit carries text too: every mrkdwn text object in the blocks gets the same last step. */
function safeSlackBlocks(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(safeSlackBlocks);
  if (!value || typeof value !== "object") return value;
  const block = value as Record<string, unknown>;
  const safe = Object.fromEntries(Object.entries(block).map(([key, inner]) => [key, safeSlackBlocks(inner)]));
  return block.type === "mrkdwn" && typeof block.text === "string" ? { ...safe, text: safeSlackText(block.text) } : safe;
}

export interface PostMessageInput {
  channel?: string;
  text?: string;
  blocks?: Array<Record<string, unknown>>;
  threadTs?: string;
}

export interface PostMessageResult {
  ok: boolean;
  ts?: string;
  channel?: string;
  error?: string;
  /** True when skipped because no token is configured (offline dev). */
  skipped?: boolean;
}

/** POST chat.postMessage. Returns `{ ok:false, skipped:true }` with no token. */
export async function postSlackMessage(
  input: PostMessageInput,
): Promise<PostMessageResult> {
  if (underTest()) return { ok: false, skipped: true, error: "test env" };
  const token = slackBotToken();
  if (!token) return { ok: false, skipped: true, error: "no SLACK_BOT_TOKEN" };
  try {
    const res = await fetch(`${SLACK_API}/chat.postMessage`, {
      method: "POST",
      headers: {
        "content-type": "application/json; charset=utf-8",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        channel: input.channel ?? slackChannel(),
        text: safeSlackText(input.text ?? ""),
        ...(input.blocks ? { blocks: safeSlackBlocks(input.blocks) } : {}),
        ...(input.threadTs ? { thread_ts: input.threadTs } : {}),
        // Never let Slack fetch a link or image in tethr's text (audit H1).
        unfurl_links: false,
        unfurl_media: false,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      ts?: string;
      channel?: string;
      error?: string;
    };
    return {
      ok: Boolean(data.ok),
      ts: data.ts,
      channel: data.channel,
      error: data.ok ? undefined : (data.error ?? `http ${res.status}`),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// ---- Inbound: signature verification -------------------------------------

export interface VerifyInput {
  signingSecret?: string;
  timestamp?: string | null;
  signature?: string | null;
  rawBody: string;
  /** Injectable for tests; defaults to now. */
  nowSeconds?: number;
}

let warnedNoSigningSecret = false;

/**
 * Verify Slack's `v0=` HMAC-SHA256 signature over `v0:timestamp:body`.
 * With no signing secret set nothing can be verified, so every request is
 * refused (security audit M6: the check used to be skipped, and the Events
 * address is public). Socket Mode doesn't use that address and needs no secret.
 */
export function verifySlackSignature(input: VerifyInput): boolean {
  const secret = input.signingSecret ?? process.env.SLACK_SIGNING_SECRET?.trim();
  if (!secret) {
    if (!warnedNoSigningSecret) {
      warnedNoSigningSecret = true;
      logger.warn("tethr slack: a request came to the Events address but SLACK_SIGNING_SECRET isn't set, so it was refused (Socket Mode needs no secret)");
    }
    return false;
  }
  if (!input.timestamp || !input.signature) return false;
  const ts = Number(input.timestamp);
  if (!Number.isFinite(ts)) return false;
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - ts) > 60 * 5) return false; // replay window: 5 min
  const base = `v0:${input.timestamp}:${input.rawBody}`;
  const expected =
    "v0=" + crypto.createHmac("sha256", secret).update(base).digest("hex");
  try {
    const a = Buffer.from(expected);
    const b = Buffer.from(input.signature);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

// ---- Inbound: pure event interpreter -------------------------------------

/** An image shared in Slack: a private URL (needs the bot token) + metadata. */
export interface SlackImageRef {
  url: string;
  mimeType: string;
  name?: string;
  size?: number;
}

export type SlackInterpretation =
  | { type: "challenge"; challenge: string }
  | {
      type: "kickoff";
      requestText: string;
      links: string[];
      channel?: string;
      threadTs?: string;
      isDM?: boolean;
      images?: SlackImageRef[];
      /** Phase 26.1: every file sent (the chat brain saves any type it can read). */
      files?: SlackFileRef[];
      /** Slack member id of the sender (U…) — who is asking / deciding. */
      userId?: string;
    }
  | { type: "ignore"; reason: string };

const LINK_RE = /<(https?:\/\/[^>|\s]+)(?:\|[^>]*)?>|(https?:\/\/[^\s<>]+)/g;

/** Extract URLs from Slack text (handles `<url>`, `<url|label>`, and bare). */
export function extractLinks(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(LINK_RE)) {
    const url = (m[1] ?? m[2] ?? "").replace(/[.,)]+$/, "");
    if (url && !out.includes(url)) out.push(url);
  }
  return out;
}

/**
 * Interpret a Slack Events API payload. Kicks off content when the bot is
 * mentioned OR a link/photo is shared; ignores bot/own messages (loop guard)
 * and everything else. Pure — no I/O — so it's unit-testable.
 */
export function interpretSlackEvent(
  payload: unknown,
  _opts: { botUserId?: string } = {},
): SlackInterpretation {
  const p = payload as Record<string, any> | null;
  if (!p || typeof p !== "object") return { type: "ignore", reason: "empty" };

  if (p.type === "url_verification" && typeof p.challenge === "string") {
    return { type: "challenge", challenge: p.challenge };
  }
  if (p.type !== "event_callback" || !p.event) {
    return { type: "ignore", reason: `not an event_callback (${p.type})` };
  }

  const ev = p.event as Record<string, any>;
  // Loop guard: never react to bot messages (including our own).
  if (ev.bot_id || ev.subtype === "bot_message" || ev.subtype === "message_changed") {
    return { type: "ignore", reason: "bot/edited message" };
  }
  const isMention = ev.type === "app_mention";
  const isMessage = ev.type === "message";
  if (!isMention && !isMessage) return { type: "ignore", reason: `event ${ev.type}` };

  const rawText = String(ev.text ?? "");
  const links = extractLinks(rawText);
  const images = extractImageFiles(ev.files);
  const files = extractSlackFiles(ev.files);
  const hasFiles = Array.isArray(ev.files) && ev.files.length > 0;

  // In a DM (`channel_type: "im"`) the bot is 1:1 with the user, so ANY message
  // is a request to route — like typing in the Console chat. In a channel we
  // require a mention or a link/photo so we don't react to unrelated chatter.
  const isDM = ev.channel_type === "im";
  if (!isMention && !isDM && links.length === 0 && !hasFiles) {
    return { type: "ignore", reason: "no mention/DM/link/photo" };
  }
  if (!rawText.trim() && links.length === 0 && !hasFiles) {
    return { type: "ignore", reason: "empty message" };
  }

  const cleaned = rawText.replace(/<@[^>]+>/g, "").trim();
  const requestText =
    cleaned ||
    (links[0]
      ? `Take a look at this link: ${links[0]}`
      : images.length
        ? "Take a look at the attached image(s) and tell me what you see."
        : "Take a look at the shared file.");

  return {
    type: "kickoff",
    requestText,
    links,
    channel: typeof ev.channel === "string" ? ev.channel : undefined,
    threadTs:
      typeof ev.thread_ts === "string"
        ? ev.thread_ts
        : typeof ev.ts === "string"
          ? ev.ts
          : undefined,
    isDM,
    images: images.length ? images : undefined,
    files: files.length ? files : undefined,
    userId: typeof ev.user === "string" ? ev.user : undefined,
  };
}

// Accept anything Slack labels an image (incl. iPhone HEIC/HEIF and TIFF/AVIF);
// sharp is the real gatekeeper below — it decodes, re-encodes to a Claude-safe
// JPEG, or throws (dropping non-images). Claude only accepts png/jpeg/gif/webp,
// so raw HEIC or an over-8000px photo would 400 — normalization is what makes
// phone photos work at all.
const IMAGE_MIME_RE = /^image\//i;
/** Vision guardrails: cap count and per-image download bytes. */
const MAX_IMAGES = 6;
const MAX_DOWNLOAD_BYTES = 15 * 1024 * 1024; // 15 MB (48MP iPhone HEIC fits; sharp shrinks it)
// Claude's vision sweet spot is ~1568px on the long edge (well under the 8000px
// hard cap); resizing here keeps the base64 payload small too.
const MAX_IMAGE_EDGE = 1568;
/** Files per message the chat brain takes (the chat's own attachment limit). */
const MAX_SLACK_FILES = 6;

/** Pull image files (screenshots, photos) out of a Slack event's files array. */
export function extractImageFiles(files: unknown): SlackImageRef[] {
  if (!Array.isArray(files)) return [];
  const out: SlackImageRef[] = [];
  for (const f of files) {
    const file = f as Record<string, unknown>;
    const mimeType = String(file.mimetype ?? "");
    const url = String(file.url_private_download ?? file.url_private ?? "");
    if (!url || !IMAGE_MIME_RE.test(mimeType)) continue;
    out.push({
      url,
      mimeType: mimeType.toLowerCase().replace("image/jpg", "image/jpeg"),
      name: typeof file.name === "string" ? file.name : undefined,
      size: typeof file.size === "number" ? file.size : undefined,
    });
  }
  return out;
}

/** A file someone sent tethr in Slack (any type; what can't be read is skipped later). */
export interface SlackFileRef {
  url: string;
  name: string;
  mimeType: string;
  size?: number;
}

/** Every file in a Slack event's files array that Slack lets us download. */
export function extractSlackFiles(files: unknown): SlackFileRef[] {
  if (!Array.isArray(files)) return [];
  const out: SlackFileRef[] = [];
  for (const f of files) {
    const file = (f ?? {}) as Record<string, unknown>;
    const url = String(file.url_private_download ?? file.url_private ?? "");
    if (!url) continue;
    out.push({
      url,
      name: typeof file.name === "string" && file.name ? file.name : "file",
      mimeType: String(file.mimetype ?? "").toLowerCase(),
      size: typeof file.size === "number" ? file.size : undefined,
    });
  }
  return out.slice(0, MAX_SLACK_FILES);
}

/** An https URL on Slack's own domains (files.slack.com, or GovSlack's). */
export function isSlackFileUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    return u.protocol === "https:" && (host === "slack.com" || host.endsWith(".slack.com") || host.endsWith(".slack-gov.com"));
  } catch {
    return false;
  }
}

/** Decode → auto-orient → downscale → re-encode as JPEG. Throws on anything
 * that isn't a real image (e.g. a Slack login page returned when the bot lacks
 * the files:read scope), so the caller drops it instead of shipping garbage to
 * Claude. */
export async function normalizeToClaudeImage(buf: Buffer): Promise<Buffer> {
  const { default: sharp } = await import("sharp");
  return sharp(buf)
    .rotate() // apply EXIF orientation (iPhone photos are frequently rotated)
    .resize({ width: MAX_IMAGE_EDGE, height: MAX_IMAGE_EDGE, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 82 })
    .toBuffer();
}

/**
 * Download Slack images (private URLs need the bot token), normalize each one
 * through sharp, and base64-encode it for the vision model. Every image becomes
 * a clean JPEG (HEIC/oversized/rotated all handled); anything that isn't a real
 * image is dropped with a clear log rather than crashing the whole request.
 * No-op under test / without a token.
 */
export async function fetchSlackImageAttachments(
  images: SlackImageRef[],
): Promise<LLMImageAttachment[]> {
  if (underTest()) return [];
  const token = slackBotToken();
  if (!token || !images.length) return [];
  const out: LLMImageAttachment[] = [];
  for (const img of images.slice(0, MAX_IMAGES)) {
    // The bot token rides on this request, so it only ever goes to Slack's own file host.
    if (!isSlackFileUrl(img.url)) {
      logger.warn({ name: img.name }, "tethr slack: skipped an image that isn't on Slack's file host");
      continue;
    }
    try {
      const res = await fetch(img.url, { headers: { authorization: `Bearer ${token}` } });
      if (!res.ok) {
        logger.warn({ name: img.name, status: res.status }, "tethr slack: image download failed");
        continue;
      }
      // A private URL fetched without the files:read scope returns an HTML login
      // page (HTTP 200) — the classic cause of a downstream "Could not process
      // image". Catch it explicitly so the log is actionable.
      const contentType = res.headers.get("content-type") ?? "";
      if (contentType.includes("text/html")) {
        logger.warn(
          { name: img.name },
          "tethr slack: image URL returned HTML, not an image — the Slack app likely needs the files:read scope",
        );
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.byteLength === 0 || buf.byteLength > MAX_DOWNLOAD_BYTES) {
        logger.warn({ name: img.name, bytes: buf.byteLength }, "tethr slack: image empty or too large, skipped");
        continue;
      }
      const normalized = await normalizeToClaudeImage(buf);
      out.push({ mimeType: "image/jpeg", dataBase64: normalized.toString("base64"), name: img.name });
    } catch (err) {
      // sharp throws here on non-image bytes (login page, corrupt file) — drop
      // it and keep going; the text request still runs.
      logger.warn({ err, name: img.name }, "tethr slack: image unreadable, skipped");
    }
  }
  return out;
}

// ---- Company resolution for inbound (no companyId in Slack payloads) ------

/**
 * Resolve which Tethr company an inbound Slack event routes into.
 * Prefers TETHR_SLACK_COMPANY_ID; otherwise the company that has the @tethr
 * coordinator seeded (Phase 11 clean slate); legacy name lookup last.
 */
export async function resolveTethrCompanyId(db: Db): Promise<string | null> {
  const override = process.env.TETHR_SLACK_COMPANY_ID?.trim();
  if (override) return override;
  const [tethr] = await db
    .select({ companyId: tethrAgentProfiles.companyId })
    .from(tethrAgentProfiles)
    .where(eq(tethrAgentProfiles.tag, "@tethr"))
    .limit(1);
  if (tethr) return tethr.companyId;
  const [row] = await db
    .select({ id: companies.id })
    .from(companies)
    .where(eq(companies.name, LEGACY_COMPANY_NAME))
    .limit(1);
  return row?.id ?? null;
}

// ---- Overseer resolution (who to tag when an agent needs a human) ----------

export interface Overseer {
  /** Slack user id for an @-mention, if known. */
  slackId?: string;
  /** Display name, for the message text / fallback when no slackId. */
  name: string;
}

/**
 * The human who oversees an agent: resolved from the company overseer roster by
 * the agent's `overseerRole` (tech → Frank, exec → Alec, growth → Mark). A
 * per-agent overseerSlackId override still wins if one is set. This is who gets
 * tagged/DM'd when the agent stages work, escalates, or files a deliverable.
 */
export async function resolveOverseer(
  db: Db,
  companyId: string,
  agentTag: string,
): Promise<Overseer> {
  const [profile] = await db
    .select({
      slackId: tethrAgentProfiles.overseerSlackId,
      name: tethrAgentProfiles.overseerName,
      role: tethrAgentProfiles.overseerRole,
    })
    .from(tethrAgentProfiles)
    .where(and(eq(tethrAgentProfiles.companyId, companyId), eq(tethrAgentProfiles.tag, agentTag)))
    .limit(1);
  // A team agent answers to a person on the leadership (people.ts): them, when tethr can reach
  // them on Slack. (A per-agent Slack override on its profile still wins.)
  if (!profile?.slackId?.trim()) {
    const member = await import("./team.js").then((m) => m.teamService(db).get(companyId, agentTag)).catch(() => null);
    if (member?.owner?.slackUserId) return { slackId: member.owner.slackUserId, name: member.owner.name };
  }
  const fromRoster = getRoster(companyId)[normalizeOverseerRole(profile?.role)];
  // Phase 24: with nobody set for the role, the company's admin (setup step 1)
  // hears it, so a permission request always reaches a person.
  const admin = fromRoster.slackId || profile?.slackId?.trim() ? null : await adminSlack(db, companyId);
  const slackId =
    profile?.slackId?.trim() ||
    fromRoster.slackId ||
    process.env.TETHR_DEFAULT_OVERSEER_SLACK_ID?.trim() ||
    admin?.slackId ||
    undefined;
  // When the admin is the one who hears it, say so by name.
  const viaAdmin = !!admin && slackId === admin.slackId;
  const name =
    profile?.name?.trim() || (viaAdmin ? admin.name : fromRoster.name) || process.env.TETHR_DEFAULT_OVERSEER_NAME?.trim() || "the overseer";
  return { slackId, name };
}

/** The company admin's Slack member ID (setup step 1), if set. */
async function adminSlack(db: Db, companyId: string): Promise<{ slackId: string; name: string } | null> {
  const [row] = await db
    .select({ slackId: tethrMembers.slackUserId, name: tethrMembers.name })
    .from(tethrMembers)
    .where(and(eq(tethrMembers.companyId, companyId), eq(tethrMembers.role, "admin")))
    .limit(1);
  return row?.slackId ? { slackId: row.slackId, name: row.name } : null;
}

/**
 * Send a direct Slack DM to an agent's overseer (the person for its role).
 * Best-effort: no-op when there's no Slack id, no token, or under test.
 * postSlackMessage accepts a `U…` user id — Slack routes it to the 1:1 DM.
 */
export async function dmOverseer(
  db: Db,
  companyId: string,
  agentTag: string,
  text: string,
): Promise<void> {
  try {
    const overseer = await resolveOverseer(db, companyId, agentTag);
    if (!overseer.slackId) return;
    await postSlackMessage({ channel: overseer.slackId, text });
  } catch (err) {
    logger.warn({ err, agentTag }, "tethr slack: overseer DM failed");
  }
}

/** Slack @-mention when we have a user id, otherwise the plain display name. */
export function overseerMention(o: Overseer): string {
  return o.slackId ? `<@${o.slackId}>` : o.name;
}

/** The `/agents` roster: every agent and who oversees it. Deterministic. */
export async function renderAgentsMessage(db: Db, companyId: string): Promise<string> {
  const profiles = await db
    .select({ tag: tethrAgentProfiles.tag, codename: tethrAgentProfiles.codename })
    .from(tethrAgentProfiles)
    .where(eq(tethrAgentProfiles.companyId, companyId))
    .orderBy(tethrAgentProfiles.tag);
  const lines: string[] = [];
  for (const p of profiles) {
    const o = await resolveOverseer(db, companyId, p.tag);
    lines.push(`• *${p.tag}* — ${p.codename} (overseer: ${overseerMention(o)})`);
  }
  return [
    "*Team roster*",
    lines.length ? lines.join("\n") : "• Just me for now.",
    "",
    "Specialists get added one at a time, each with its own human overseer. Ask me what's next.",
  ].join("\n");
}

// ---- Inbound routing + Socket Mode (local-friendly, no public URL) ---------

/** A DM is one rolling conversation; a reply after this gap starts fresh. */
const DM_CONTINUITY_WINDOW_MS = 4 * 60 * 60 * 1000; // 4 hours
/** Skip the "On it" ack when the run answers within this window. */
const ACK_AFTER_MS = 4000;
/** Slack messages cap ~4k chars; chunk below that with headroom. */
const SLACK_CHUNK_CHARS = 2900;
const MAX_ANSWER_CHUNKS = 4;
/** A wipe must be confirmed within this window or the request lapses. */
const RESET_CONFIRM_TTL_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Wipes are two-step to avoid accidents: a reset command asks for confirmation
 * and parks the request here (keyed by Slack origin) until the next message
 * confirms it. In-memory by design — a confirmation is seconds-long and never
 * needs to survive a restart. Any carried question is answered after the wipe.
 */
const pendingResets = new Map<string, { question: string; expiresAt: number }>();

/** Origin key so a later message from the same Slack thread/DM continues it. */
export function slackSourceKey(interp: {
  channel?: string;
  threadTs?: string;
  isDM?: boolean;
}): string | null {
  if (!interp.channel) return null;
  // A DM channel is 1:1 — the whole DM is one rolling conversation.
  if (interp.isDM) return `slack:im:${interp.channel}`;
  // A channel thread is a conversation; the thread root ties replies together.
  if (interp.threadTs) return `slack:${interp.channel}:${interp.threadTs}`;
  return null;
}

/**
 * A leading command that wipes the conversation: "reset", "new topic",
 * "clear/wipe (the chat|memory|context)", "forget everything", "fresh start".
 * Matched at the start so a normal question mentioning "reset" isn't caught.
 */
const RESET_RE =
  /^\s*(new topic|start over|new (chat|thread|conversation)|reset|clean\s?up(\s+(the\s+)?(chat|memory|context|conversation))?|clean slate|clear(\s+(the\s+)?(chat|memory|context|conversation))?|wipe(\s+(the\s+)?(chat|memory|context|conversation))?|forget(\s+(all|everything|the\s+(chat|context|conversation)))?|fresh start|nvm|never\s?mind)\b[\s,:.!—-]*/i;

/** True when the message opens with a reset/wipe command. */
export function isResetPhrase(text: string): boolean {
  return RESET_RE.test(text);
}

/** Remove a leading reset command, returning any real request that followed. */
export function stripResetPhrase(text: string): string {
  return text.replace(RESET_RE, "").trim();
}

/** A short yes to a confirmation prompt (wipe only proceeds on this). */
export function isAffirmative(text: string): boolean {
  return /^\s*(y|yes+|yep|yeah|yup|confirm(ed)?|do it|go( ahead)?|sure|ok(ay)?|clear it|wipe it|please do)\b[\s.!]*$/i.test(
    text,
  );
}

/** Split a long answer into Slack-sized chunks on paragraph/line boundaries. */
// ---- Markdown → Slack mrkdwn -----------------------------------------------
// The LLM answers in GitHub-flavored Markdown (great for the Console + Drive).
// Slack speaks a different dialect: *bold* not **bold**, _italic_, no `##`
// headers, and NO tables. This converts at the Slack boundary only, so posts
// never show raw `##` or `| pipe | tables |`. The canonical answer stays GFM.

function slackInline(s: string): string {
  // Shield inline code spans so we don't rewrite Markdown inside them.
  const codes: string[] = [];
  let t = s.replace(/`[^`]+`/g, (m) => {
    codes.push(m);
    return `\u0000${codes.length - 1}\u0000`;
  });
  t = t
    // [text](url) → text (url): the address shows, so a label can't dress up a link.
    .replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, "$1 ($2)")
    // **bold** / __bold__ → *bold* (Slack has no separate strong)
    .replace(/\*\*([^*]+)\*\*/g, "*$1*")
    .replace(/__([^_]+)__/g, "*$1*");
  return t.replace(/\u0000(\d+)\u0000/g, (_, n) => codes[Number(n)]);
}

function splitTableRow(row: string): string[] {
  return row
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

/** Convert a GFM table into a Slack-readable bulleted list (Slack has no tables). */
function renderTableRow(header: string[], cells: string[]): string {
  const first = slackInline(cells[0] ?? "");
  const rest = cells
    .slice(1)
    .map((c, idx) => {
      if (!c) return "";
      const label = header[idx + 1];
      return label ? `${slackInline(label)}: ${slackInline(c)}` : slackInline(c);
    })
    .filter(Boolean);
  return `•  *${first}*${rest.length ? " — " + rest.join(" · ") : ""}`;
}

export function toSlackMrkdwn(md: string): string {
  // The answer is a model's words: a Markdown autolink becomes its address, then
  // Slack's control characters are escaped before anything is turned into mrkdwn.
  const written = (md ?? "").replace(/\r\n/g, "\n").replace(/<(https?:\/\/[^\s<>|]+)>/g, "$1");
  const lines = escapeSlackText(written).split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block: pass through verbatim (Slack supports ```).
    if (/^\s*```/.test(line)) {
      out.push(line);
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) out.push(lines[i++]);
      if (i < lines.length) out.push(lines[i++]); // closing fence
      continue;
    }

    // GFM table: a row of cells + a separator row of dashes → bullets.
    const next = lines[i + 1] ?? "";
    if (
      line.includes("|") &&
      /\|/.test(next) &&
      /^[\s|:-]+$/.test(next) &&
      /-/.test(next)
    ) {
      const header = splitTableRow(line);
      i += 2; // consume header + separator
      while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
        out.push(renderTableRow(header, splitTableRow(lines[i])));
        i++;
      }
      continue;
    }

    // Headers `## Title` → *Title*
    const h = line.match(/^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/);
    if (h) {
      out.push(`*${slackInline(h[1])}*`);
      i++;
      continue;
    }

    // Horizontal rule → blank line
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      out.push("");
      i++;
      continue;
    }

    // Bullets `- ` / `* ` / `+ ` → `• ` (keep indentation)
    const b = line.match(/^(\s*)[-*+]\s+(.*)$/);
    if (b) {
      out.push(`${b[1]}•  ${slackInline(b[2])}`);
      i++;
      continue;
    }

    out.push(slackInline(line));
    i++;
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function chunkSlackText(text: string, max = SLACK_CHUNK_CHARS): string[] {
  const clean = (text ?? "").trim();
  if (clean.length <= max) return clean ? [clean] : [];
  const chunks: string[] = [];
  let rest = clean;
  while (rest.length > max) {
    // Prefer a paragraph break, then a line break, then a hard cut.
    let cut = rest.lastIndexOf("\n\n", max);
    if (cut < max * 0.5) cut = rest.lastIndexOf("\n", max);
    if (cut < max * 0.5) cut = max;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

// ---- Approve / reject a staged item from the thread ------------------------

// Only a decision word decides a card: the ones tethr's Slack prompts name
// ("Reply approve or reject here") and their plain synonyms, alone or leading a
// short reply ("approve the rename"). "ok", "yes", "sure", "do it" or "no" are
// ordinary messages (security audit M6: a bare "ok" approved the newest card in
// the chat, whatever it was). A longer message is a message too, even when it
// opens with one of these words: a card runs exactly what it shows, so
// "approve, but change the headline" must not approve it.
const APPROVE_LEAD = /^(approve|approved|accept|accepted|apply|confirm|confirmed)\b/i;
const REJECT_LEAD = /^(reject|rejected|deny|denied|decline|declined|discard|cancel)\b/i;
const DECISION_MAX_WORDS = 6;

/** "approve" | "reject" | null — is this reply a decision on a staged item? */
export function slackDecisionIntent(text: string): "approve" | "reject" | null {
  const t = (text ?? "").trim();
  if (t.includes("?") || t.split(/\s+/).length > DECISION_MAX_WORDS) return null;
  if (REJECT_LEAD.test(t)) return "reject";
  if (APPROVE_LEAD.test(t)) return "approve";
  return null;
}

/** A card a bare decision word may decide (in the prompt's own classic thread): never one that changes the team or spends. */
export function bareWordDecides(card: { kind: string; sensitivity: string }): boolean {
  return !ADMIN_CARD_KINDS.has(card.kind) && card.sensitivity !== "org" && card.sensitivity !== "spend";
}

/**
 * Who may approve/reject a staged item by replying in Slack: the people on the
 * overseer roster (Settings → overseers, by Slack member id) plus an optional
 * env allowlist `TETHR_SLACK_APPROVER_IDS` ("U123:Mark,U456"). Anyone else's
 * "approve" is refused — a thread reply must never be an anonymous approval.
 * Pure (roster + env passed in) so it's unit-testable.
 */
export function resolveSlackApprover(
  roster: OverseerRoster,
  userId: string | undefined,
  envList: string | undefined = process.env.TETHR_SLACK_APPROVER_IDS,
): { slackId: string; name: string } | null {
  const id = userId?.trim();
  if (!id) return null;
  for (const person of Object.values(roster)) {
    if (person.slackId && person.slackId.trim() === id) {
      return { slackId: id, name: person.name || id };
    }
  }
  for (const entry of (envList ?? "").split(",")) {
    const [rawId, ...rest] = entry.split(":");
    if (rawId?.trim() === id) return { slackId: id, name: rest.join(":").trim() || id };
  }
  return null;
}

/** The admin behind a Slack account (a person on the team, capped like their sign-in, or someone on the approver lists an admin keeps), or null. */
async function slackAdmin(db: Db, companyId: string, slackUserId: string | undefined): Promise<{ name: string } | null> {
  const { memberForSlackId, whoIsMember } = await import("./identity.js");
  const member = await memberForSlackId(db, companyId, slackUserId);
  if (member) return (await whoIsMember(db, companyId, member)).role === "admin" ? { name: member.name } : null;
  return resolveSlackApprover(getRoster(companyId), slackUserId);
}

/** The newest still-pending gated output produced in this Slack origin; with a code, the one it names. */
export async function findPendingGatedForThread(
  db: Db,
  companyId: string,
  sourceKey: string | null,
  code: string | null = null,
): Promise<typeof tethrOutputs.$inferSelect | null> {
  if (!sourceKey) return null;
  const rows = await db
    .select({ output: tethrOutputs })
    .from(tethrOutputs)
    .innerJoin(tethrRouteRuns, eq(tethrRouteRuns.id, tethrOutputs.routeRunId))
    .where(
      and(
        eq(tethrOutputs.companyId, companyId),
        eq(tethrRouteRuns.sourceKey, sourceKey),
        inArray(tethrOutputs.status, ["gated", "changes_requested"]),
      ),
    )
    .orderBy(desc(tethrOutputs.createdAt))
    .limit(code ? 100 : 1);
  return (code ? rows.find((r) => slackCardCode(r.output.id) === code) : rows[0])?.output ?? null;
}

function approvedMessage(output: typeof tethrOutputs.$inferSelect): string {
  switch (output.kind) {
    case "org_change":
      return `Approved and applied — ${output.title}. It's live now; you can revert it on the Company page.`;
    case "agent_proposal":
      return `Approved — creating the agent now (${output.title}). It starts paused; enable its schedule when you're ready.`;
    case "drive_change":
      return `Approved — ${output.title} moved to the archive folder. It's recoverable any time; nothing is ever hard-deleted.`;
    default:
      return `Approved and published — ${output.title}.`;
  }
}

/**
 * Resume the conversation thread for a Slack origin, if one is live. Channel
 * threads always continue; DMs continue within a rolling window unless the
 * user opens a new topic. Returns the threadId to reuse, or null to start fresh.
 */
export async function resolveContinuationThreadId(
  db: Db,
  companyId: string,
  sourceKey: string | null,
  opts: { isDM?: boolean; nowMs?: number } = {},
): Promise<string | null> {
  if (!sourceKey) return null;
  const [prior] = await db
    .select({ threadId: tethrRouteRuns.threadId, createdAt: tethrRouteRuns.createdAt })
    .from(tethrRouteRuns)
    .where(
      and(
        eq(tethrRouteRuns.companyId, companyId),
        eq(tethrRouteRuns.sourceKey, sourceKey),
      ),
    )
    .orderBy(desc(tethrRouteRuns.createdAt))
    .limit(1);
  if (!prior?.threadId) return null;
  if (!opts.isDM) return prior.threadId; // a channel thread is a conversation
  const now = opts.nowMs ?? Date.now();
  const age = now - new Date(prior.createdAt).getTime();
  return age <= DM_CONTINUITY_WINDOW_MS ? prior.threadId : null;
}

/**
 * Wipe the conversation for a Slack origin: forget the coordinator's recent
 * run-history (so recency recall stops bleeding old chatter in) and drop a
 * reset marker so a later message in this DM/thread starts from a clean slate
 * instead of resuming the pre-reset conversation. Best-effort.
 */
export async function handleConversationReset(
  db: Db,
  companyId: string,
  sourceKey: string | null,
): Promise<void> {
  // Forget @tethr's run-history memories (kind "history" only — facts, rules,
  // and seeded knowledge are untouched).
  const [coordinator] = await db
    .select({ agentId: tethrAgentProfiles.agentId })
    .from(tethrAgentProfiles)
    .where(and(eq(tethrAgentProfiles.companyId, companyId), eq(tethrAgentProfiles.tag, "@tethr")))
    .limit(1);
  if (coordinator) {
    await memoryService(db).clearHistory(companyId, coordinator.agentId).catch(() => {});
  }
  // Cap the conversation: a marker run with a fresh thread so continuity for
  // this origin resolves past everything said before the reset.
  if (sourceKey) {
    const [marker] = await db
      .insert(tethrRouteRuns)
      .values({
        companyId,
        requestText: "(conversation reset)",
        invocationSource: "api",
        sourceKey,
        status: "done",
        resultText: "Conversation reset by the user.",
        llmProvider: "system",
      })
      .returning({ id: tethrRouteRuns.id });
    if (marker) {
      await db
        .update(tethrRouteRuns)
        .set({ threadId: marker.id })
        .where(eq(tethrRouteRuns.id, marker.id));
    }
  }
}

/**
 * Turn an interpreted kickoff into a routed Tethr task: the answer is posted
 * back to the originating thread when the run finishes (a quick "On it" ack
 * only if the run is slow). Replies in the same Slack thread/DM continue the
 * conversation with context. Shared by the HTTP events endpoint (cloud) and
 * the Socket Mode client (local) — @tethr absorbs any request, same entry
 * point as the Console chat.
 */
export async function routeInboundKickoff(
  db: Db,
  interp: {
    requestText: string;
    channel?: string;
    threadTs?: string;
    isDM?: boolean;
    images?: SlackImageRef[];
    files?: SlackFileRef[];
    userId?: string;
  },
): Promise<{ routeRunId: string; threadId: string } | null> {
  const companyId = await resolveTethrCompanyId(db);
  if (!companyId) {
    logger.warn("tethr slack: no Tethr company resolved for inbound kickoff");
    return null;
  }

  const sourceKey = slackSourceKey(interp);
  const now = Date.now();

  // Built-in commands. "/help" and "help" both work (leading slash optional),
  // so they act like slash commands without Slack's native registration. A
  // bare word must match exactly; a slash signals intent, so "/agents foo" also
  // matches on the first word.
  const slashPrefixed = interp.requestText.trim().startsWith("/");
  const bareCommand = interp.requestText.trim().replace(/^\/+/, "").trim();
  const meta = matchMetaCommand(bareCommand, { firstWord: slashPrefixed });
  if (meta === "help") {
    await postSlackMessage({ channel: interp.channel, threadTs: interp.threadTs, text: renderHelpMessage() });
    return null;
  }
  if (meta === "agents") {
    await postSlackMessage({
      channel: interp.channel,
      threadTs: interp.threadTs,
      text: await renderAgentsMessage(db, companyId),
    });
    return null;
  }
  // Usage throttle: pause/resume all agents. Handled here — never routed to the
  // LLM — so it still works when you're at your subscription limit.
  if (meta === "pause" || meta === "resume") {
    const paused = meta === "pause";
    // Phase 31: the pause switch is an admin's, in Slack as in the app.
    const switcher = await slackAdmin(db, companyId, interp.userId);
    if (!switcher) {
      await postSlackMessage({
        channel: interp.channel,
        threadTs: interp.threadTs,
        text: "Only an admin can pause or resume the agents. Ask one, or use the switch in tethr (an admin's Slack account is linked in Setup → Connections).",
      });
      return null;
    }
    await setThrottle(companyId, paused, { by: `${switcher.name} (Slack)`, reason: paused ? "Paused from Slack" : undefined });
    await postSlackMessage({
      channel: interp.channel,
      threadTs: interp.threadTs,
      text: paused
        ? "Agents *paused*. Heartbeats and requests will do no LLM work until you resume — say “resume agents” or flip it on the Tethr Providers page."
        : "Agents *resumed*. The org is live again.",
    });
    return null;
  }
  // An explicit "/something" we don't recognize (and isn't a wipe) → nudge to help.
  if (interp.requestText.trim().startsWith("/") && bareCommand && !isResetPhrase(bareCommand)) {
    const attempted = bareCommand.split(/\s+/)[0];
    await postSlackMessage({
      channel: interp.channel,
      threadTs: interp.threadTs,
      text: `I don't know the command \`/${attempted}\`. Try \`/help\` to see what I can do.`,
    });
    return null;
  }

  // Phase 26.1: an admin reaches the chat brain (memory, connectors, goals, its
  // team), the same tethr as the app. Everyone else gets the classic engine below.
  const { chatBrainAsker, startSlackChatTurn } = await import("./slack-chat.js");
  const asker = await chatBrainAsker(db, companyId, interp.userId);
  if (asker && interp.channel && interp.userId) {
    return startSlackChatTurn(
      db,
      companyId,
      { requestText: interp.requestText, channel: interp.channel, threadTs: interp.threadTs, isDM: interp.isDM, userId: interp.userId, files: interp.files },
      asker,
    );
  }

  // Phase 27: while the chat brain is the company's engine, nobody reaches the old
  // engine from Slack. A sender tethr doesn't recognise used to fall through to it,
  // which answered from the archived specialists' wording and filed a brief to the Drive.
  const classicOff = getIntegrations(companyId).assistant.engine === "session";

  // Wipes are confirmed, not immediate. A reset command asks first and parks
  // any carried question; the next message confirms (wipe) or cancels (route
  // it normally). Requires a sourceKey to correlate the two turns.
  let requestText = interp.requestText;
  let forceFresh = false;
  if (sourceKey && !classicOff) {
    if (isResetPhrase(bareCommand)) {
      // New/repeat reset command → confirm before wiping. Don't route yet.
      pendingResets.set(sourceKey, {
        question: stripResetPhrase(bareCommand),
        expiresAt: now + RESET_CONFIRM_TTL_MS,
      });
      await postSlackMessage({
        channel: interp.channel,
        threadTs: interp.threadTs,
        text: "This clears what I remember from our current conversation (your standing facts and settings stay). Reply *yes* to confirm — or just keep chatting to cancel.",
      });
      return null;
    }
    const pending = pendingResets.get(sourceKey);
    if (pending) {
      pendingResets.delete(sourceKey);
      if (pending.expiresAt > now && isAffirmative(interp.requestText)) {
        await handleConversationReset(db, companyId, sourceKey);
        if (!pending.question) {
          await postSlackMessage({
            channel: interp.channel,
            threadTs: interp.threadTs,
            text: "Cleared — fresh start. What's next?",
          });
          return null;
        }
        // A reset that carried a question ("new topic — how are ads?"): wiped,
        // now answer it in a fresh thread.
        requestText = pending.question;
        forceFresh = true;
      }
      // Not a confirmation (or expired) → the pending wipe is cancelled and this
      // message is treated as an ordinary request.
    }
  }

  // Approve / reject a staged item straight from the thread — no trip to the
  // Queue. Only fires when this thread actually has something pending AND the
  // reply is a clear decision; otherwise it routes as a normal request.
  if (sourceKey && !forceFresh) {
    const decision = slackDecisionIntent(requestText);
    if (decision) {
      const code = slackDecisionCode(requestText);
      const pending = await findPendingGatedForThread(db, companyId, sourceKey, code);
      if (pending && !code && !bareWordDecides(pending)) {
        // A card that changes the team or spends money is never decided by a bare word (audit A5).
        await postSlackMessage({
          channel: interp.channel,
          threadTs: interp.threadTs,
          text: `To ${decision} "${pending.title}" from Slack, ${slackDecisionWords(pending.id)} here. Or decide it in the Queue.`,
        });
        return null;
      }
      if (pending) {
        // Phase 31: a person on the team approves from Slack by the same rights as in the app
        // (an admin; the asking agent's person; whoever asked, for an ordinary card), capped like
        // their sign-in. The overseer roster and the env list still name approvers an admin vouched for.
        const { memberForSlackId, whoIsMember } = await import("./identity.js");
        const { cardRightsService } = await import("./card-rights.js");
        const member = await memberForSlackId(db, companyId, interp.userId);
        const mayDecide = member
          ? ((await cardRightsService(db).decideViews(companyId, await whoIsMember(db, companyId, member), [pending], { deciding: decision === "approve" })).get(pending.id)?.can ?? false)
          : false;
        const approver = member && mayDecide ? { slackId: interp.userId!, name: member.name } : resolveSlackApprover(getRoster(companyId), interp.userId);
        if (!approver) {
          logger.warn(
            { companyId, outputId: pending.id, slackUser: interp.userId ?? null },
            "tethr slack: thread decision refused — sender is not an approver",
          );
          await postSlackMessage({
            channel: interp.channel,
            threadTs: interp.threadTs,
            text:
              `Only an approver can ${decision} "${pending.title}" from Slack. ` +
              "Decide it in the Queue, or ask an admin to add your Slack member ID to the overseer roster in Tethr Settings.",
          });
          return null;
        }
        const { gatingService } = await import("./gating.js");
        try {
          const decided = await gatingService(db).decide({
            companyId,
            outputId: pending.id,
            decision,
            reviewer: `${approver.name} (Slack)`,
            decidedBy: { memberId: member && mayDecide ? member.id : null, name: approver.name },
          });
          // A drive_change apply can fail cleanly (file moved/vanished since
          // staging) — say so instead of claiming the archive happened.
          const applyError =
            pending.kind === "drive_change"
              ? ((decided?.meta as Record<string, unknown> | null)?.applyError as string | undefined)
              : undefined;
          await postSlackMessage({
            channel: interp.channel,
            threadTs: interp.threadTs,
            text:
              decision === "approve"
                ? applyError
                  ? `Couldn't archive — ${applyError}. Nothing was changed.`
                  : approvedMessage(pending)
                : `Rejected — "${pending.title}" discarded. Nothing changed.`,
          });
        } catch (err) {
          await postSlackMessage({
            channel: interp.channel,
            threadTs: interp.threadTs,
            text: `Couldn't ${decision} that: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
        return null;
      }
      // No pending item in this thread → fall through and route it normally.
    }
  }

  if (classicOff) {
    const { answerUnknownSlackSender } = await import("./slack-chat.js");
    await answerUnknownSlackSender(db, companyId, { channel: interp.channel, threadTs: interp.threadTs, userId: interp.userId });
    return null;
  }

  // Continuity: reuse the live thread for this Slack origin unless we just reset.
  const threadId = forceFresh
    ? null
    : await resolveContinuationThreadId(db, companyId, sourceKey, { isDM: interp.isDM });

  // Download any shared screenshots so the model can see them (live vision).
  const attachments = interp.images?.length
    ? await fetchSlackImageAttachments(interp.images)
    : undefined;
  // If image(s) were attached but NONE could be read (the Slack app is missing
  // the files:read scope, or an unsupported file), tell the agent so it says so
  // plainly instead of answering blind on the text alone — that silent guess is
  // the #1 cause of a confusing, "irrelevant" reply.
  if (interp.images?.length && !attachments?.length) {
    requestText =
      `${requestText}\n\n[System note: the user attached ${interp.images.length} image(s) that could NOT be read` +
      ` — most likely the Slack app is missing the "files:read" scope, or the file is an unsupported type.` +
      ` Do not guess at the image's contents or run generic research as if you saw it. Briefly tell the user` +
      ` you couldn't open the attachment, name the likely fix (add the files:read scope and reinstall the` +
      ` Slack app, or paste the key details as text), and stop.]`;
  }

  // Dynamic import breaks the notify → slack → routing → notify module cycle.
  const { routingService } = await import("./routing.js");
  const routing = routingService(db);
  type RunResult = {
    status: string;
    resultText: string;
    outputs: Array<{ title: string; gated: boolean; agentTag: string }>;
    escalations: Array<{ agentTag: string; note: string; urgency: string }>;
  };
  let runPromise!: Promise<RunResult>;
  const ids = await new Promise<{ routeRunId: string; threadId: string }>((resolve, reject) => {
    runPromise = routing
      .routeRequest({
        companyId,
        requestText,
        invocationSource: "api",
        threadId,
        sourceKey,
        attachments,
        hopDelayMs: 0,
        onStarted: resolve,
      })
      .catch((err) => {
        reject(err);
        return {
          status: "failed",
          resultText: err instanceof Error ? err.message : String(err),
          outputs: [],
          escalations: [],
        };
      });
  });

  // Ack only if the answer is slow — a fast reply just answers, like a person.
  let settled = false;
  const ackTimer = setTimeout(() => {
    if (settled) return;
    void postSlackMessage({
      channel: interp.channel,
      threadTs: interp.threadTs,
      text: "On it — answer coming in this thread.",
    });
  }, ACK_AFTER_MS);

  // Post the actual answer back to the thread when the run finishes. Fire and
  // forget: the events endpoint must return fast, Slack retries on slow acks.
  void runPromise
    .then(async (result) => {
      settled = true;
      clearTimeout(ackTimer);
      await postAnswerToThread(interp, result);
      // Show exactly what landed in the Drive, with a copyable path per file.
      await postFiledFilesToThread(db, companyId, interp, ids.routeRunId);
      await tagOverseersInThread(db, companyId, interp, result);
    })
    .catch((err) => {
      settled = true;
      clearTimeout(ackTimer);
      logger.warn({ err }, "tethr slack: failed to post the answer back");
    });
  return ids;
}

/**
 * When the run staged gated work or an agent escalated, tag the responsible
 * agent's human overseer directly in the originating thread — the two moments a
 * human actually needs to step in. Best-effort; never throws into the caller.
 */
async function tagOverseersInThread(
  db: Db,
  companyId: string,
  interp: { channel?: string; threadTs?: string },
  result: {
    outputs: Array<{ title: string; gated: boolean; agentTag: string }>;
    escalations: Array<{ agentTag: string; note: string; urgency: string }>;
  },
): Promise<void> {
  const lines: string[] = [];
  // Cache overseer lookups per agent so we don't re-query for each item.
  const overseerByAgent = new Map<string, Overseer>();
  const overseerFor = async (agentTag: string): Promise<Overseer> => {
    const cached = overseerByAgent.get(agentTag);
    if (cached) return cached;
    const o = await resolveOverseer(db, companyId, agentTag);
    overseerByAgent.set(agentTag, o);
    return o;
  };

  for (const esc of result.escalations) {
    const o = await overseerFor(esc.agentTag);
    const flag = esc.urgency === "high" ? " *(high priority)*" : "";
    lines.push(`${overseerMention(o)} — ${esc.agentTag} needs your call${flag}: ${esc.note}`);
  }
  for (const out of result.outputs.filter((o) => o.gated)) {
    const o = await overseerFor(out.agentTag);
    lines.push(
      `${overseerMention(o)} — ${out.agentTag} staged “${out.title}” for your review. Approve it in the Tethr Queue before it goes anywhere.`,
    );
  }
  if (!lines.length) return;
  await postSlackMessage({
    channel: interp.channel,
    threadTs: interp.threadTs,
    text: lines.join("\n"),
  });
}

/** Friendly label for an output kind (brief → "Brief", blog_draft → "Blog draft"). */
export function kindLabel(kind: string): string {
  return kind
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .replace(/\bIcp\b/, "ICP");
}

export interface FiledFile {
  title: string;
  kind: string;
  agent?: string;
  path: string;
  /** "> "-quoted opening lines of the content (from contentPreview). */
  snippet?: string;
  wordCount?: number;
}

/**
 * The "here's what I filed" message: a detail line (title · type · agent), a
 * short content snippet so the human can sanity-check without opening Drive,
 * and the file path in a copyable code block, per file. Pure — returns null
 * when nothing was filed so the caller posts nothing.
 */
export function buildFiledFilesMessage(files: FiledFile[]): string | null {
  if (!files.length) return null;
  const header =
    files.length === 1
      ? "*Filed to your shared Drive*"
      : `*Filed ${files.length} files to your shared Drive*`;
  const blocks = files.map((f) => {
    const words = f.wordCount ? `  ·  ${wordCountLabel(f.wordCount)}` : "";
    const detail = `• *${f.title}*  ·  ${kindLabel(f.kind)}${f.agent ? `  ·  ${f.agent}` : ""}${words}`;
    const snippet = f.snippet ? `\n${f.snippet}` : "";
    // Fenced code block → one-tap copy of the exact path in the folder.
    return `${detail}${snippet}\n\`\`\`\n${f.path}\n\`\`\``;
  });
  return `${header}\n${blocks.join("\n")}`;
}

/**
 * After a run, tell the user exactly what landed in the shared Drive: for each
 * published deliverable that mirrored to a folder, a detail line and the file
 * path in a copyable code block. Best-effort — never throws into the caller,
 * and posts nothing when no files were written.
 */
async function postFiledFilesToThread(
  db: Db,
  companyId: string,
  interp: { channel?: string; threadTs?: string },
  routeRunId: string,
): Promise<void> {
  try {
    const rows = await db
      .select({ title: tethrOutputs.title, kind: tethrOutputs.kind, body: tethrOutputs.body, meta: tethrOutputs.meta })
      .from(tethrOutputs)
      .where(
        and(
          eq(tethrOutputs.companyId, companyId),
          eq(tethrOutputs.routeRunId, routeRunId),
          eq(tethrOutputs.status, "published"),
        ),
      );

    // The Drive-relative prefix the user sees in Finder (e.g. "00 Tethr").
    const root = mirrorDir();
    const base = root ? path.basename(root) : null;

    const files: FiledFile[] = [];
    for (const r of rows) {
      const meta = (r.meta ?? {}) as Record<string, unknown>;
      const mirror = meta.mirror as { relPath?: string } | undefined;
      if (!mirror?.relPath) continue; // only files that actually reached a folder
      const preview = contentPreview(r.body ?? "");
      files.push({
        title: r.title,
        kind: r.kind,
        agent: typeof meta.agentTag === "string" ? meta.agentTag : undefined,
        path: base ? `${base}/${mirror.relPath}` : mirror.relPath,
        snippet: preview?.snippet,
        wordCount: preview?.wordCount,
      });
    }

    const text = buildFiledFilesMessage(files);
    if (!text) return;
    await postSlackMessage({ channel: interp.channel, threadTs: interp.threadTs, text });
  } catch (err) {
    logger.warn({ err }, "tethr slack: failed to post the filed-files summary");
  }
}

/** Post a run's result to the originating thread, chunking long answers. */
async function postAnswerToThread(
  interp: { channel?: string; threadTs?: string },
  result: { status: string; resultText: string },
): Promise<void> {
  const answer = (result.resultText || "").trim();
  if (result.status === "failed") {
    await postSlackMessage({
      channel: interp.channel,
      threadTs: interp.threadTs,
      text: `That didn't work: ${answer.slice(0, 500) || "unknown error"}`,
    });
    return;
  }
  if (!answer) {
    await postSlackMessage({
      channel: interp.channel,
      threadTs: interp.threadTs,
      text: "Done — no text output (check the Tethr Console).",
    });
    return;
  }
  const gatedNote =
    "\n\n_This is staged in the Tethr Queue — review it before it goes anywhere._";
  const full = result.status === "gated" ? answer + gatedNote : answer;
  // Slack renders its own mrkdwn, not GitHub Markdown — translate so headers,
  // bold, and tables never post as raw ## / ** / | pipes |.
  const chunks = chunkSlackText(toSlackMrkdwn(full));
  const posted = chunks.slice(0, MAX_ANSWER_CHUNKS);
  if (chunks.length > MAX_ANSWER_CHUNKS) {
    posted[posted.length - 1] += "\n\n_(truncated — full text in the Tethr Console)_";
  }
  for (const chunk of posted) {
    await postSlackMessage({
      channel: interp.channel,
      threadTs: interp.threadTs,
      text: chunk,
    });
  }
}

let socketStarted = false;
let socketConnected = false;

/** Socket Mode for the health check: is it switched on (an app token was set at start), and is its connection up right now. */
export function slackSocketState(): { enabled: boolean; connected: boolean } {
  return { enabled: socketStarted, connected: socketConnected };
}

/** Minimal WebSocket surface we use (avoids a DOM lib dependency in tsconfig). */
interface SlackWs {
  onmessage: (ev: { data: unknown }) => void;
  onclose: () => void;
  onerror: () => void;
  send(data: string): void;
  close(): void;
}

/**
 * Slack Socket Mode: receive events over an outbound WebSocket — no public URL,
 * no tunnel — so tag/DM works with the whole stack on a laptop. Enabled by
 * `SLACK_APP_TOKEN` (xapp-…, scope `connections:write`). Needs a global
 * WebSocket (Node ≥ 22); logs + no-ops otherwise. Fire-and-forget; reconnects.
 */
export async function startSlackSocketMode(db: Db): Promise<void> {
  const appToken = process.env.SLACK_APP_TOKEN?.trim();
  if (!appToken) return;
  socketStarted = true;
  const WS = (globalThis as unknown as { WebSocket?: new (url: string) => SlackWs }).WebSocket;
  if (!WS) {
    logger.warn("SLACK_APP_TOKEN set but no global WebSocket (need Node ≥ 22); Socket Mode disabled");
    return;
  }
  let stopped = false;
  const scheduleReconnect = () => {
    if (!stopped) setTimeout(() => void connect(), 5000);
  };
  const connect = async (): Promise<void> => {
    if (stopped) return;
    let url: string | undefined;
    try {
      const res = await fetch("https://slack.com/api/apps.connections.open", {
        method: "POST",
        headers: {
          authorization: `Bearer ${appToken}`,
          "content-type": "application/x-www-form-urlencoded",
        },
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; url?: string; error?: string };
      if (!data.ok || !data.url) {
        logger.warn({ error: data.error }, "slack socket: apps.connections.open failed");
        scheduleReconnect();
        return;
      }
      url = data.url;
    } catch (err) {
      logger.warn({ err }, "slack socket: open error");
      scheduleReconnect();
      return;
    }
    if (!url) {
      scheduleReconnect();
      return;
    }
    const ws = new WS(url);
    ws.onmessage = (ev: { data: unknown }) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
      } catch {
        return;
      }
      if (msg.type === "hello") {
        socketConnected = true;
        logger.info("tethr slack: Socket Mode connected");
        return;
      }
      if (typeof msg.envelope_id === "string") {
        try {
          ws.send(JSON.stringify({ envelope_id: msg.envelope_id }));
        } catch {
          /* ack is best-effort */
        }
      }
      if (msg.type === "disconnect") {
        try {
          ws.close();
        } catch {
          /* onclose schedules reconnect */
        }
        return;
      }
      if (msg.type === "events_api" && msg.payload) {
        // Phase 21: the watcher hears channel conversations tethr is in (memory only).
        void import("./watch.js").then((w) => w.hearSlackEvent(msg.payload)).catch(logFailure("watcher hearing a Slack event"));
        const interp = interpretSlackEvent(msg.payload);
        if (interp.type === "kickoff") {
          void routeInboundKickoff(db, interp).catch((err) =>
            logger.warn({ err }, "tethr slack: Socket Mode route failed"),
          );
        }
      }
    };
    ws.onclose = () => {
      socketConnected = false;
      scheduleReconnect();
    };
    ws.onerror = () => {
      try {
        ws.close();
      } catch {
        /* onclose schedules reconnect */
      }
    };
  };
  void connect();
}

// ---- Phase 21: small read-only lookups (cached) ------------------------------------

let botUserIdCache: string | null = null;

/** tethr's own Slack user id, to spot messages addressed to it. Null when Slack isn't set up or the lookup fails. */
export async function slackBotUserId(): Promise<string | null> {
  if (botUserIdCache) return botUserIdCache;
  const token = slackBotToken();
  if (!token) return null;
  try {
    const res = await fetch(`${SLACK_API}/auth.test`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; user_id?: string };
    botUserIdCache = data.ok && data.user_id ? data.user_id : null;
  } catch {
    botUserIdCache = null;
  }
  return botUserIdCache;
}

const channelLabelCache = new Map<string, string>();

/** How to name a conversation to people: "#growth", "a group DM", or "Slack" when it can't be looked up. */
export async function slackChannelLabel(channel: string): Promise<string> {
  const known = channelLabelCache.get(channel);
  if (known) return known;
  const token = slackBotToken();
  let label = "Slack";
  if (token) {
    try {
      const res = await fetch(`${SLACK_API}/conversations.info?channel=${encodeURIComponent(channel)}`, { headers: { authorization: `Bearer ${token}` } });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; channel?: { name?: string; is_mpim?: boolean } };
      if (data.ok && data.channel?.name) label = data.channel.is_mpim ? "a group DM" : `#${data.channel.name}`;
    } catch {
      // keep "Slack"
    }
  }
  channelLabelCache.set(channel, label);
  return label;
}
