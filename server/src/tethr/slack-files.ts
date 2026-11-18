import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { TethrRouteHop } from "@paperclipai/db";
import { logger } from "../middleware/logger.js";
import { FILES_DIR, workspaceDir } from "./assistant/workspace.js";
import { mirrorDir } from "./mirror.js";
import { needsPersonReason } from "./screen.js";
import { noteUploadResult, type SlackClient, type SlackResult, type SlackUploadFile } from "./slack-client.js";
import { listWords } from "./slack-words.js";

// Phase 35: finished work arrives as work. The files a turn wrote under files/
// (a report's documents, a chat answer's spreadsheet) go to Slack as real files,
// with the message as their comment, so they arrive together:
// - Markdown is rendered to PDF (documents.ts), so it reads well on a phone; if
//   that fails, the .md goes;
// - images, PDFs, Word, Excel, PowerPoint, CSV and plain text go as they are;
// - text tethr can read (Markdown, CSV, text, and the Office files) is screened
//   first (screen.ts: a person's health details, a key, a card number): a file
//   that fails isn't sent, and the message names it instead;
// - at most 5 files, 20 MB each; anything else is named, not sent.
// Where a file may go is the caller's call (never a channel from a chat that has
// read connector data, never from a sealed room or a private turn).

export const SLACK_FILE_LIMITS = { files: 5, bytes: 20 * 1024 * 1024 };

const AS_PDF = new Set(["md", "markdown"]);
const AS_IS = new Set(["pdf", "png", "jpg", "jpeg", "gif", "webp", "docx", "xlsx", "pptx", "csv", "txt"]);
const READ_AS_TEXT = new Set(["md", "markdown", "csv", "txt"]);
const OFFICE = new Set(["docx", "xlsx", "pptx"]);

/** A file a turn wrote, inside the chat's files/ folder. */
export interface TurnFile {
  abs: string;
  /** Its path under files/ ("plans/q4.md"). */
  rel: string;
  name: string;
}

const extOf = (name: string) => path.extname(name).slice(1).toLowerCase();

function insideFiles(root: string, abs: string): string | null {
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || rel.split(path.sep).some((part) => part.startsWith("."))) return null;
  return rel.split(path.sep).join("/");
}

/**
 * The files a turn wrote (its file hops that worked), each once, newest last.
 * A hop names its file relative to 00 Tethr or to the chat's workspace; only a
 * real file inside the workspace's files/ folder counts (Memory.md, a dot path or
 * a link that leads out never does).
 */
export function turnFiles(hops: TethrRouteHop[] | null | undefined): TurnFile[] {
  const workspace = workspaceDir().dir;
  const root = path.resolve(workspace, FILES_DIR);
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(root);
  } catch {
    return [];
  }
  const mirror = mirrorDir();
  const out = new Map<string, TurnFile>();
  for (const hop of hops ?? []) {
    if (hop.layer !== "tool" || !hop.file || hop.status !== "ok") continue;
    const candidates = [mirror ? path.resolve(mirror, hop.file) : null, path.resolve(workspace, hop.file)].filter((c): c is string => !!c);
    for (const abs of candidates) {
      const rel = insideFiles(root, abs);
      if (!rel) continue;
      try {
        const stat = fs.lstatSync(abs);
        if (!stat.isFile()) continue;
        const real = fs.realpathSync(abs);
        if (!insideFiles(realRoot, real)) continue;
      } catch {
        continue;
      }
      out.delete(rel);
      out.set(rel, { abs, rel, name: path.basename(abs) });
      break;
    }
  }
  return [...out.values()];
}

export interface PreparedFiles {
  /** Ready to upload. */
  upload: SlackUploadFile[];
  /** Each upload's name in tethr (a Markdown file goes as PDF, but is the .md in tethr). */
  inTethr: string[];
  /** Not sent, by name, with why ("plan.md (it has private details)"). */
  notSent: string[];
}

export interface PrepareDeps {
  /** Markdown to a PDF (documents.ts; tests pass a stand-in). */
  renderPdf?: (title: string, markdown: string) => Promise<Buffer>;
}

async function defaultRenderPdf(title: string, markdown: string): Promise<Buffer> {
  const { renderDocument } = await import("./documents.js");
  return renderDocument("pdf", { title, markdown });
}

