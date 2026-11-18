import type { SlackClient, SlackUploadFile } from "../../tethr/slack-client.ts";

// A stand-in for Slack (phase 35): records every post, edit, delete and upload,
// and keeps the messages as Slack would show them now (edits applied, deleted
// ones gone). A post to a member's U… id lands in their DM, D….

export interface FakeMessage {
  channel?: string;
  threadTs?: string;
  text: string;
  /** What it said when it was posted (before any edit). */
  postedText: string;
  ts: string;
  deleted?: boolean;
}

export interface FakeUpload {
  channel: string;
  threadTs?: string;
  comment?: string;
  files: SlackUploadFile[];
}

export function fakeSlack() {
  let n = 0;
  const posts: FakeMessage[] = [];
  const edits: Array<{ channel: string; ts: string; text: string }> = [];
  const removed: Array<{ channel: string; ts: string }> = [];
  const uploads: FakeUpload[] = [];
  const state = {
    /** The next uploads fail with this Slack error (e.g. "missing_scope"). */
    uploadError: null as string | null,
    /** The next edits fail (e.g. the message was deleted). */
    failEdits: false,
  };
  const dmOf = (channel?: string) => (channel && /^U[A-Z0-9]+$/.test(channel) ? `D${channel.slice(1)}` : channel);
  const client: SlackClient = {
    async post(input) {
      n += 1;
      const ts = `${1000 + n}.000100`;
      posts.push({ channel: input.channel, ...(input.threadTs ? { threadTs: input.threadTs } : {}), text: input.text, postedText: input.text, ts });
      return { ok: true, ts, channel: dmOf(input.channel) };
    },
    async update(input) {
      edits.push(input);
      const message = posts.find((m) => m.ts === input.ts && !m.deleted);
      if (state.failEdits || !message) return { ok: false, error: "message_not_found" };
      message.text = input.text;
      return { ok: true };
    },
    async remove(input) {
      removed.push(input);
      const message = posts.find((m) => m.ts === input.ts);
      if (message) message.deleted = true;
      return { ok: Boolean(message) };
    },
    async upload(input) {
      if (state.uploadError) return { ok: false, error: state.uploadError };
      uploads.push(input);
      return { ok: true };
    },
  };
  return {
    client,
    posts,
    edits,
    removed,
    uploads,
    get uploadError() {
      return state.uploadError;
    },
    set uploadError(value: string | null) {
      state.uploadError = value;
    },
    get failEdits() {
      return state.failEdits;
    },
    set failEdits(value: boolean) {
      state.failEdits = value;
    },
    /** The messages as Slack shows them now. */
    shown: () => posts.filter((m) => !m.deleted).map(({ channel, threadTs, text }) => ({ channel, ...(threadTs ? { threadTs } : {}), text })),
    reset() {
      posts.length = 0;
      edits.length = 0;
      removed.length = 0;
      uploads.length = 0;
      state.uploadError = null;
      state.failEdits = false;
    },
  };
}
