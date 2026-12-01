// The live map's classifier (phase 30b): one tool step of a chat turn, sorted
// into the station it touches, with a label and a verb phrase for it. The
// station idea follows alexeyw/lot-map (MIT). The server's activity feed and
// the chat map in the UI both read a step through this, so they always agree.
//
// Labels are NAMES ONLY: a tool's plain name, a file's last two path parts, a
// web host without its path or query, a connector's label. Never a search
// query, a message, a tool's input, or anything else the step carried.
// Pure: no I/O, no clock.

export const ACTIVITY_STATIONS = ["you", "memory", "files", "web", "team", "skills", "approvals", "goals", "tools"] as const;
export type ActivityStationName = (typeof ACTIVITY_STATIONS)[number];
export type ActivityStation = ActivityStationName | `connection:${string}`;

/** A station's name as the map and the feed show it. */
export const STATION_LABELS: Record<ActivityStationName, string> = {
  you: "You",
  memory: "Memory",
  files: "Files",
  web: "The web",
  team: "The team",
  skills: "Skills",
  approvals: "Approvals",
  goals: "Goals",
  tools: "Tools",
};

export interface ActivityStep {
  /** The raw tool name: "Read", "mcp__claude_ai_Gmail__search_threads". */
  tool?: string | null;
  /** The connector's label, when the caller already knows it (a run hop's actorTag). */
  connector?: string | null;
  /** For a step that wrote or saved a file: its path. */
  file?: string | null;
  /** The step's own summary line. Read ONLY for a web host ("Opening example.com/…") and a read file's name. */
  summary?: string | null;
  status?: string | null;
}

export interface ClassifiedStep {
  station: ActivityStation;
  /** What the step touched, as a name. */
  label: string;
  /** What was done, as a verb phrase without its subject: "read plans/q4.md". */
  phrase: string;
}

export const ACTIVITY_LABEL_MAX = 80;

// Control characters, and the marks that hide or reorder text (soft hyphen,
// zero-width, bidi overrides and isolates, the byte-order mark).
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f­؜​-‏‪-‮⁠-⁩﻿]/g;

/** A name as it may be shown: one line, no control or direction characters, at most 80 characters. */
export function cleanLabel(text: string): string {
  const clean = text.replace(UNSAFE_CHARS, " ").replace(/\s+/g, " ").trim();
  return clean.length > ACTIVITY_LABEL_MAX ? `${clean.slice(0, ACTIVITY_LABEL_MAX - 1).trimEnd()}…` : clean;
}

/** A file's last two path parts: "files/plans/q4.md" → "plans/q4.md". */
export function fileLabel(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return cleanLabel(parts.slice(-2).join("/"));
}

/** A web host with no port, path or query, at most its last three labels: "www.docs.example.com:443" → "docs.example.com". */
export function hostLabel(host: string): string {
  const name = host.trim().toLowerCase().replace(/:\d+$/, "").replace(/^www\./, "");
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(name)) return "";
  return cleanLabel(name.split(".").slice(-3).join("."));
}

interface McpTool {
  server: string;
  name: string;
}

function parseMcp(tool: string): McpTool | null {
  if (!tool.startsWith("mcp__")) return null;
  const rest = tool.slice(5);
  const sep = rest.indexOf("__");
  return sep > 0 ? { server: rest.slice(0, sep), name: rest.slice(sep + 2) } : null;
}

/** A tool's plain name: "mcp__claude_ai_Gmail__search_threads" → "search threads", "Read" → "Read". */
export function plainToolName(tool: string): string {
  const mcp = parseMcp(tool);
  return cleanLabel((mcp ? mcp.name : tool).replace(/_+/g, " "));
}

/**
 * MCP servers added to Claude Code itself (in a login's own folder, not on
 * claude.ai) that tethr takes for a connection, by their exact name (phase 36).
 * Only these: any other server a login has is not trusted as a connection.
 * The server's tools are named mcp__<name>__<tool>.
 */
