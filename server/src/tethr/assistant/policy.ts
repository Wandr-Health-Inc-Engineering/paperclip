import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isPrivateHost } from "../net.js";
import { areaById, isAreaId } from "../growth-map/areas.js";
import { labelOfServer, providerOfServer, splitMcpTool } from "../connections/labels.js";
import { medicalClaimReason } from "../screen.js";

export { isPrivateHost, resolvesToPrivateHost } from "../net.js";

// The approval gate's policy (phase 18). Every tool call the chat's Claude
// session makes passes through the PreToolUse hook → POST /tethr/hooks/pre →
// classify() + decide() here. Pure functions: no I/O, fully unit-tested.
//
// Classes: read (look only) · draft (prepared, not sent) · write (changes
// something) · public (reaches someone outside Wandr) · money · medical ·
// destructive (deletes or overwrites) · web (opens a web page) · builtin
// (Claude's own safe tools) · workspace (file write inside Tethr's workspace) ·
// shell · blocked (anything else).
//
// Modes per connector: off · read · ask (approval required) · auto. Under auto,
// money, public (outside people) and destructive ask unless that connector's
// autonomy says otherwise (Mark, 2026-11-10: "any connector needs to have
// ability to be autonomous or manual with approval"); money runs on its own
// only under a monthly cap. Medical always asks, on every connector. Web pages
// are free until the thread has read connector data (a "tainted" thread);
// after that a page outside Wandr's own domains asks, since a URL can carry
// private data out.

export type ToolClass =
  | "read"
  | "draft"
  | "write"
  | "public"
  | "money"
  | "medical"
  | "destructive"
  | "web"
  | "builtin"
  | "workspace"
  | "shell"
  | "blocked";

export type ConnectorMode = "off" | "read" | "ask" | "auto";

export interface Classified {
  tool: string;
  /** Human label of the connector ("Gmail", "Google Calendar"), null for built-ins. */
  connector: string | null;
  /** MCP server segment ("claude_ai_Gmail"), null for built-ins. */
  server: string | null;
  cls: ToolClass;
  /** One line for activity rows and approval cards. */
  summary: string;
  /** Why it's blocked, for blocked built-ins. */
  blockedReason?: string;
  /** What it would do can't be shown on a card (a saved draft sent as it is): it runs only on its own, never by approval. */
  opaque?: string;
  /** web: the page is on one of Wandr's own domains. */
  internalHost?: boolean;
  /** web: the address itself can carry text out (a query string, a long or coded path
   * segment or host label), so it asks even before the thread is tainted (audit H2). */
  carriesData?: boolean;
  /** An ad platform: its deletes always ask, and its ad text is screened for medical claims, not words like "prescription". */
  adPlatform?: boolean;
  /** A write that lands where other people can see it (a channel, a shared folder or calendar, a
   * spreadsheet): once the chat has read private data it counts as reaching outside people (audit M2). */
  sharedPlace?: string;
}

/** The autonomy decide() needs for one connector (integrations.ts ConnectorAutonomy). */
export interface KindAutonomy {
  spend: { mode: "ask" | "auto"; monthlyCapUsd: number | null };
  outside: "ask" | "auto";
  deletes: "ask" | "auto";
}

export interface PolicyContext {
  workspaceDir: string;
  /** Folders built-in read tools may look in (workspace, 00 Tethr). */
  readableRoots: string[];
  /** Email domains / addresses counted as inside Wandr (e.g. "travelwithwandr.com"). */
  internalAddresses: string[];
  /** The Claude session's working directory; relative tool paths resolve against
   * it (defaults to workspaceDir). Never the server's own cwd. */
  cwd?: string;
}

export type Decision =
  | { action: "allow"; note?: string }
  | { action: "deny"; reason: string }
  | { action: "ask"; reason: string };

const SAFE_BUILTINS = new Set([
  "ToolSearch",
  "TodoWrite",
  "WebSearch",
  "Skill",
  "Task",
  "TaskCreate",
  "TaskGet",
  "TaskList",
  "TaskUpdate",
  "TaskOutput",
]);
const READ_BUILTINS = new Set(["Read", "Glob", "Grep", "LS"]);
const WRITE_BUILTINS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