/** The text a file holds, for the screen; null for a file that has none tethr reads. */
async function readableText(ext: string, data: Buffer): Promise<string | null> {
  if (READ_AS_TEXT.has(ext)) return data.toString("utf8");
  if (OFFICE.has(ext)) {
    const { officeText } = await import("./office-text.js");
    try {
      return officeText(ext as "docx" | "xlsx" | "pptx", data);
    } catch {
      return "";
    }
  }
  return null;
}

/** Make a turn's files ready for Slack: screened, Markdown as PDF, within the limits. */
export async function prepareForSlack(files: TurnFile[], deps: PrepareDeps = {}): Promise<PreparedFiles> {
  const upload: SlackUploadFile[] = [];
  const inTethr: string[] = [];
  const notSent: string[] = [];
  const render = deps.renderPdf ?? defaultRenderPdf;
  for (const file of files) {
    const ext = extOf(file.name);
    if (upload.length >= SLACK_FILE_LIMITS.files) {
      notSent.push(file.name);
      continue;
    }
    if (!AS_PDF.has(ext) && !AS_IS.has(ext)) {
      notSent.push(file.name);
      continue;
    }
    let data: Buffer;
    try {
      const stat = await fsp.stat(file.abs);
      if (stat.size > SLACK_FILE_LIMITS.bytes) {
        notSent.push(`${file.name} (over 20 MB)`);
        continue;
      }
      data = await fsp.readFile(file.abs);
    } catch {
      continue;
    }
    const text = await readableText(ext, data);
    if (text !== null && needsPersonReason(text)) {
      notSent.push(`${file.name} (it has private details)`);
      continue;
    }
    if (AS_PDF.has(ext)) {
      const stem = file.name.replace(/\.[^.]+$/, "") || "document";
      try {
        const pdf = await render(stem, data.toString("utf8"));
        if (pdf.byteLength <= SLACK_FILE_LIMITS.bytes) {
          upload.push({ name: `${stem}.pdf`, data: pdf, title: stem });
          inTethr.push(file.name);
          continue;
        }
      } catch (err) {
        logger.warn({ err, file: file.name }, "tethr slack: couldn't render a Markdown file as PDF; sending the .md");
      }
    }
    upload.push({ name: file.name, data });
    inTethr.push(file.name);
  }
  return { upload, inTethr, notSent };
}

/** "Not attached: plan.md (it has private details). Open it in tethr." */
export function notSentLine(names: string[]): string | null {
  return names.length ? `Not attached: ${listWords(names)}. ${names.length === 1 ? "Open it" : "Open them"} in tethr.` : null;
}

/**
 * Send a message with its files: one upload with the message as the files'
 * comment. When Slack refuses the files (no files:write scope, or an upload that
 * fails), the message goes alone, naming the files.
 */
export async function sendWithFiles(
  client: SlackClient,
  input: { channel: string; threadTs?: string; text: string; files: PreparedFiles },
): Promise<{ ok: boolean; filesSent: boolean }> {
  const names = notSentLine(input.files.notSent);
  const text = [input.text, names].filter(Boolean).join("\n");
  if (input.files.upload.length) {
    const uploaded: SlackResult = await client
      .upload({ channel: input.channel, ...(input.threadTs ? { threadTs: input.threadTs } : {}), comment: text, files: input.files.upload })
      .catch((err) => ({ ok: false, error: String(err) }));
    noteUploadResult(uploaded);
    if (uploaded.ok) return { ok: true, filesSent: true };
    logger.warn({ error: uploaded.error, files: input.files.upload.length }, "tethr slack: files didn't go; sending the text with their names");
  }
  const unsent = input.files.inTethr;
  const fallback = unsent.length ? [input.text, `Files in tethr: ${listWords(unsent)}.`, names].filter(Boolean).join("\n") : text;
  if (!fallback.trim()) return { ok: true, filesSent: false };
  const posted = await client
    .post({ channel: input.channel, ...(input.threadTs ? { threadTs: input.threadTs } : {}), text: fallback })
    .catch((err) => ({ ok: false, error: String(err) }));
  return { ok: posted.ok, filesSent: false };
}