export const CLAUDE_CODE_CONNECTOR_SERVERS: Readonly<Record<string, string>> = { posthog: "PostHog" };

/** The connector an outside tool belongs to, from its name alone: "mcp__claude_ai_Google_Calendar__x" → "Google Calendar", "mcp__posthog__exec" → "PostHog". */
function connectorFromName(mcp: McpTool): string {
  const known = Object.prototype.hasOwnProperty.call(CLAUDE_CODE_CONNECTOR_SERVERS, mcp.server) ? CLAUDE_CODE_CONNECTOR_SERVERS[mcp.server] : undefined;
  return cleanLabel(known ?? (mcp.server.startsWith("claude_ai_") ? mcp.server.slice(10).replace(/_/g, " ") : mcp.server));
}

type Sorted = Pick<ClassifiedStep, "station" | "phrase"> & { label?: string };

const FILE_TOOLS: Record<string, string> = { Read: "read", Write: "wrote", Edit: "edited", MultiEdit: "edited", NotebookEdit: "edited" };
const SEARCH_TOOLS = new Set(["Glob", "Grep", "LS"]);
const MEMORY_FILE = "Memory.md";

/** tethr's own tools (the "tethr" MCP server), by station. */
const TETHR_TOOLS: Record<string, Sorted> = {
  ask: { station: "you", phrase: "asked a question" },
  checklist: { station: "you", phrase: "made a checklist" },
  need_connection: { station: "you", phrase: "flagged a connection it needs" },
  memory: { station: "memory", phrase: "saved a note to memory" },
  recall: { station: "memory", phrase: "searched past chats" },
  skill_save: { station: "memory", phrase: "saved a skill" },
  tidy_note: { station: "memory", phrase: "tidied a memory note" },
  record_decision: { station: "memory", phrase: "recorded a decision" },
  make_document: { station: "files", phrase: "made a document" },
  delete_files: { station: "files", phrase: "asked to archive files" },
  team_list: { station: "team", phrase: "looked at the team" },
  create_agent: { station: "team", phrase: "proposed an agent" },
  assign_task: { station: "team", phrase: "handed out a task" },
  update_agent: { station: "team", phrase: "changed an agent" },
  set_budget: { station: "team", phrase: "set a budget" },
  skill_view: { station: "skills", phrase: "loaded a skill" },
  apply_skill: { station: "skills", phrase: "wrote a skill" },
  fit_skills: { station: "skills", phrase: "matched skills to agents" },
  review_skills: { station: "skills", phrase: "started a review of the skills" },
  growth_map: { station: "skills", phrase: "read the skills map" },
  map_area: { station: "skills", phrase: "updated the skills map" },
  propose_lesson: { station: "skills", phrase: "proposed a lesson" },
  lessons_due: { station: "skills", phrase: "read the lessons due" },
  review_lesson: { station: "skills", phrase: "reviewed a lesson" },
  study: { station: "skills", phrase: "queued a study" },
  start_study: { station: "skills", phrase: "started a study" },
  plan_study: { station: "skills", phrase: "planned a study" },
  skip_study: { station: "skills", phrase: "skipped a study" },
  submit_findings: { station: "skills", phrase: "handed in its findings" },
  finish_study: { station: "skills", phrase: "finished a study" },
  goals_list: { station: "goals", phrase: "read the goals" },
  save_goal: { station: "goals", phrase: "saved a goal" },
  save_metric: { station: "goals", phrase: "saved a metric" },
  record_metric: { station: "goals", phrase: "recorded a measurement" },
  google_ads_report: { station: "connection:Google Ads", phrase: "read the Google Ads account" },
  ads_create_campaign: { station: "connection:Google Ads", phrase: "created a campaign in Google Ads" },
  ads_change: { station: "connection:Google Ads", phrase: "changed the Google Ads account" },
  ads_set_budget: { station: "connection:Google Ads", phrase: "set a campaign budget in Google Ads" },
  ads_query: { station: "connection:Google Ads", phrase: "read the Google Ads account" },
  ads_find_location: { station: "connection:Google Ads", phrase: "looked up places in Google Ads" },
};