type Rule = [RegExp, ToolClass];
// Order matters: first match wins. Tool names are the suffix after mcp__<server>__.
const CONNECTOR_RULES: Record<string, Rule[]> = {
  Gmail: [
    [/^(get_|list_|search_)/, "read"],
    [/^(create_draft|update_draft|delete_draft)$/, "draft"],
    [/^(send_message|reply|forward)$/, "write"],
    [/^(trash_|delete_label$)/, "destructive"],
    [/.*/, "write"], // labels, spam: change the inbox
  ],
  Slack: [
    [/^slack_(read_|search_|list_|get_)/, "read"],
    [/^slack_send_message_draft$/, "draft"],
    [/.*/, "write"],
  ],
  "Google Calendar": [
    [/^(list_|get_|search_|suggest_time$)/, "read"],
    [/^delete_event$/, "destructive"],
    [/.*/, "write"],
  ],
  "Google Drive": [
    [/^(search_files|read_file_content|download_file_content|list_|get_)/, "read"],
    [/^share_file$/, "public"],
    [/^(trash_file|update_file)$/, "destructive"],
    [/.*/, "write"],
  ],
  "Google Sheets": [
    [/^get_/, "read"],
    [/^batch_clear_values$/, "destructive"],
    [/.*/, "write"],
  ],
  Stripe: [
    [/^(stripe_api_read|stripe_api_search|stripe_api_details|stripe_analytics|stripe_reports|search_stripe_documentation|list_available_accounts_or_orgs|stripe_implementation_planner)$/, "read"],
    [/^(stripe_api_write|manage_stripe_accounts|atlas_company_formation)$/, "money"],
    [/.*/, "write"],
  ],
  Mercury: [
    [/^(get|list)/i, "read"],
    [/^request(Send|Transfer)Money$/, "money"],
    [/^archive/i, "destructive"],
    [/.*/, "write"], // budgets, categories, receipts: bookkeeping
  ],
  // tethr's own Google Ads tools. What a change does to spending is worked out
  // against the account before deciding (spend/guard.ts): a budget raise or a
  // campaign turned on is money, lowering or pausing is a plain change.
  "Google Ads": [
    [/^ads_set_budget$/, "money"],
    [/^(ads_create_campaign|ads_change)$/, "write"],
    // Phase 35: a GAQL SELECT (googleAds:search only reads) and place lookups.
    [/^(ads_query|ads_find_location)$/, "read"],
    [/.*/, "blocked"],
  ],
  Clay: [
    [/^(get-|get_|list_|search-|query-objects$|ask-question-about-accounts$|load-more-search-results$|render-search-results$)/, "read"],
    [/.*/, "write"], // add-*, run_subroutine* spend Clay credits
  ],
  "Claude Docs": [
    [/^(query|read|export)$/, "read"],
    [/^delete$/, "destructive"],
    [/.*/, "write"],
  ],
  Canva: [
    [/^(get-|list-|search-|read-|help$|resolve-shortlink$)/, "read"],
    [/^publish-brand-template$/, "public"],
    [/.*/, "write"],
  ],
  Figma: [
    [/^(get_|list_|search_|whoami$|weave_get_|weave_list_|weave_find_)/, "read"],
    [/.*/, "write"],
  ],
  // Tethr's own MCP server "tethr" (phase 19): scoring and keyword lookups,
  // run in the Tethr server; they change nothing outside its files/ folder.
  "Tethr tools": [
    // make_document only writes a new file into Tethr's own files/ folder.
    [/^(score_list|keyword_ideas|goals_list|make_document|team_list|growth_map|lessons_due|google_ads_report)$/, "read"],
    // Goals live in Tethr itself: saving one changes nothing outside Tethr.
    [/^(save_goal|save_metric|record_metric)$/, "draft"],
    // Phase 23: running tethr's team happens inside Tethr. New agents and
    // changes still follow the Team setting (an approval card under "Ask me").
    [/^(create_agent|assign_task|update_agent)$/, "draft"],
    // Phase 25: tethr's memory (Hermes, or the built-in store). Saving is
    // internal like goals; searching and reading skills are reads.
    [/^(recall|skill_view)$/, "read"],
    [/^(memory|skill_save)$/, "draft"],
    // Phase 26.9: the growth map lives in Tethr; an audit or link changes nothing outside it.
    [/^map_area$/, "draft"],
    // Phase 26.5-26.6: lessons are proposed, queued and reviewed inside Tethr; only a person applies one.
    [/^(propose_lesson|study|review_lesson)$/, "draft"],
    // The learner's study tools: its plan, findings and skills live in Tethr; only its rooms get them.
    [/^(start_study|review_skills|plan_study|skip_study|submit_findings|apply_skill|tidy_note|fit_skills|finish_study)$/, "draft"],
    // Phase 27: a question to the person is a card inside Tethr. It grants nothing:
    // the answer comes back as their own message.
    // delete_files only stages a card (destructive: always a person's yes).
    [/^(ask|need_connection|delete_files|checklist)$/, "draft"],
    // Phase 30: an approved budget and a person's decision live in Tethr. set_budget
    // itself makes the approval card for a raise; record_decision only notes what was said.
    [/^(set_budget|record_decision)$/, "draft"],
    [/.*/, "blocked"],
  ],
};

const READ_VERB = /^(get|list|search|read|query|fetch|describe|download|export|lookup|find|show|view|count|help|whoami)([-_]|$)/i;
const DESTRUCTIVE_VERB = /^(delete|trash|remove|destroy|purge|archive)([-_]|$)/i;
/** Files Claude Code treats as its own config or instructions. Never writable. */
const CLAUDE_FILES = new Set(["claude.md", "claude.local.md", ".mcp.json"]);
const POSTHOG_READ_VERB = /^\s*(list|get|query|search|read|docs-search|explain|execute-sql|insight\s+(get|list)|dashboard\s+(get|list))\b/i;

