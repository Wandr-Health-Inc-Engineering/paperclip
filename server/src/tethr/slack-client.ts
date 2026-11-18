import { logger } from "../middleware/logger.js";
import { postSlackMessage, safeSlackText, slackBotToken, slackChannel, slackConfigured } from "./slack.js";

// Phase 35: the Slack calls beyond posting a message. Mark: "The slack messages
// are basically useless... if we can send actual documents or graphics". tethr
// now edits a message it posted (the "Working on it…" placeholder becomes the
// answer; the living "waiting on you" list changes in place), deletes its own
// message (the list is posted fresh when something new waits), and uploads real
// files with one comment, so a report and its documents arrive together.
//
// Every text that goes out passes safeSlackText, as in postSlackMessage, so a
// title, a file name or an answer can't ping a channel or dress up a link.
// Nothing here runs under tests: a test sets a stand-in with setSlackClientForTests.

export interface SlackPostResult {
  ok: boolean;
  ts?: string;
  /** The conversation it landed in (a DM's D… id when posted to a member's U… id). */
  channel?: string;
  error?: string;
}

export interface SlackResult {
  ok: boolean;
  error?: string;
}

export interface SlackUploadFile {
  /** The file name Slack shows. */
  name: string;
  data: Buffer;
  /** Optional title (the name without its extension when left out). */
  title?: string;
}

export interface SlackClient {
  /** False for a client that can only post: no placeholder is posted to be edited later. */
  edits?: boolean;
  post(input: { channel?: string; threadTs?: string; text: string }): Promise<SlackPostResult>;
  /** Change the text of a message tethr posted (`channel` is the conversation id the post returned). */
  update(input: { channel: string; ts: string; text: string }): Promise<SlackResult>;
  /** Delete a message tethr posted. */
  remove(input: { channel: string; ts: string }): Promise<SlackResult>;
  /**
   * Files into a conversation (a channel or DM id, or a member's U… id, which is
   * opened as a DM), with one comment: the message and its files arrive together.
   */
  upload(input: { channel: string; threadTs?: string; comment?: string; files: SlackUploadFile[] }): Promise<SlackResult>;
}

const SLACK_API = "https://slack.com/api";
const TIMEOUT_MS = 30_000;

/** A Web API call with the bot token: a form body (what every method takes), JSON back. */
async function call(method: string, params: Record<string, string>): Promise<Record<string, unknown> & { ok?: boolean; error?: string }> {
  // Never real Slack under tests, even with a token in the environment.
  if (process.env.VITEST || process.env.NODE_ENV === "test") return { ok: false, error: "test env" };
  const token = slackBotToken();
  if (!token) return { ok: false, error: "no SLACK_BOT_TOKEN" };
  try {
    const res = await fetch(`${SLACK_API}/${method}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown> & { ok?: boolean; error?: string };
    return data.ok ? data : { ...data, ok: false, error: data.error ?? `http ${res.status}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** A member's U… id opened as their DM's D… id (Slack's update, delete and upload calls want the conversation). */
async function conversationOf(channel: string): Promise<{ id: string } | { error: string }> {
  if (!/^[UW][A-Z0-9]+$/.test(channel)) return { id: channel };
  const data = await call("conversations.open", { users: channel });
  const id = (data.channel as { id?: string } | undefined)?.id;
  return data.ok && id ? { id } : { error: data.error ?? "couldn't open the DM" };
}

const realClient: SlackClient = {
  post: (input) => postSlackMessage(input),

  async update(input) {
    const data = await call("chat.update", { channel: input.channel, ts: input.ts, text: safeSlackText(input.text) });
    return { ok: Boolean(data.ok), error: data.ok ? undefined : data.error };
  },

  async remove(input) {
    const data = await call("chat.delete", { channel: input.channel, ts: input.ts });
    return { ok: Boolean(data.ok), error: data.ok ? undefined : data.error };
  },

  async upload(input) {
    if (!input.files.length) return { ok: false, error: "no files" };
    const where = await conversationOf(input.channel || slackChannel());
    if ("error" in where) return { ok: false, error: where.error };
    const ids: Array<{ id: string; title: string }> = [];
    for (const file of input.files) {
      const asked = await call("files.getUploadURLExternal", { filename: file.name, length: String(file.data.byteLength) });
      const url = typeof asked.upload_url === "string" ? asked.upload_url : null;
      const id = typeof asked.file_id === "string" ? asked.file_id : null;
      if (!asked.ok || !url || !id) return { ok: false, error: asked.error ?? "no upload address" };
      // The upload address is Slack's own, signed for this one file: no token rides on it.
      if (!/^https:\/\/files\.slack\.com\//.test(url)) return { ok: false, error: "an upload address that isn't Slack's" };
      try {
        const res = await fetch(url, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: new Uint8Array(file.data), signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (!res.ok) return { ok: false, error: `the upload answered ${res.status}` };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
      ids.push({ id, title: file.title ?? file.name.replace(/\.[A-Za-z0-9]{1,5}$/, "") });
    }
    const done = await call("files.completeUploadExternal", {
      files: JSON.stringify(ids),
      channel_id: where.id,
      ...(input.threadTs ? { thread_ts: input.threadTs } : {}),
      ...(input.comment ? { initial_comment: safeSlackText(input.comment) } : {}),
    });
    return { ok: Boolean(done.ok), error: done.ok ? undefined : done.error };
  },
};

let override: SlackClient | null = null;

/** Tests only: stand in for Slack (it is never configured under tests). */
export function setSlackClientForTests(client: SlackClient | null): void {
  override = client;
}

/** The Slack client: the stand-in under tests, else the real Web API. */
export function slackClient(): SlackClient {
  return override ?? realClient;
}

/** Is there a Slack to talk to: a bot token outside tests, or a test's stand-in. */
export function slackReady(): boolean {
  return Boolean(override) || slackConfigured();
}

/** A client that can only post (the older test seams, which record posts): every other call fails, so callers fall back to posting. */
export function postOnlyClient(post: (input: { channel?: string; threadTs?: string; text: string }) => Promise<{ ok: boolean; ts?: string; channel?: string; error?: string }>): SlackClient {
  const no = async () => ({ ok: false, error: "not supported" });
  return { edits: false, post, update: no, remove: no, upload: no };
}

// ---- Can Slack take files? ------------------------------------------------------
// Without the files:write scope every upload fails. tethr then posts the text with
// the file names, logs it once, and the health check says how to fix it.

let filesBlockedSince: Date | null = null;

/** Note how an upload went: a missing permission is remembered (once in the log) until an upload works. */
export function noteUploadResult(result: SlackResult): void {
  if (result.ok) {
    if (filesBlockedSince) logger.info("tethr slack: files reach Slack again");
    filesBlockedSince = null;
    return;
  }
  if (!isMissingScope(result.error)) return;
  if (!filesBlockedSince) logger.warn("tethr slack: Slack refused a file upload: the Slack app needs the files:write scope. The text went without its files.");
  filesBlockedSince = filesBlockedSince ?? new Date();
}

/** Slack's answer when the app lacks a permission. */
export function isMissingScope(error: string | undefined): boolean {
  return error === "missing_scope" || error === "not_allowed_token_type" || error === "no_permission";
}

/** Since when Slack has refused files (null: it takes them, or nothing was tried). */
export function slackFilesBlockedSince(): Date | null {
  return filesBlockedSince;
}

/** Tests only. */
export function resetSlackFilesStateForTests(): void {
  filesBlockedSince = null;
}