function sortFileStep(tool: string, step: ActivityStep): Sorted {
  const fromSummary = tool === "Read" ? /^Reading (.+)$/.exec(step.summary ?? "")?.[1] : undefined;
  const path = step.file || (fromSummary && fromSummary !== "a file" ? fromSummary : "");
  const label = path ? fileLabel(path) : "";
  const isMemory = label.split("/").pop() === MEMORY_FILE;
  return { station: isMemory ? "memory" : "files", label, phrase: `${FILE_TOOLS[tool]} ${label || "a file"}` };
}

function sortBuiltin(tool: string, step: ActivityStep): Sorted {
  if (FILE_TOOLS[tool]) return sortFileStep(tool, step);
  if (SEARCH_TOOLS.has(tool)) return { station: "files", phrase: "searched its files" };
  if (tool === "WebSearch") return { station: "web", phrase: "searched the web" };
  if (tool === "WebFetch") {
    const host = hostLabel(/^Opening (\S+?)(?:\/|$)/.exec(step.summary ?? "")?.[1] ?? "");
    return { station: "web", label: host, phrase: host ? `opened ${host}` : "opened a web page" };
  }
  if (tool === "Skill") return { station: "skills", phrase: "loaded a playbook" };
  if (tool === "ToolSearch") return { station: "tools", phrase: "looked up tools" };
  if (tool === "TodoWrite") return { station: "tools", phrase: "updated its plan" };
  if (tool === "Bash") return { station: "tools", phrase: "ran a shell command" };
  return { station: "tools", phrase: `used ${plainToolName(tool) || "a tool"}` };
}

function sortTethrTool(name: string, step: ActivityStep): Sorted {
  const known = TETHR_TOOLS[name];
  // A tethr tool that counts as its own connector (the Google Ads tools): the caller names it.
  const connector = step.connector && !["Tethr tools", "tethr"].includes(step.connector) ? cleanLabel(step.connector) : "";
  if (connector && !known) return { station: `connection:${connector}`, phrase: `used ${connector}: ${plainToolName(name)}` };
  if (!known) return { station: "tools", phrase: `used ${plainToolName(name) || "a tool"}` };
  const saved = step.file ? fileLabel(step.file) : "";
  return saved ? { ...known, label: saved, phrase: `${known.phrase}: ${saved}` } : known;
}

function sortStep(tool: string, step: ActivityStep): Sorted {
  const mcp = parseMcp(tool);
  if (!mcp) return sortBuiltin(tool, step);
  if (mcp.server === "tethr") return sortTethrTool(mcp.name, step);
  const connector = cleanLabel(step.connector ?? "") || connectorFromName(mcp);
  return { station: `connection:${connector}`, phrase: `used ${connector}: ${plainToolName(tool)}` };
}

/** Where a step that was stopped would have gone, as a name: its connector, else its tool. */
function stoppedAt(sorted: Sorted, tool: string): string {
  const connection = sorted.station.startsWith("connection:") ? sorted.station.slice("connection:".length) : "";
  return connection || plainToolName(tool) || "a tool";
}

/** Sort one tool step into its station, with a label and a verb phrase. Names only. */
export function classifyStep(step: ActivityStep): ClassifiedStep {
  const tool = cleanLabel(step.tool ?? "");
  if (!tool) return { station: "tools", label: "a tool", phrase: "used a tool" };
  const sorted = sortStep(tool, step);
  // The approval gate refused the call, or made a card for it.
  if (step.status === "blocked") {
    const at = stoppedAt(sorted, tool);
    return { station: "approvals", label: at, phrase: `was stopped at the approval gate: ${at}` };
  }
  return { station: sorted.station, label: cleanLabel(sorted.label || plainToolName(tool)), phrase: cleanLabel(sorted.phrase) };
}

/** A station's display name: a base station's own, or the connection's label. */
export function stationLabel(station: ActivityStation): string {
  if (station.startsWith("connection:")) return station.slice("connection:".length);
  return STATION_LABELS[station as ActivityStationName] ?? "Tools";
}