// Patient-level clinical content. Deliberately narrow so marketing copy about
// travel meds isn't swept in; anything matching always needs Mark.
const MEDICAL = /\b(prescri(be|bed|ption|ptions)|diagnos(is|ed|e)|patient'?s?|symptoms?|dosage|side effects?|contraindicat\w*|medical history|allerg(y|ies|ic)|pregnan(t|cy)|lab results?)\b/i;

/**
 * Tool names on a company connection's own server (connections/company.ts), by
 * its label. Stripe's server names tools by what they do: looking something up
 * reads, and anything that makes, changes or cancels something moves money or
 * what a customer is charged, so it follows Spending.
 */
const COMPANY_SERVER_RULES: Record<string, Array<[RegExp, ToolClass]>> = {
  Stripe: [
    [/^(list|retrieve|get|search|fetch)_/, "read"],
    [/^(create|update|cancel|finalize|delete|void|pay|refund|send)_/, "money"],
  ],
};

/** "mcp__claude_ai_Google_Calendar__list_events" → { server, connector, name }; "mcp__posthog__exec" → connector "PostHog". */
export function parseMcpTool(tool: string): { server: string; connector: string; name: string } | null {
  const mcp = splitMcpTool(tool);
  // The connector is the connection's label, whichever server provides it (connections/labels.ts).
  return mcp ? { ...mcp, connector: labelOfServer(mcp.server, mcp.name) } : null;
}

/**
 * A tool path as the file Claude Code will actually open (security audit C1,
 * 2026-11-11). Claude Code trims a tool's path and expands a leading "~" or "~/" to
 * the home folder before Read/Grep/Glob run, but the hook sees the raw text, so
 * "~/.paperclip/…" used to resolve to "<cwd>/~/.paperclip/…" here, count as inside
 * 00 Tethr, and be allowed. Relative paths resolve against the Claude session's cwd
 * (not this server's), and symlinks are resolved, so a link inside the folder can't
 * point out of it. "~user" forms are refused (null).
 */
export function toolPath(raw: string, ctx: Pick<PolicyContext, "cwd" | "workspaceDir">): string | null {
  let p = raw.trim();
  if (p === "~") p = os.homedir();
  else if (p.startsWith("~/")) p = path.join(os.homedir(), p.slice(2));
  else if (p.startsWith("~")) return null;
  return realish(path.resolve(ctx.cwd ?? ctx.workspaceDir, p));
}

/** The real path of `abs`: symlinks resolved on its deepest folder that exists, the rest kept. */
function realish(abs: string): string {
  let head = abs;
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(head), ...tail);
    } catch {
      const parent = path.dirname(head);
      if (parent === head) return abs;
      tail.unshift(path.basename(head));
      head = parent;
    }
  }
}

function absPath(file: string, ctx: PolicyContext): string | null {
  return toolPath(file, ctx);
}

function within(abs: string | null, roots: string[]): boolean {
  if (!abs) return false;
  return roots.some((root) => {
    const r = realish(path.resolve(root));
    return abs === r || abs.startsWith(r + path.sep);
  });
}

/** Where the chat may write: anything under files/. Never a dot path or a
 * CLAUDE*.md / .mcp.json anywhere (Claude Code loads those as settings, hooks
 * or instructions; a hook there would run shell commands). Memory.md is a copy
 * tethr writes (phase 25); memories are saved with the memory tool.
 * Returns why a target is refused, or null when it's fine. */
export function workspaceWriteRefusal(abs: string, workspaceDir: string): string | null {
  const rel = path.relative(realish(path.resolve(workspaceDir)), realish(abs));
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return "Tethr only writes inside its workspace folder";
  const parts = rel.split(path.sep);
  const lower = parts.map((p) => p.toLowerCase());
  if (lower.some((p) => p.startsWith(".")) || CLAUDE_FILES.has(lower[lower.length - 1])) {
    return lower[lower.length - 1] === "claude.md"
      ? "CLAUDE.md is generated by Tethr; save memories with the memory tool"
      : "that's a settings file Tethr doesn't let the chat change";
  }
  if (parts.length === 1 && lower[0] === "memory.md") return "Memory.md is a copy Tethr writes; save memories with the memory tool (tethr tools)";
  return parts.length > 1 && lower[0] === "files" ? null : "files go in the files/ folder";
}

/** Input fields that name who a message or invite reaches. Calendar's added and
 * removed attendees count: both get an email from Google. */
const RECIPIENT_FIELDS = [
  "to",
  "cc",
  "bcc",
  "recipients",
  "emails",
  "attendees",
  "attendeeEmails",
  "addedAttendees",
  "addedAttendeeEmails",
  "removedAttendeeEmails",
];

function recipients(input: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const key of RECIPIENT_FIELDS) {
    const v = input[key];
    const list = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,;]/) : [];
    for (const item of list) {
      const s = typeof item === "string" ? item : typeof item === "object" && item ? String((item as Record<string, unknown>).email ?? "") : "";
      const m = s.match(/[^\s<>"]+@[^\s<>"]+/);
      if (m) out.push(m[0].toLowerCase());
    }
  }
  return out;
}

export function isInternal(address: string, internal: string[]): boolean {
  const a = address.toLowerCase();
  return internal.some((entry) => {
    const e = entry.trim().toLowerCase().replace(/^@/, "");
    if (!e) return false;
    return e.includes("@") ? a === e : a.endsWith("@" + e);
  });
}

function words(name: string): string {
  return name.replace(/^slack_/, "").replace(/[-_]+/g, " ").trim();
}

/** A growth-map area's name for a step label ("an area" when the input names none). */
function areaLabel(area: unknown): string {
  return isAreaId(area) ? areaById(area).name : "an area";
}

function summarize(connector: string, name: string, input: Record<string, unknown>): string {
  const to = recipients(input);
  const subject = typeof input.subject === "string" ? input.subject : null;
  if (connector === "Gmail" && /^(send_message|reply|forward|create_draft|update_draft)$/.test(name)) {
    const verb = name.includes("draft") ? "Draft email" : name === "reply" ? "Reply" : name === "forward" ? "Forward" : "Email";
    return `${verb}${to.length ? ` to ${to.join(", ")}` : ""}${subject ? ` — “${subject}”` : ""}`;
  }
  if (connector === "Slack" && /send_message|schedule_message/.test(name)) {
    const ch = input.channel_id ?? input.channel ?? input.channel_name;
    return `Slack message${ch ? ` to ${String(ch)}` : ""}`;
  }
  if (connector === "Tethr tools" && name === "score_list") {
    const n = Array.isArray(input.items) ? input.items.length : 0;
    const from = typeof input.from_file === "string" ? path.basename(input.from_file) : "";
    return `Scoring ${n ? `${n} items` : from ? from : "a list"} with Jev`;
  }
  if (connector === "Tethr tools" && name === "goals_list") return "Reading the goals";
  if (connector === "Tethr tools" && name === "checklist") return `Making you a checklist${typeof input.title === "string" ? `: “${input.title.slice(0, 60)}”` : ""}`;
  if (connector === "Tethr tools" && name === "delete_files") {
    const n = Array.isArray(input.paths) ? input.paths.length : 0;
    return n ? `Asking to delete ${n} file${n === 1 ? "" : "s"}` : "Asking to delete files";
  }
  if (connector === "Tethr tools" && name === "need_connection") return `Asking for a connection${typeof input.connector === "string" ? `: ${input.connector.slice(0, 40)}` : ""}`;
  if (connector === "Tethr tools" && name === "google_ads_report") return `Reading Google Ads (${typeof input.report === "string" ? input.report : "overview"})`;
  if (connector === "Google Ads" && name === "ads_create_campaign") {
    return `Building a Google Ads campaign${typeof input.name === "string" ? ` “${input.name.slice(0, 60)}”` : ""}${input.daily_budget ? ` (${String(input.daily_budget)}/day, paused)` : ""}`;
  }
  if (connector === "Google Ads" && name === "ads_set_budget") {
    return `Setting a Google Ads budget${input.campaign_id ? `: campaign ${String(input.campaign_id)}` : ""}${input.daily_budget ? ` to ${String(input.daily_budget)}/day` : ""}`;
  }
  if (connector === "Google Ads" && name === "ads_change") {
    const changes = Array.isArray(input.changes) ? (input.changes as Array<Record<string, unknown>>) : [];
    const what = changes.slice(0, 3).map((c) => {
      const who = [c.ages, c.genders, c.household_income].flatMap((v) => (Array.isArray(v) ? v.map(String) : typeof v === "string" ? [v] : []));
      // What a change without a target names: its ad, keyword, ad group, campaign or the whole account.
      const where = c.target || who.length ? "" : adsWhere(c);
      return `${String(c.action ?? "change").replace(/_/g, " ")}${c.target ? ` ${String(c.target).replace("_", " ")}` : ""}${c.id && c.target ? ` ${String(c.id)}` : ""}${where}${who.length ? ` ${who.slice(0, 6).join(", ")}` : ""}`;
    });
    return `Changing Google Ads: ${what.join(", ")}${changes.length > 3 ? ` and ${changes.length - 3} more` : ""}`;
  }
  if (connector === "Google Ads" && name === "ads_query") return "Reading Google Ads (a query)";
  if (connector === "Google Ads" && name === "ads_find_location") return "Looking up places for Google Ads";
  if (connector === "Tethr tools" && name === "ask") return `Asking you${typeof input.question === "string" ? `: “${input.question.slice(0, 80)}”` : ""}`;
  if (connector === "Tethr tools" && name === "set_budget") return `Setting the approved budget${typeof input.connection === "string" ? ` for ${input.connection.slice(0, 40)}` : ""}`;
  if (connector === "Tethr tools" && name === "record_decision") return `Recording a decision${typeof input.what === "string" ? `: “${input.what.slice(0, 60)}”` : ""}`;
  if (connector === "Tethr tools" && name === "propose_lesson") return `Proposing a lesson${typeof input.lesson === "string" ? `: “${input.lesson.slice(0, 60)}”` : ""}`;
  if (connector === "Tethr tools" && name === "study") return `Queueing a topic to study${typeof input.topic === "string" ? `: “${input.topic.slice(0, 60)}”` : ""}`;
  if (connector === "Tethr tools" && name === "lessons_due") return "Reading the lessons due for review";
  if (connector === "Tethr tools" && name === "review_lesson") return input.verdict === "retired" ? "Suggesting a lesson be retired" : "Suggesting a lesson be kept";
  if (connector === "Tethr tools" && name === "growth_map") return input.area ? `Reading the growth map (${areaLabel(input.area)})` : "Reading the growth map";
  if (connector === "Tethr tools" && name === "map_area") {
    if (typeof input.score === "number") return `Recording an audit of ${areaLabel(input.area)}`;
    return input.focus === true ? `Setting the focus: ${areaLabel(input.area)}` : `Updating ${areaLabel(input.area)} on the growth map`;
  }
  if (connector === "Tethr tools" && name === "make_document") {
    const format = typeof input.format === "string" ? input.format.toUpperCase() : "document";
    return `Making a ${format}${typeof input.title === "string" ? ` “${input.title.slice(0, 60)}”` : ""}`;
  }
  if (connector === "Tethr tools" && name === "save_goal") {
    return `Saving goal${typeof input.title === "string" ? ` “${input.title.slice(0, 60)}”` : ""}`;
  }
  if (connector === "Tethr tools" && name === "save_metric") {
    return `Saving metric${typeof input.name === "string" ? ` “${input.name.slice(0, 60)}”` : ""}`;
  }
  if (connector === "Tethr tools" && name === "record_metric") return "Recording a goal measurement";
  if (connector === "Tethr tools" && name === "memory") return input.target === "people" ? "Saving to memory (people)" : "Saving to memory";
  if (connector === "Tethr tools" && name === "recall") {
    return typeof input.query === "string" && input.query.trim() ? `Searching past chats for “${input.query.trim().slice(0, 60)}”` : "Reading a past chat";
  }
  if (connector === "Tethr tools" && name === "skill_view") return `Loading the skill${typeof input.name === "string" ? ` “${input.name.slice(0, 60)}”` : ""}`;
  if (connector === "Tethr tools" && name === "skill_save") return `Saving a skill${typeof input.name === "string" ? ` “${input.name.slice(0, 60)}”` : ""}`;
  if (connector === "Tethr tools" && name === "keyword_ideas") {
    const seeds = Array.isArray(input.seeds) ? input.seeds.filter((s) => typeof s === "string").slice(0, 3) : [];
    return `Keyword ideas${seeds.length ? ` for ${seeds.map((s) => `“${String(s).slice(0, 40)}”`).join(", ")}` : ""}`;
  }
  if (connector === "Google Calendar" && /event/.test(name)) {
    const title = input.summary ?? input.title;
    return `Calendar: ${words(name)}${title ? ` — “${String(title)}”` : ""}`;
  }
  return `${connector}: ${words(name)}`;
}