// ---- the activity payload (GET /tethr/:companyId/activity) ---------------------------

/** neutral: it happened. working: something started. waiting: a person is asked. bad: held or failed. ok: done. */
export type ActivityTone = "neutral" | "working" | "waiting" | "bad" | "ok";
export type AgentActivityState = "working" | "waiting" | "held" | "idle";

export const ACTIVITY_KINDS = [
  "turn.started",
  "turn.ended",
  "step",
  "change",
  "card.made",
  "card.decided",
  "question.asked",
  "question.answered",
  "checklist.made",
  "checklist.done",
  "report",
  "hold",
  "joined",
  "study.started",
  "study.ended",
] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

/** The map's centre. */
export const TETHR_NODE = "tethr";
export const personNodeId = (id: string) => `person:${id}`;
export const agentNodeId = (tag: string) => `agent:${tag}`;
export const connectionNodeId = (label: string) => `connection:${label}`;
/** A step's station as a node id: a connection keeps its own, a base station is "station:<name>". */
export const stationNodeId = (station: ActivityStation) => (station.startsWith("connection:") ? station : `station:${station}`);

export interface ActivityEvent {
  id: string;
  at: string;
  kind: ActivityKind;
  /** Node ids: "tethr", "person:<id>", "agent:<tag>", "connection:<Label>", "station:<name>". */
  from: string;
  to: string;
  tone: ActivityTone;
  /** One plain sentence, names only. */
  text: string;
  /** The turn or card in a chat it is about, and that chat. */
  runId?: string;
  threadId?: string;
  /** For an approval card: the card itself (it opens on Needs you). */
  cardId?: string;
}

export interface ActivityContext {
  tokens: number;
  /** Past this the chat starts a fresh session. */
  limit: number;
  /** 0 to 1. */
  fill: number;
}

export interface ActivityPerson {
  id: string;
  name: string;
  initials: string;
  title: string;
  /** How many approvals, questions and checklists wait on them. */
  waiting: number;
}

export interface ActivityTethr {
  /** A turn is running in the main chat. */
  running: boolean;
  since: string | null;
  context: ActivityContext | null;
  /** The model and effort the main chat last ran on, where that is recorded. */
  runsOn: { model: string | null; effort: string | null } | null;
}

export type ActivityWaitsOn = { kind: "person"; id: string } | { kind: "connection"; label: string };

export interface ActivityAgent {
  tag: string;
  name: string;
  title: string;
  icon: string | null;
  leadTag: string | null;
  paused: boolean;
  /** The learner: it studies in sealed rooms. */
  learner: boolean;
  state: AgentActivityState;
  /** Since when it has been in this state (working, waiting or held). */
  since: string | null;
  waitsOn: ActivityWaitsOn | null;
  /** Why it is held, in a few words. */
  why: string | null;
  /** When it runs, in short words: "Mondays 9:00 am". Null: it works when asked. */
  schedule: string | null;
  nextRunAt: string | null;
  openTasks: number;
  /** The person it answers to. */
  ownerId: string | null;
  lastReportAt: string | null;
  threadId: string;
}

export interface ActivityConnection {
  label: string;
  /** The agent that runs it, by tag. */
  owner: string | null;
  approvedMonthly: number | null;
  /** What the account plans to spend this month, where tethr can read it. */
  planned: number | null;
  /** What tethr committed through it this month, where it can't read the account. */
  spent: number | null;
  currency: string;
}

export interface ActivityNodes {
  people: ActivityPerson[];
  tethr: ActivityTethr;
  agents: ActivityAgent[];
  connections: ActivityConnection[];
}

export interface TeamActivity {
  now: string;
  nodes: ActivityNodes;
  /** Newest first. */
  events: ActivityEvent[];
  /** One chat's own figures, when the request named a thread (the chat map). */
  thread?: { id: string; context: ActivityContext | null; runsOn: ActivityTethr["runsOn"] };
}