/** " ad 1~2", " campaign 111", " account": what an ads change without a target is about, for its step and card. */
function adsWhere(c: Record<string, unknown>): string {
  const v = (x: unknown) => (typeof x === "string" || typeof x === "number" ? String(x).slice(0, 40) : "");
  // "update ad 1~2", not "update ad ad 1~2".
  const said = ` ${String(c.action ?? "").replace(/_/g, " ")} `;
  const named = (noun: string, id: string) => (said.includes(` ${noun} `) ? ` ${id}` : ` ${noun} ${id}`);
  if (v(c.ad_id)) return named("ad", v(c.ad_id));
  if (v(c.keyword_id)) return named("keyword", v(c.keyword_id));
  if (c.level === "account") return " account";
  if (c.level === "ad_group" || (!v(c.campaign_id) && v(c.ad_group_id))) return named("ad group", v(c.id) || v(c.ad_group_id));
  if (c.level === "campaign" || v(c.campaign_id)) return named("campaign", v(c.id) || v(c.campaign_id));
  return "";
}

function hasText(value: unknown): boolean {
  return typeof value === "string" && value.trim() !== "";
}

/** Calendar event fields every guest sees on their own copy of the event,
 * whether or not Google emails them about the change. Color and reminders are
 * the user's own and aren't listed. */
const GUEST_VISIBLE_EVENT_FIELDS = [
  "summary",
  "description",
  "location",
  "startTime",
  "endTime",
  "allDay",
  "timeZone",
  "addedAttachments",
  "removedAttachmentFileUrls",
  "addGoogleMeetUrl",
  "googleMeetUrl",
  "visibility",
  "guestPermissions",
  "eventType",
];

/** A send that reaches people the input doesn't name:
 * - a Gmail reply goes to the original sender unless `to` replaces them (cc and
 *   bcc only add people), and reply-all reaches the whole thread;
 * - a forward with nobody listed;
 * - a Calendar update that changes what guests see: it lands on every guest's
 *   copy even with notifications off, and the input doesn't say who the guests
 *   are (a solo event asks too; color and reminder changes don't);
 * - a Calendar RSVP with a note goes to the organizer. (A plain accept or
 *   decline carries no text, so it follows the connector's mode.) */
function leavesForUnnamedPeople(connector: string, name: string, args: Record<string, unknown>, named: string[]): boolean {
  if (connector === "Gmail" && name === "reply") return args.replyAll === true || recipients({ to: args.to }).length === 0;
  if (connector === "Gmail" && name === "forward") return named.length === 0;
  if (connector === "Google Calendar" && name === "update_event") return GUEST_VISIBLE_EVENT_FIELDS.some((key) => args[key] !== undefined);
  if (connector === "Google Calendar" && name === "respond_to_event") return hasText(args.responseComment);
  return false;
}

/** Calendar's `calendarId` names whose calendar gets the event. Someone else's
 * calendar (an address, not "primary" or one of the user's own group
 * calendars) counts as a recipient. */
function calendarOwner(connector: string, args: Record<string, unknown>): string[] {
  if (connector !== "Google Calendar" || typeof args.calendarId !== "string") return [];
  const id = args.calendarId.trim().toLowerCase();
  if (!id.includes("@") || /@group(\.v)?\.calendar\.google\.com$/.test(id)) return [];
  return [id];
}

/**
 * Where a write lands that other people can see, in words for the card, or null.
 * A Slack channel (not a direct message to one person), a Drive file put in a
 * folder (a copy lands beside its original, in whatever folder that is), an event
 * on a calendar that isn't the user's own, a spreadsheet. tethr can't tell who
 * else is there (guests, people outside the company), so after a chat has read
 * private data such a write asks, under the connector's Outside people setting
 * (audit M2, 2026-11-11). Before that, nothing private can be in it.
 */
function sharedPlaceOf(connector: string, name: string, args: Record<string, unknown>): string | null {
  if (connector === "Slack" && /^slack_send_message$/.test(name)) {
    const channel = String(args.channel_id ?? args.channel ?? "").trim();
    // U…/W… is a person (a direct message), D… a direct-message channel; anything else is a channel.
    return /^[UWD][A-Z0-9]+$/.test(channel) && args.reply_broadcast !== true ? null : "a Slack channel";
  }
  if (connector === "Slack" && /^slack_(create_canvas|update_canvas|add_list_record|update_list|update_list_record|schedule_message)$/.test(name)) return "a Slack space other people can see";
  if (connector === "Google Drive" && name === "copy_file") return "a Drive folder";
  if (connector === "Google Drive" && name === "create_file" && hasText(args.parentId)) return "a Drive folder";
  if (connector === "Google Calendar" && /^(create_event|update_event)$/.test(name)) {
    const id = typeof args.calendarId === "string" ? args.calendarId.trim().toLowerCase() : "primary";
    return id === "" || id === "primary" ? null : "a shared calendar";
  }
  if (connector === "Google Sheets") return "a spreadsheet";
  return null;
}

/** The text the medical check reads: the call as written, plus any text content sent as base64 (a Drive upload). */
function medicalText(args: Record<string, unknown>): string {
  const parts = [JSON.stringify(args)];
  for (const key of ["base64Content", "content"]) {
    const value = args[key];
    if (typeof value !== "string" || value.length > 2_000_000 || !/^[A-Za-z0-9+/=\s]+$/.test(value)) continue;
    const text = Buffer.from(value, "base64").toString("utf8");
    // Only text that decodes cleanly (a binary file can't carry words the check reads).
    if (!text.includes("\uFFFD")) parts.push(text);
  }
  return parts.join("\n");
}

/** Classify one tool call. */
export function classify(tool: string, input: Record<string, unknown> | undefined, ctx: PolicyContext): Classified {
  const args = input ?? {};
  const mcp = parseMcpTool(tool);
  if (!mcp) {
    if (tool === "WebFetch") {
      let host = "";
      try {
        host = new URL(String(args.url)).hostname.toLowerCase();
      } catch {
        host = "";
      }
      // Never this Mac or its network: tethr's own API answers loopback requests
      // as Mark (local_trusted), so a page fetch there would read his data.
      if (!host || isPrivateHost(host)) {
        return { tool, connector: null, server: null, cls: "blocked", summary: builtinSummary(tool, args), blockedReason: "the chat can't open pages on this computer or its local network" };
      }
      return {
        tool,
        connector: null,
        server: null,
        cls: "web",
        summary: builtinSummary(tool, args),
        internalHost: isInternalHost(host, ctx.internalAddresses),
        carriesData: urlCanCarryData(String(args.url)),
      };
    }
    if (SAFE_BUILTINS.has(tool)) return { tool, connector: null, server: null, cls: "builtin", summary: builtinSummary(tool, args) };
    if (READ_BUILTINS.has(tool)) {
      const target = String(args.file_path ?? args.path ?? "");
      // A Glob pattern can name its own folder ("/Users/x/**", "../**"): its fixed part counts too.
      const pattern = typeof args.pattern === "string" ? args.pattern.trim() : "";
      const patternRoot = tool === "Glob" && (/^[/~]/.test(pattern) || pattern.split("/").includes("..")) ? pattern.split(/[*?[{]/)[0] || "/" : "";
      if (patternRoot && !within(absPath(patternRoot, ctx), ctx.readableRoots)) {
        return { tool, connector: null, server: null, cls: "blocked", summary: builtinSummary(tool, args), blockedReason: "it's outside Tethr's folders (00 Tethr)" };
      }
      if (target && !within(absPath(target, ctx), ctx.readableRoots)) {
        return { tool, connector: null, server: null, cls: "blocked", summary: builtinSummary(tool, args), blockedReason: "it's outside Tethr's folders (00 Tethr)" };
      }
      return { tool, connector: null, server: null, cls: "builtin", summary: builtinSummary(tool, args) };
    }
    if (WRITE_BUILTINS.has(tool)) {
      const target = String(args.file_path ?? args.notebook_path ?? "");
      const abs = target ? absPath(target, ctx) : null;
      const refusal = abs ? workspaceWriteRefusal(abs, ctx.workspaceDir) : "Tethr only writes inside its workspace folder";
      if (refusal) {
        return { tool, connector: null, server: null, cls: "blocked", summary: builtinSummary(tool, args), blockedReason: refusal };
      }
      return { tool, connector: null, server: null, cls: "workspace", summary: builtinSummary(tool, args) };
    }
    if (tool === "Bash") return { tool, connector: null, server: null, cls: "shell", summary: `Run: ${String(args.command ?? "").slice(0, 120)}` };
    return { tool, connector: null, server: null, cls: "blocked", summary: tool, blockedReason: "that tool isn't available in Tethr's chat" };
  }

  const { server, connector, name } = mcp;
  let cls: ToolClass = READ_VERB.test(name) ? "read" : DESTRUCTIVE_VERB.test(name) ? "destructive" : "write";
  const rules = CONNECTOR_RULES[connector];
  // A company connection's own server names its tools its own way; those names are read first,
  // then the connection's rules, the same ones the claude.ai connector of that label gets.
  const ownNames = providerOfServer(server) === "company" ? (COMPANY_SERVER_RULES[connector] ?? []) : [];
  const matched = [...ownNames, ...(rules ?? [])].find(([re]) => re.test(name));
  if (matched) cls = matched[1];
  // PostHog (the claude.ai connector, or the Claude Code `posthog` server since phase 36): exec
  // runs any command, sorted by that command; render-ui only shows a result it already has.
  if (connector === "PostHog" && name === "exec") {
    const command = String(args.command ?? "");
    cls = POSTHOG_READ_VERB.test(command) ? "read" : /^\s*(delete|remove|archive)\b/i.test(command) ? "destructive" : "write";
  }
  if (connector === "PostHog" && name === "render-ui") cls = "read";
  // A connector tethr has no rules for (Meta Ads, LinkedIn, anything added
  // later): a change that spends money is money, by its name or what it sets.
  if (!rules && cls === "write" && spendsMoney(name, args)) cls = "money";
  const adPlatform = isAdPlatform(connector);
  // Gmail sends a saved draft as it is and ignores every other field, so an
  // approval card could show recipients and text that never go out. The chat
  // sends with the recipients and text written out instead.
  // With Gmail's outside people on Automatic it simply runs; otherwise it's refused, never a card.
  if (connector === "Gmail" && name === "send_message" && hasText(args.draftId)) {
    return {
      tool,
      connector,
      server,
      cls: "public",
      summary: "Send a saved Gmail draft as it is",
      opaque: "sending a saved draft hides who it goes to and what it says; send it with to, subject and body written out so the approval shows them",
    };
  }

  // Tethr's own tools keep everything inside Tethr (a metric named "new patients
  // per month" isn't medical content going anywhere), so the outward checks skip them.
  if (cls !== "read" && cls !== "money" && connector !== "Tethr tools" && adPlatform) {
    // Ads are marketing copy for travel medicine: "prescribed online" is the
    // product, a claim that it cures or prevents something is a licensed person's call.
    if (medicalClaimReason(JSON.stringify(args))) cls = "medical";
  } else if (cls !== "read" && cls !== "money" && connector !== "Tethr tools") {
    const outward = [...recipients(args), ...calendarOwner(connector, args)];
    if ((cls === "write" || cls === "draft") && outward.some((a) => !isInternal(a, ctx.internalAddresses))) {
      // A draft to an outsider is still only a draft; sending/inviting them is public.
      if (cls === "write") cls = "public";
    }
    // Recipients the input doesn't name could be anyone, so those sends count as
    // leaving the company.
    if (cls === "write" && leavesForUnnamedPeople(connector, name, args, outward)) cls = "public";
    if (MEDICAL.test(medicalText(args))) cls = "medical";
  }
  const sharedPlace = cls === "write" ? sharedPlaceOf(connector, name, args) : null;
  return { tool, connector, server, cls, summary: summarize(connector, name, args), ...(adPlatform ? { adPlatform } : {}), ...(sharedPlace ? { sharedPlace } : {}) };
}

/** An advertising platform, by its name (Google Ads, Meta Ads, LinkedIn Ads, Microsoft Advertising…). */
export function isAdPlatform(connector: string | null): boolean {
  return !!connector && /\b(ads?|advertising)\b/i.test(connector);
}

const SPEND_NAME = /(^|[-_]|[a-z](?=[A-Z]))(budget|budgets|bid|bids|spend|enable|activate|resume|launch|boost|purchase|buy|charge|pay|payment|payout|transfer|refund|send[-_]?money)([-_]|[A-Z]|$)/i;
const SPEND_FIELD = /^(budget|daily_?budget|lifetime_?budget|amount|amount_?micros|bid|bid_?amount|max_?cpc|spend_?cap|price|unit_?amount)$/i;
const LIVE_STATUS = /^(enabled|active|live|running|on)$/i;

/** A change that spends money, by its name or by what it sets (a budget, an amount, or switching something on). */
function spendsMoney(name: string, args: Record<string, unknown>): boolean {
  if (SPEND_NAME.test(name)) return true;
  for (const [key, value] of Object.entries(args)) {
    if (SPEND_FIELD.test(key) && value !== null && value !== undefined && value !== "") return true;
    if (/^(status|effective_?status|state)$/i.test(key) && typeof value === "string" && LIVE_STATUS.test(value)) return true;
  }
  return false;
}

const SHARED_PLACE_CONNECTORS = new Set(["Gmail", "Google Calendar", "Google Drive", "Google Sheets", "Slack"]);

/** Which sensitive kinds a connector can do, for its settings (unknown connectors: all three). */
export function kindsForConnector(connector: string): Array<"spend" | "outside" | "deletes"> {
  if (connector === "Google Ads") return ["spend"];
  // tethr's own tools: only delete_files (still a move to the archive). PostHog: its delete commands.
  if (connector === "Tethr tools" || connector === "PostHog") return ["deletes"];
  const rules = CONNECTOR_RULES[connector];
  // An ad account's deletes always ask (runsOnItsOwn), so there's nothing to set for them.
  if (!rules) return isAdPlatform(connector) ? ["spend", "outside"] : ["spend", "outside", "deletes"];
  const classes = new Set(rules.map(([, c]) => c));
  const kinds: Array<"spend" | "outside" | "deletes"> = [];
  if (classes.has("money")) kinds.push("spend");
  // Mail and calendars reach whoever they're addressed to; channels, shared folders and
  // spreadsheets reach whoever is in them once a chat has read private data (audit M2).
  if (classes.has("public") || SHARED_PLACE_CONNECTORS.has(connector)) kinds.push("outside");
  if (classes.has("destructive")) kinds.push("deletes");
  return kinds;
}

/** Is a web host one of Wandr's own (a domain from internalAddresses, or a subdomain)? */
export function isInternalHost(host: string, internal: string[]): boolean {
  return internal.some((entry) => {
    const e = entry.trim().toLowerCase().replace(/^@/, "");
    const domain = e.includes("@") ? e.slice(e.indexOf("@") + 1) : e;
    return !!domain && (host === domain || host.endsWith("." + domain));
  });
}

/**
 * Whether a web address can carry text out by itself (security audit H2, 2026-11-11).
 * Every turn holds the company's memory and goals, so a page fetch is never free of
 * private context: an injected page can ask for `https://x.example/p?d=<notes>`. An
 * ordinary page address (a few words in its path) is fine; a query string, a long or
 * coded path segment, or a long or coded host label (data in a subdomain) asks.
 */
export function urlCanCarryData(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return true;
  }
  if (url.search.length > 1 || url.username || url.password) return true;
  const coded = (part: string, long: number) => part.length >= long || (part.length >= 12 && (part.match(/\d/g)?.length ?? 0) >= 4 && /[a-z]/i.test(part));
  const labels = url.hostname.split(".");
  if (labels.length > 5 || labels.some((l) => coded(l, 20) || (l.length >= 10 && (l.match(/\d/g)?.length ?? 0) >= 3))) return true;
  for (const seg of url.pathname.split("/")) {
    let part = seg;
    try {
      part = decodeURIComponent(seg);
    } catch {
      return true;
    }
    if (coded(part, 40)) return true;
  }
  return false;
}

/** Decide what the gate does with a classified call, given the connector's mode.
 * `tainted`: this thread's session has read connector data. */
export function decide(
  c: Classified,
  opts: {
    mode: ConnectorMode;
    shell: "off" | "ask";
    tainted?: boolean;
    /** The connector's autonomy (integrations.ts autonomyFor). Missing: every sensitive kind asks. */
    autonomy?: KindAutonomy;
    /** money: the call keeps this connector's spending under its monthly cap (spend/guard.ts). */
    withinCap?: boolean;
    /** money: a line for the card when it asks ("Planned $410 a month after this; the cap is $500"). */
    spendNote?: string | null;
    /** Why this call can't run on its own whatever the settings (facts/holds.ts): someone else owns the account, or changed this last. */
    held?: string | null;
  },
): Decision {
  switch (c.cls) {
    case "builtin":
    case "workspace":
      return { action: "allow" };
    case "web":
      if (c.internalHost) return { action: "allow" };
      if (opts.tainted) {
        return { action: "ask", reason: `Tethr approval gate: waiting for approval in tethr (this chat has read your connected tools or files, so opening outside pages needs an ok) — ${c.summary}.` };
      }
      return c.carriesData
        ? { action: "ask", reason: `Tethr approval gate: waiting for approval in tethr (this address carries a query or a long code, which could carry what tethr knows out, so it needs an ok) — ${c.summary}.` }
        : { action: "allow" };
    case "blocked":
      return { action: "deny", reason: `Tethr approval gate: blocked — ${c.blockedReason ?? "not allowed"}.` };
    case "shell":
      return opts.shell === "ask"
        ? { action: "ask", reason: `Tethr approval gate: shell command waiting for approval in tethr — ${c.summary}` }
        : { action: "deny", reason: "Tethr approval gate: shell commands are turned off in Tethr." };
    default:
      break;
  }
  // After the chat has read private data, a write where other people can see it reaches outside people (audit M2).
  const shared = opts.tainted === true && c.cls === "write" && !!c.sharedPlace;
  if (shared) c = { ...c, cls: "public" };
  const label = c.connector ?? "This connector";
  const mode = opts.mode;
  if (mode === "off") return { action: "deny", reason: `Tethr approval gate: ${label} is turned off in Tethr's Integrations.` };
  if (c.cls === "read") return { action: "allow" };
  if (mode === "read") return { action: "deny", reason: `Tethr approval gate: ${label} is read-only in Tethr, so this was not done — ${c.summary}.` };
  if (c.cls === "draft") return { action: "allow" };
  if (mode === "auto" && !opts.held && runsOnItsOwn(c, opts.autonomy, opts.withinCap === true)) return { action: "allow", note: "auto" };
  if (c.opaque) return { action: "deny", reason: `Tethr approval gate: blocked — ${c.opaque}.` };
  const kindWhy =
    c.cls === "money"
      ? `spends money${opts.spendNote ? `; ${opts.spendNote}` : ""}`
      : c.cls === "public"
        ? shared
          ? `goes to ${c.sharedPlace}, where other people can see it, after this chat read private data`
          : "goes outside the company"
        : c.cls === "medical"
          ? "mentions medical details"
          : c.cls === "destructive"
            ? "deletes or overwrites"
            : "";
  const reasons = [kindWhy, opts.held ?? ""].filter(Boolean);
  const why = reasons.length ? ` (${reasons.join("; ")})` : "";
  return { action: "ask", reason: `Tethr approval gate: waiting for approval in tethr${why} — ${c.summary}.` };
}

/** Under Automatic: does this kind of call run without asking? Medical never does. */
function runsOnItsOwn(c: Classified, autonomy: KindAutonomy | undefined, withinCap: boolean): boolean {
  if (c.cls === "write") return true;
  if (!autonomy) return false;
  if (c.cls === "public") return autonomy.outside === "auto";
  // Nothing in an ad account is deleted without a person's yes.
  if (c.cls === "destructive") return autonomy.deletes === "auto" && !c.adPlatform;
  if (c.cls === "money") return autonomy.spend.mode === "auto" && autonomy.spend.monthlyCapUsd !== null && withinCap;
  return false;
}

function builtinSummary(tool: string, args: Record<string, unknown>): string {
  const file = typeof args.file_path === "string" ? path.basename(args.file_path) : null;
  switch (tool) {
    case "ToolSearch":
      return "Looking up tools";
    case "WebSearch":
      return `Searching the web${typeof args.query === "string" ? ` for “${args.query.slice(0, 60)}”` : ""}`;
    case "WebFetch":
      try {
        const u = new URL(String(args.url));
        return `Opening ${u.host}${u.pathname === "/" ? "" : u.pathname.slice(0, 60)}`;
      } catch {
        return "Opening a web page";
      }
    case "Read":
      return `Reading ${file ?? "a file"}`;
    case "Glob":
    case "Grep":
    case "LS":
      return "Searching files";
    case "Write":
      return `Writing ${file ?? "a file"}`;
    case "Edit":
    case "MultiEdit":
      return `Editing ${file ?? "a file"}`;
    case "TodoWrite":
    case "TaskCreate":
    case "TaskUpdate":
      return "Planning";
    default:
      return tool;
  }
}
