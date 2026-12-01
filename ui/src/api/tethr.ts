import type { QueryClient } from "@tanstack/react-query";
import type { TethrEffort, TethrJobChoice, TethrLimitKind, TethrModelChoice, TethrModelJob, TethrRunMeta, TethrRunTokens } from "@paperclipai/shared";
import { api } from "./client";

// Tethr add-on API surface. Self-contained (types + calls + query keys) so
// the core api/ modules stay untouched.

export interface TethrDivision {
  id: string;
  key: string;
  name: string;
  description: string | null;
  status: "active" | "shell";
  headAgentId: string | null;
  icon: string | null;
  sortOrder: number;
}

export interface TethrRoutingEntry {
  when: string[];
  to: string;
  description?: string;
}

export interface TethrProfile {
  id: string;
  agentId: string;
  divisionId: string | null;
  tag: string;
  codename: string;
  mission: string | null;
  approvalGate: string;
  autoApprove: boolean;
  overseerRole: "tech" | "exec" | "growth";
  heartbeatCron: string | null;
  heartbeatNote: string | null;
  portPriority: number | null;
  routingTable: TethrRoutingEntry[];
  standingRules: string[];
}

export type TethrOverseerRole = "tech" | "exec" | "growth";
export interface TethrOverseerPerson {
  name: string;
  slackId: string;
}
export type TethrOverseerRoster = Record<TethrOverseerRole, TethrOverseerPerson>;

export interface TethrSubagentSummary {
  id: string;
  key: string;
  tag: string;
  name: string;
  job: string;
  sensitivity: string;
  lastRunAt: string | null;
}

export interface TethrSubagent extends TethrSubagentSummary {
  routeWhen: string[];
  notHere: Array<{ phrase: string; to: string }>;
  reads: string[];
  steps: string[];
  output: string | null;
  guardrails: string[];
  doneWhen: string | null;
  escalation: string | null;
  status: string;
  /** The resolved toolset ("skills") this subagent can actually use at run time. */
  effectiveTools?: Array<{ name: string; description: string }>;
}

export interface TethrOverviewAgent {
  agent: {
    id: string;
    name: string;
    title: string | null;
    icon: string | null;
    status: string;
    reportsTo: string | null;
    budgetMonthlyCents: number;
    spentMonthlyCents: number;
    pauseReason: string | null;
  };
  profile: TethrProfile;
  pendingApprovals: number;
  lastRunAt: string | null;
  subagents: TethrSubagentSummary[];
}

export interface TethrOverview {
  divisions: TethrDivision[];
  agents: TethrOverviewAgent[];
}

export interface TethrRouteHop {
  layer: "helm" | "agent" | "subagent" | "tool";
  actorTag: string;
  decision: string;
  reason: string;
  at: string;
  // Phase 18 chat turns: raw tool name, call id, outcome, and file path (relative to 00 Tethr).
  tool?: string;
  toolUseId?: string;
  status?: "running" | "ok" | "failed" | "blocked";
  file?: string;
}

export interface TethrRouteResult {
  routeRunId: string;
  threadId: string;
  status: string;
  hops: TethrRouteHop[];
  resultText: string;
  outputs: Array<{
    outputId: string;
    title: string;
    status: string;
    gated: boolean;
  }>;
  usage: { inputTokens: number; outputTokens: number };
  llmProvider: string;
  durationMs: number;
}

export interface TethrRouteRun {
  id: string;
  requestText: string;
  invocationSource: string;
  /** "chat-system" marks a turn Tethr started (e.g. after an approval). */
  sourceKey?: string | null;
  threadId: string | null;
  /** Who ran it (phase 23: a team agent's turns and reports carry its id). */
  agentId?: string | null;
  status: string;
  hops: TethrRouteHop[];
  resultText: string | null;
  error: string | null;
  llmProvider: string | null;
  durationMs: number | null;
  /** Phase 29.1: what a chat turn ran on and used (null on older runs and ones that never ran). */
  runMeta?: TethrRunMeta | null;
  createdAt: string;
}

/** Phase 29.1: what a chat runs on. `pick` is its own setting (an agent's chat: the agent's);
 * `follows` is what it runs on without one. */
export interface TethrChatModelChoice {
  agentTag: string | null;
  pick: TethrChoicePick;
  choice: TethrModelChoice;
  follows: TethrModelChoice;
}

/** A model and effort someone set; null = that part follows the settings. */
export interface TethrChoicePick {
  model: string | null;
  effort: TethrEffort | null;
}

/** An agent's own model and effort, what it runs on now, and what it would follow without its own. */
export interface TethrAgentModelChoice {
  own: TethrChoicePick;
  now: TethrModelChoice;
  follows: TethrModelChoice;
}

export interface TethrCostTotals {
  turns: number;
  tokens: TethrRunTokens;
  /** Dollars at API rates, over the turns whose model has a known price. */
  apiUsd: number;
  /** Turns on a model tethr has no price for (not in apiUsd). */
  unpricedTurns: number;
}

export interface TethrCostBucket extends TethrCostTotals {
  key: string;
  label: string;
}

/** Phase 29.1: what the last days' turns would cost on an API key. */
export interface TethrUsageCost {
  days: number;
  since: string;
  total: TethrCostTotals;
  byAgent: TethrCostBucket[];
  byJob: TethrCostBucket[];
  byModel: TethrCostBucket[];
}

// ---- Phase 32: the brains tethr runs on (Claude logins and the company key) ----

/** A brain a kind of work can run on. */
export type TethrBrain = { kind: "login"; loginId: string } | { kind: "company_key" };

/** What Claude said about a login the last time it was checked. */
export interface TethrLoginStatus {
  checkedAt: string;
  signedIn: boolean;
  email: string | null;
  organization: string | null;
  plan: string | null;
  error: string | null;
}

export interface TethrUsageWindow {
  /** "Session", "Week", "Week (Opus)"… */
  label: string;
  usedPercent: number | null;
  resetsAt: string | null;
}

export interface TethrLimitHold {
  kind: TethrLimitKind;
  model: string | null;
  until: string;
}

export interface TethrLoginView {
  id: string;
  label: string;
  /** This Mac's own login. */
  mac: boolean;
  status: TethrLoginStatus | null;
  owner: { memberId: string; name: string } | null;
  mine: boolean;
  canManage: boolean;
  /** What runs on it, in words. */
  usedFor: string[];
  holds: TethrLimitHold[];
  /** `pending`: its limits are being read (it takes a few seconds); ask again shortly. */
  usage: { windows: TethrUsageWindow[] | null; error: string | null; readAt: string | null; pending?: boolean };
  /** The command that signs it in. */
  command: string;
  /** Phase 36, this computer's login only, for whoever may manage it: tethr's own Claude sign-in for it. */
  ownFolder?: TethrOwnFolderView | null;
}

/** Phase 36: how a server in `claude mcp list` answered. */
export type TethrConnectorState = "connected" | "needs_auth" | "failed" | "off";

export interface TethrConnectorReading {
  /** As the CLI names it ("claude.ai Gmail", "posthog"). */
  name: string;
  /** tethr's connection label ("Gmail"). */
  label: string;
  state: TethrConnectorState;
  /** A claude.ai connector (it comes with the sign-in's organization). */
  claudeAi: boolean;
}

export interface TethrConnectorsReading {
  readAt: string;
  /** Null when it couldn't be read (`error` says why). */
  servers: TethrConnectorReading[] | null;
  error: string | null;
}

/** Phase 36: tethr's own Claude folder for this computer's login, apart from the person's own Claude Code. */
export interface TethrOwnFolderView {
  made: boolean;
  /** This computer's login runs in it. */
  on: boolean;
  since: string | null;
  /** tethr's own folder's sign-in, as last checked. */
  status: TethrLoginStatus | null;
  /** The computer's own Claude Code sign-in, as last checked. */
  computerStatus: TethrLoginStatus | null;
  /** The command that signs tethr's folder in (null until it is made). */
  command: string | null;
  note: string;
  connectors: { own: TethrConnectorsReading | null; computer: TethrConnectorsReading | null; pending: boolean };
}

/** A kind of company work and the brain it runs on. */
export type TethrCompanyJob = Exclude<TethrModelJob, "chat">;

export interface TethrRunsOnRow {
  job: TethrCompanyJob;
  label: string;
  brain: TethrBrain;
  brainLabel: string;
  /** Agents that stay on a login though this kind of work runs on the company key, and why. */
  staying: Array<{ tag: string; why: string }>;
}

export interface TethrKeyUsage {
  set: boolean;
  spentUsd: number;
  limitUsd: number;
  resetsAt: string;
  forChats: boolean;
  personCapUsd: number;
  mineUsd: number;
}

/** Accounts and usage: a member sees their own login and the key's totals; an admin everything. */
export interface TethrUsageView {
  logins: TethrLoginView[];
  key: TethrKeyUsage;
  onLimit: "ask" | "switch";
  runsOn: TethrRunsOnRow[] | null;
  brains: Array<{ brain: TethrBrain; label: string }> | null;
  byJob: TethrCostBucket[] | null;
  allOut: { until: string } | null;
  admin: boolean;
}

export interface TethrBrainSettingsPatch {
  onLimit?: "ask" | "switch";
  keyForChats?: boolean;
  keyMonthlyLimitUsd?: number;
  personMonthlyCapUsd?: number;
  /** null puts a kind of work back on this Mac's login. */
  runsOn?: Partial<Record<TethrCompanyJob, TethrBrain | null>>;
}

export interface TethrRouteRunDetail extends TethrRouteRun {
  outputs: Array<{
    id: string;
    title: string;
    status: string;
    sensitivity: string;
    kind: string;
  }>;
}

/** Phase 31: whether the person looking may act on a card, and who it waits on when they may not. */
export interface TethrDecide {
  can: boolean;
  waitingOn: string | null;
}

/** An output as the chat renders it (the full row: body + meta included). */
export interface TethrChatOutput {
  id: string;
  title: string;
  status: string;
  sensitivity: string;
  kind: string;
  body: string;
  meta: Record<string, unknown>;
  createdAt: string;
  decide?: TethrDecide;
}

/** One message exchange in a chat: the request, how it routed, and what came back. */
export interface TethrChatRun extends TethrRouteRun {
  outputs: TethrChatOutput[];
  /** Files attached to this message (phase 19.1). */
  attachments?: TethrChatAttachment[];
  /** An idea card's idea (phase 21): for the Useful / Not now buttons. */
  idea?: { id: string; status: TethrIdeaStatus; source: string } | null;
  /** Phase 26.3: an Inbox card's item. */
  inbox?: TethrInboxItem | null;
  /** Phase 26.4: Jev's "needs you now / can wait" on an agent's report card. */
  urgency?: { id: string; pick: string; mode: string; outcome: string; correctedTo: string | null; options: string[] } | null;
  /** Phase 26.5: a lesson card's lesson. */
  lesson?: TethrLesson | null;
  /** The learner's study card (in its chat, and "Sage learned" in the main chat). */
  study?: TethrStudy | null;
  /** A card a person dismissed from the chat (left out of it; what it asked still waits in Needs you). */
  dismissed?: boolean;
  /** Phase 34: a restart cut this message off while tethr worked on it; it can be sent again. */
  cutOff?: boolean;
  /** Phase 27: questions this turn asked as cards with buttons. */
  questions?: TethrQuestion[];
  /** Phase 27: on an agent's newest report card, what it (and its sub-team) waits on a person for. */
  needsYou?: { approvals: TethrChatOutput[]; questions: TethrQuestion[]; checklists?: TethrChecklist[] } | null;
  /** Step-by-step jobs this turn handed the person, ticked off on the card. */
  checklists?: TethrChecklist[];
}

/** A step-by-step job only a person can do outside tethr (set up a campaign, connect a tool). */
export interface TethrChecklist {
  id: string;
  threadId: string;
  runId: string | null;
  /** The agent that made it, or null for tethr. */
  agentTag: string | null;
  title: string;
  why: string | null;
  /** `url`: the page the step happens on (https), opened with the card's Open button. */
  steps: Array<{ id: string; do: string; detail: string | null; copy: string | null; url?: string; done: boolean; doneAt: string | null }>;
  /** dismissed = put away unfinished. */
  status: "open" | "done" | "dismissed";
  createdAt: string;
  doneAt: string | null;
  /** Put away because the person asked its chat about it (the card's Ask). */
  askedAt?: string | null;
  decide?: TethrDecide;
}

/** Phase 27: everything that waits on a person, as one list. */
export interface TethrNeedsYou {
  approvals: Array<TethrChatOutput & { from: string | null; threadId: string | null }>;
  questions: Array<TethrQuestion & { from: string }>;
  connections: Array<TethrQuestion & { from: string }>;
  checklists: Array<TethrChecklist & { from: string }>;
  /** What waits on the person looking (phase 31); `total` is everything that waits on anyone. */
  count: number;
  total?: number;
  /** Phase 33: the caller's own list, or everyone's (an admin asked for it). */
  scope?: "mine" | "everyone";
}

/** Phase 27: a question tethr or an agent put to a person as a card. */
export interface TethrQuestion {
  id: string;
  threadId: string;
  runId: string | null;
  /** The agent that asked, or null for tethr. */
  agentTag: string | null;
  question: string;
  detail: string | null;
  /** null = Approve / Reject. */
  options: Array<{ label: string; description: string | null }> | null;
  /**
   * A connection card: what's missing. Its answers are "connected" and "without". Phase 36: `login`
   * when it didn't load on a Claude login (one card for every agent waiting on it, in `waiting`),
   * `blocked` when it loaded but this agent may not use it there (not lent to it, and the like).
   */
  connection?: {
    key: string;
    login?: { id: string; state: "missing" | "needs_auth" | "failed" };
    waiting?: string[];
    blocked?: "not_lent" | "lent_for_other" | "asked_by_other" | "not_theirs" | "on_key" | "company_work";
  };
  /** A connection card whose connection works, but the agent isn't given it: what it needs is access. */
  access?: boolean;
  status: "open" | "answered";
  answer: { choice: string | null; comment: string | null; by: string; byMemberId?: string | null; byName?: string | null; at: string; via: "card" | "chat" } | null;
  askedAt: string;
  decide?: TethrDecide;
}

/** Phase 26.2: one kind of Jev decision, with its record. */
export interface TethrDecisionKind {
  key: string;
  label: string;
  about: string;
  mode: "off" | "suggest" | "auto";
  neverAuto: boolean;
  sendsConversation: boolean;
  answered: number;
  right: number;
  bar: number | null;
  backtest: string;
  autoBlocked: string | null;
  pending: number;
}

export interface TethrDecisions {
  kinds: TethrDecisionKind[];
  spentUsd: number;
  capUsd: number;
  jev: string;
}

/** Phase 26.3: a file in tethr's Inbox. */
export interface TethrInboxItem {
  id: string;
  source: "drive" | "chat" | "slack";
  name: string;
  relPath: string;
  size: number;
  status: "new" | "needs_person" | "suggested" | "filed" | "left" | "failed";
  suggestion: {
    type: string;
    destination: string;
    alternatives: string[];
    notify: string;
    urgency: string;
    confidence: number;
    decisions: Record<string, string>;
  } | null;
  note: string | null;
  filedTo: string | null;
  filedBy: string | null;
  filedAt: string | null;
  cardRunId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TethrInbox {
  connected: boolean;
  folders: string[];
  open: TethrInboxItem[];
  filed: TethrInboxItem[];
  rules: Array<{ id: string; text: string; status: "proposed" | "active"; at: string }>;
}

/** Phase 26.5: something tethr learned. */
export interface TethrLesson {
  id: string;
  area: string;
  areaName?: string;
  lesson: string;
  why: string;
  howToApply: string;
  applyAs: "principle" | "procedure" | "rule" | "experiment";
  sources: Array<{ url: string; title: string }>;
  evidence: string;
  scores: { fit: number | null; evidence: number | null; usable: number | null; novel: number | null; composite: number | null } | null;
  status: "candidate" | "proposed" | "applied" | "kept" | "retired" | "rejected";
  applied: { as: string; ref: string; at: string } | null;
  reviewAt: string | null;
  outcome: string | null;
  verdict: "kept" | "retired" | null;
  proposedBy: string;
  composite: number | null;
  createdAt: string;
}

/** How often the learner watches and how much it studies on its own. */
export interface TethrLearningPace {
  preset: "light" | "steady" | "aggressive" | "custom";
  everyHours?: number;
  days?: "weekdays" | "every";
  cap?: number;
  depth?: "quick" | "deep";
  eager?: boolean;
}
export interface TethrPaceSchedule {
  cron: string;
  cap: number;
  deep: "never" | "weekly" | "big_gap" | "always";
  eager: boolean;
  words: string;
}

/** One of the learner's studies: its plan, findings, verdicts and the skills it saved. */
export interface TethrStudy {
  id: string;
  /** review: checking tethr's skills hold as the company grows; tidy: merging and refreshing memory notes (no research). */
  kind?: "learn" | "review" | "tidy" | "fit";
  /** A fit (phase 28): the skills Sage chose for each agent. */
  fitted?: Array<{ tag: string; skills: string[]; why: string }>;
  /** The agent the study was for (its skills are given to it). */
  forAgent?: string | null;
  tidied?: Array<{ action: "merge" | "rewrite" | "retire"; ids: string[]; before: string[]; text: string | null; why: string; status: "applied" | "pending" | "refused" }>;
  trigger: "observed" | "asked";
  by: string;
  asked: string | null;
  status: "queued" | "planning" | "researching" | "applying" | "done" | "nothing" | "failed" | "stopped";
  depth: "quick" | "deep";
  topic: string | null;
  why: string | null;
  area: string | null;
  questions: string[];
  baseline: string | null;
  findings: Array<{
    claim: string;
    detail: string;
    evidence: string;
    strength: "strong" | "moderate" | "weak";
    sources: Array<{ url: string; title: string }>;
    appliesWhen: string | null;
    counterpoint: string | null;
  }>;
  researchSummary: string | null;
  verdicts: Array<{ finding: number; verdict: "new" | "confirms" | "contradicts" | "not_for_us"; note: string }>;
  summary: string | null;
  skills: Array<{
    name: string;
    description: string;
    area: string;
    change: "new" | "updated";
    whatChanged: string;
    body: string;
    status: "applied" | "pending" | "refused" | "undone";
    outputId?: string;
    at: string;
  }>;
  reason: string | null;
  cardRunId: string | null;
  mainCardRunId: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface TethrLearning {
  lessons: TethrLesson[];
  learner: {
    enabled: boolean;
    agent: { tag: string; name: string; paused: boolean; threadId: string; maxRunsPerDay: number; budgetMonthlyCents: number; spentMonthlyCents: number } | null;
    pace: TethrLearningPace;
    schedule: TethrPaceSchedule;
    applyMode: "auto" | "ask";
  };
  studies: TethrStudy[];
  sources: Array<{ domain: string; approved: number; rejected: number; kept: number; retired: number }>;
  decisions: TethrDecisionKind[];
  filingRules: string[];
}

export type TethrIdeaStatus = "new" | "useful" | "not_now" | "answered" | "ignored";
export interface TethrIdea {
  id: string;
  source: "slack" | "goals" | "quiet";
  origin: string;
  title: string;
  body: string;
  status: TethrIdeaStatus;
  createdAt: string;
  resolvedAt: string | null;
}

export interface TethrMetricPoint {
  at: string;
  value: number;
  note?: string;
}

export interface TethrMetric {
  id: string;
  goalId: string;
  name: string;
  unit: "count" | "usd" | "percent" | "number";
  direction: "up" | "down";
  source: string;
  method: string;
  baseline: number | null;
  baselineAt: string | null;
  target: number | null;
  targetDate: string | null;
  current: number | null;
  currentAt: string | null;
  history: TethrMetricPoint[];
  /** Targets tethr moved on its own to keep the goal realistic (phase 21). */
  adjustments?: Array<{ at: string; from: number; to: number; why: string }>;
}

export interface TethrGoal {
  id: string;
  title: string;
  description: string | null;
  level: string;
  status: string;
  parentId: string | null;
  metrics: TethrMetric[];
}

export interface TethrGoalsView {
  company: Omit<TethrGoal, "metrics"> | null;
  goals: TethrGoal[];
}

export type TethrRhythmKey = "plan" | "scorecard" | "brief";
export interface TethrRhythmChoice {
  enabled: boolean;
  cron: string;
  slack: boolean;
  routineId?: string;
}

export type TethrSetupStepKey = "company" | "focus" | "connect" | "rhythm" | "autonomy" | "interview";
export type TethrGrowthPace = "steady" | "balanced" | "ambitious";
export type TethrIdeasLevel = "light" | "normal" | "busy";

export interface TethrSetupState {
  steps: Partial<Record<TethrSetupStepKey, string>>;
  completedAt: string | null;
  areas: string[];
  timezone: string;
  rhythm: Record<TethrRhythmKey, TethrRhythmChoice>;
  interviewThreadId: string | null;
  growthPace: TethrGrowthPace;
  autoAdjust: boolean;
  ideas: { level: TethrIdeasLevel; adaptive: boolean; slackListen: boolean };
  /** Someone tethr doesn't know wrote to it in Slack; offered as "That's me". */
  slackClaim: { slackUserId: string; name: string | null; at: string } | null;
}

/** Setup's "On its own" step: how much tethr does without being asked. */
export interface TethrSetupAutonomy {
  newAgents: "ask" | "auto";
  actOnReports: boolean;
  dailyReview: { enabled: boolean; time: string; weekdaysOnly: boolean };
  learner: boolean;
  defaultMode: TethrConnectorMode;
}

export interface TethrSetupCheck {
  key: string;
  label: string;
  ok: boolean;
  detail: string;
  href: string;
  optional?: boolean;
}

export interface TethrMember {
  id: string;
  name: string;
  email: string | null;
  position: string;
  title: string;
  role: "admin" | "member";
  status: "active" | "invited";
  /** Their email and Slack ID come only to an admin; anyone else gets null and `slackLinked`. */
  slackUserId: string | null;
  slackLinked?: boolean;
  /** Phase 31: a sign-in is tied to this person (the sign-in's own id stays on the server). */
  signInLinked?: boolean;
}

/** A right from the server's map (server/src/tethr/rights.ts). */
export type TethrRight = "people" | "slackLink" | "integrations" | "setup" | "pause" | "memory" | "learning" | "team" | "work";

/** Phase 31: who the app is talking to, their role and what they may do. */
export interface TethrMe {
  member: { id: string; name: string; title: string; position: string; role: "admin" | "member"; email: string | null; slackLinked: boolean } | null;
  role: "admin" | "member" | "viewer";
  onTeam: boolean;
  /** The single user of a local install (nobody signs in). */
  local: boolean;
  instanceAdmin: boolean;
  name: string | null;
  rights: Record<TethrRight, boolean>;
}

/** Someone who can sign in to the company and isn't tied to anyone on the team yet. */
export interface TethrUnplacedUser {
  userId: string;
  name: string;
  email: string;
  viewer: boolean;
}

export interface TethrCompanyProfile {
  id: string;
  name: string;
  sells: string;
  prefix: string;
  mission: string;
  admin: TethrMember | null;
  members: TethrMember[];
}

export interface TethrSetup {
  state: TethrSetupState;
  checks: TethrSetupCheck[];
  goals: TethrGoalsView;
  rhythms: Record<TethrRhythmKey, { title: string; label: string; playbook: string }>;
  profile: TethrCompanyProfile | null;
  mission: string;
  positions: Array<{ key: string; title: string; focus: string }>;
  growthPaces: Array<{ key: TethrGrowthPace; label: string; uplift: number }>;
  ideasLevels: Array<{ key: TethrIdeasLevel; label: string; blurb: string }>;
  ideasPace: { allowance: number; now: string; recent: Array<{ at: string; outcome: string }> };
  autonomy: TethrSetupAutonomy;
}

export interface TethrEnvEntry {
  key: string;
  set: boolean;
  length: number;
  secret: boolean;
  /** The server itself depends on it (database, login, ports). */
  core: boolean;
  /** Spans several lines in the file: edit it there. */
  multiline: boolean;
  /** The running server uses the file's value. */
  active: boolean;
}

export interface TethrEnv {
  path: string;
  exists: boolean;
  entries: TethrEnvEntry[];
  /** Settings tethr knows about that aren't in the file yet. */
  suggestions: Array<{ key: string; description: string }>;
}

export interface TethrChatAttachment {
  /** Workspace-relative path ("files/uploads/2026-11-07/report.pdf"). */
  path: string;
  name: string;
  kind: "image" | "pdf" | "office" | "text";
  /** Where the side panel opens it (relative to 00 Tethr), or null. */
  panelPath: string | null;
  size?: number;
}

export interface TethrSideChat {
  threadId: string;
  title: string;
  createdAt: string;
  runCount: number;
  lastAt: string;
  /** Phase 33: opened by the person looking (only they can share, start over or remove it). */
  mine?: boolean;
  /** Its owner opened it to the whole team. */
  shared?: boolean;
  /** One of tethr's own chats (Operations, Ideas), shown to admins. */
  system?: boolean;
  owner?: { memberId: string; name: string } | null;
}

export interface TethrChats {
  /** The caller's own ongoing chat with tethr. Null for a sign-in with no place on the team. */
  mainThreadId: string | null;
  main: { runCount: number; lastAt: string | null };
  sideChats: TethrSideChat[];
  /** Phase 35: where the chat's files/ folder shows in the side panel ("tethr/files"); null when there's no panel for it. */
  filesPanelRoot?: string | null;
}

export type TethrConnectorMode = "off" | "read" | "ask" | "auto";

export interface TethrIntegrationConnector {
  label: string;
  mode: TethrConnectorMode;
  /** false when the connector just follows the default mode. */
  explicit: boolean;
  scope: string;
  blurb: string;
  scopeHint: string | null;
  toolsKnown: number;
  toolsSeen: number;
  /** Under Automatic: which sensitive kinds run on their own. */
  autonomy: TethrConnectorAutonomy;
  /** The sensitive kinds this connector can do at all (only these are shown). */
  kinds: Array<"spend" | "outside" | "deletes">;
  /** tethr reads this account's planned spend, so the cap is checked against the account itself. */
  readsAccount: boolean;
  /** The agent that owns this connection: named, or the only one that can change it. */
  owner: { tag: string; name: string; explicit: boolean } | null;
  /** Agents that could be named its owner. */
  couldOwn: string[];
  /** Phase 33: the company's connection, or one that comes from a person's Claude login. */
  provider?: "company" | "personal" | null;
  /** The company reaches it with its own key. */
  viaCompanyKey?: boolean;
  /** For a personal connection: each login that has it, whose it is, and the agents it is lent to. */
  logins?: TethrConnectionLogin[];
  /** The agents that have it as a tool. */
  usedBy?: string[];
}

export interface TethrConnectionLogin {
  loginId: string;
  login: string;
  owner: { memberId: string; name: string } | null;
  /** It is the caller's own: they may lend it. */
  mine: boolean;
  /** A turn on that login has used it. */
  seen: boolean;
  lentTo: string[];
}

export type TethrKindMode = "ask" | "auto";
export interface TethrConnectorAutonomy {
  spend: { mode: TethrKindMode; monthlyCapUsd: number | null };
  outside: TethrKindMode;
  deletes: TethrKindMode;
}

/** One thing tethr did in a connector, on its own or with an approval. */
export interface TethrConnectorChange {
  id: string;
  at: string;
  connector: string;
  tool: string;
  summary: string;
  cls: string;
  how: "auto" | "approved";
  by: string;
  amount: number | null;
  ok: boolean | null;
}

export interface TethrConnectorActivity {
  label: string;
  /** The approved monthly budget: one per connection, for tethr and every agent that uses it. */
  cap: number | null;
  /** Who set it and when, from the change feed. */
  capSetBy?: { by: string; at: string } | null;
  planned: { amount: number; currency: string } | null;
  plannedError: string | null;
  spentThisMonth: number;
  recent: TethrConnectorChange[];
}

/** Phase 23: how tethr may grow its team. */
export interface TethrTeamSettings {
  newAgents: "ask" | "auto";
  maxAgents: number;
  monthlyBudgetUsd: number;
  /** Phase 24: what tethr does on its own (all off by default). */
  autonomy: TethrTeamAutonomy;
}

export interface TethrTeamAutonomy {
  actOnReports: boolean;
  dailyReview: { enabled: boolean; time: string; weekdaysOnly: boolean };
  maxSelfTurnsPerDay: number;
}

export interface TethrIntegrations {
  defaultMode: TethrConnectorMode;
  internalAddresses: string[];
  shell: "off" | "ask";
  /** Health alerts also post in tethr's Slack channel (an admin's switch on the Health card; off by default). */
  alertsToSlack: boolean;
  assistant: { engine: "session" | "routing"; model: string; effort: TethrEffort; jobs: Partial<Record<TethrModelJob, TethrJobChoice>> };
  team: TethrTeamSettings;
  workspace: { dir: string; inDrive: boolean };
  connectors: TethrIntegrationConnector[];
  /** Phase 33, for admins: what each person has connected, by name only. */
  people?: Array<{ memberId: string; name: string | null; login: string; connections: string[] }>;
  discoveredAt: string | null;
}

export interface TethrIntegrationsPatch {
  defaultMode?: TethrConnectorMode;
  connectors?: Record<string, { mode?: TethrConnectorMode; scope?: string; autonomy?: TethrConnectorAutonomy }>;
  internalAddresses?: string[];
  shell?: "off" | "ask";
  alertsToSlack?: boolean;
  /** `jobs`: one row per kind of work named; null puts a row back on "same as chat". */
  assistant?: { engine?: "session" | "routing"; model?: string; effort?: TethrEffort; jobs?: Partial<Record<TethrModelJob, TethrJobChoice | null>> };
  team?: Partial<Omit<TethrTeamSettings, "autonomy">> & {
    autonomy?: Partial<Omit<TethrTeamAutonomy, "dailyReview">> & { dailyReview?: Partial<TethrTeamAutonomy["dailyReview"]> };
  };
}

/** Phase 23: an agent on tethr's team, with what it's doing right now. */
export interface TethrTeamAgent {
  agentId: string;
  tag: string;
  name: string;
  title: string;
  mission: string;
  /** The icon that stands for its job. */
  icon: string | null;
  /** Phase 33: the person looking may open its chat (its person, or an admin). */
  chatOpen?: boolean;
  paused: boolean;
  /** Its own chat (open with ?chat=<threadId>). */
  threadId: string;
  /** Phase 24: runs a sub-team of its own. */
  lead: boolean;
  /** For a sub-agent: its lead. */
  leadTag: string | null;
  /** The learner (Sage): its chat holds study cards, its settings its pace. */
  sandbox?: boolean;
  /** A lead's sub-agents. */
  subTeam: string[];
  goal: { id: string; title: string | null } | null;
  connectors: string[];
  /** `short`: "Mondays 9:00 am". `nextRunAt`: when its schedule fires next (null while paused). */
  schedule: { cron: string; brief: string; words: string; short?: string; nextRunAt?: string | null } | null;
  ownerRole: "tech" | "exec" | "growth";
  ownerName: string | null;
  /** The person on the leadership it answers to: picked (chosen) or whoever fits its job; a sub-agent's is its lead's. */
  owner?: TethrAgentOwner | null;
  /** Phase 31: may the person looking change its settings or pause it (an admin, or its person)? */
  canChange?: boolean;
  maxRunsPerDay: number;
  runsToday: number;
  openTasks: number;
  running: boolean;
  waitingOnYou: number;
  /** Connections its job needs that are missing: while any is, it doesn't run. */
  waitingFor: string[];
  lastReportAt: string | null;
  budgetMonthlyCents: number;
  spentMonthlyCents: number;
  /** What runs on its own and what needs approval (a sub-agent: its lead's settings). */
  settingsSummary?: TethrSettingsSummary;
  /** Phase 28: the learned skills it's told to load. */
  skills?: string[];
  /** Its newest report (its card in tethr's chat): the start of the body, and when. */
  lastReport?: { runId: string; body: string; at: string } | null;
  /** Phase 29.1: what its turns think on, and which setting decides it. */
  modelChoice?: TethrAgentModelChoice;
}

export interface TethrSettingsSummary {
  onItsOwn: string[];
  needsApproval: string[];
  lookOnly: string[];
}

/** One tool on an agent: how far it goes on its own. */
export interface TethrAgentTool {
  connector: string;
  /** The company's mode for it (Off there is off for everyone). */
  company: TethrConnectorMode;
  /** Its own setting, or null while it follows tethr's. */
  own: { mode: "read" | "ask" | "auto"; autonomy: TethrConnectorAutonomy } | null;
  mode: TethrConnectorMode;
  autonomy: TethrConnectorAutonomy;
  kinds: Array<"spend" | "outside" | "deletes">;
  readsAccount: boolean;
}

/** An agent's own settings (its pane), or its lead's for a sub-agent. */
export interface TethrAgentOwner {
  memberId: string;
  name: string;
  title: string;
  chosen: boolean;
}

/** Someone on the leadership, as the people editor sends it. */
export interface TethrPersonInput {
  name?: string;
  email?: string | null;
  position?: string;
  positionTitle?: string;
  slackUserId?: string | null;
  role?: "admin" | "member";
  /** Adding someone who already signs in: the sign-in to tie to them. */
  userId?: string;
}

export interface TethrAgentSettings {
  tag: string;
  name: string;
  /** Its icon (a core agent icon name); a person can change it here. */
  icon: string | null;
  settingsFrom: string | null;
  /** Phase 31: may the person looking change it (an admin, or its person)? What only an admin may set. */
  canChange?: boolean;
  adminOnly?: string[];
  /** Every tool it has (tethr's own internal tools included). */
  connectors: string[];
  tools: TethrAgentTool[];
  canAdd: string[];
  summary: TethrSettingsSummary;
  limits: { budgetMonthlyUsd: number; maxRunsPerDay: number; spentMonthlyUsd: number };
  paused: boolean;
  /** Whom it answers to; ownerFrom = its lead's tag when it's a sub-agent's (set there). */
  owner?: TethrAgentOwner | null;
  ownerFrom?: string | null;
  /** Who could be picked. */
  people?: Array<{ id: string; name: string; title: string }>;
  /** Phase 29.1: its own model and effort (a sub-agent may have its own), and what it follows without. */
  modelChoice?: TethrAgentModelChoice;
  /** Phase 32: where its work runs, once agents' work was moved off this Mac's login (null until then). */
  runsOn?: { label: string; staysOn: string | null } | null;
  /** Phase 33: the personal connections lent to it, and whose each is. */
  loans?: Array<{ label: string; login: string | null; owner: string | null }>;
  subTeam: Array<{ tag: string; name: string; title: string; icon: string | null; paused: boolean; connectors: string[]; budgetMonthlyUsd: number; maxRunsPerDay: number }>;
}

export interface TethrAgentSettingsPatch {
  connectors?: string[];
  tools?: Record<string, { mode: "read" | "ask" | "auto"; autonomy?: TethrConnectorAutonomy }>;
  budgetMonthlyUsd?: number;
  maxRunsPerDay?: number;
  /** A new icon (a core agent icon name, not the robot). */
  icon?: string;
  /** The person it answers to; null = whoever fits its job. */
  ownerMemberId?: string | null;
  /** Its own model and effort; null = follow the team's setting. */
  model?: string | null;
  effort?: TethrEffort | null;
}

export interface TethrTeam {
  settings: TethrTeamSettings;
  agents: TethrTeamAgent[];
}

export interface TethrOutputListItem {
  id: string;
  agentId: string;
  subagentId: string | null;
  subagentTag: string | null;
  subagentName: string | null;
  kind: string;
  title: string;
  preview: string;
  sensitivity: string;
  status: string;
  approvalId: string | null;
  publishedAt: string | null;
  createdAt: string;
  meta: Record<string, unknown>;
  decide?: TethrDecide;
  /** Phase 33: it is the person looking's own to look after (not only something an admin may decide). */
  yours?: boolean;
}

export interface TethrOutputDetail {
  output: {
    id: string;
    agentId: string;
    kind: string;
    title: string;
    body: string;
    sensitivity: string;
    status: string;
    approvalId: string | null;
    driveNodeId: string | null;
    publishedAt: string | null;
    createdAt: string;
    meta: Record<string, unknown>;
    decide?: TethrDecide;
  };
  approval: {
    id: string;
    status: string;
    decisionNote: string | null;
    decidedByUserId: string | null;
    decidedAt: string | null;
    createdAt: string;
  } | null;
  subagent: TethrSubagent | null;
  revisions: Array<{
    id: string;
    title: string;
    status: string;
    revisionNumber: number;
    revisionOfId: string | null;
    createdAt: string;
  }>;
}

export interface TethrDriveNode {
  id: string;
  parentId: string | null;
  kind: "folder" | "file";
  name: string;
  path: string;
  contentType: string | null;
  currentVersionId: string | null;
  permissions: { owner: string; read: string[]; write: string[] };
  tags: string[];
  byteSize: number | null;
  createdByTag: string | null;
  updatedAt: string;
}

export interface TethrDriveVersion {
  id: string;
  versionNumber: number;
  byteSize: number;
  sha256: string | null;
  contentType: string | null;
  note: string | null;
  createdByTag: string | null;
  createdAt: string;
}

export interface TethrSchedule {
  routineId: string;
  title: string;
  description: string | null;
  status: string;
  agentId: string | null;
  agentTag: string | null;
  cron: string | null;
  timezone: string | null;
  enabled: boolean;
  nextRunAt: string | null;
}

export interface TethrRunRow {
  id: string;
  agentId: string;
  agentName: string;
  agentIcon: string | null;
  agentTag: string | null;
  status: string;
  invocationSource: string;
  triggerDetail: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  summary: string | null;
  stdoutExcerpt: string | null;
}

export interface TethrBudgets {
  agents: Array<{
    agentId: string;
    name: string;
    tag: string;
    icon: string | null;
    budgetMonthlyCents: number;
    spentMonthlyCents: number;
    approvalGate: string;
    policy: {
      id: string;
      amount: number;
      warnPercent: number;
      hardStopEnabled: boolean;
    } | null;
  }>;
  companyPolicy: { amount: number; warnPercent: number } | null;
  series: Array<{ agentId: string; day: string; costCents: number }>;
}

export interface TethrAuditEvent {
  id: string;
  actorType: string;
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  agentId: string | null;
  runId: string | null;
  details: Record<string, unknown> | null;
  createdAt: string;
}

export interface TethrNotification {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  href: string | null;
  agentTag: string | null;
  readAt: string | null;
  createdAt: string;
  /** For a Queue item: its status now (null when it's gone). */
  outputStatus?: string | null;
}

export interface TethrAgentDetail {
  agent: {
    id: string;
    name: string;
    title: string | null;
    icon: string | null;
    status: string;
    adapterType: string;
    budgetMonthlyCents: number;
    spentMonthlyCents: number;
    pauseReason: string | null;
    lastHeartbeatAt: string | null;
  };
  profile: TethrProfile;
  subagents: TethrSubagent[];
  outputs: Array<{
    id: string;
    kind: string;
    title: string;
    body: string;
    sensitivity: string;
    status: string;
    createdAt: string;
  }>;
  runs: Array<{
    id: string;
    status: string;
    invocationSource: string;
    triggerDetail: string | null;
    startedAt: string | null;
    finishedAt: string | null;
    error: string | null;
    summary: string | null;
  }>;
  budgetPolicies: Array<{
    id: string;
    amount: number;
    warnPercent: number;
    hardStopEnabled: boolean;
  }>;
}

export interface TethrStatus {
  llm: { provider: string; model: string; mode: "live" | "mock"; liveKeyPresent: boolean };
  storage: { provider: string; localDir: string | null };
  database: { external: boolean };
  bundle: { path: string | null };
  notifications: { channels: string[] };
  mirror: { enabled: boolean; dir: string | null };
  paperclipSha: string;
}

export interface TethrMirrorTreeNode {
  name: string;
  kind: "folder" | "file";
  size?: number;
  modifiedAt?: string;
  children?: TethrMirrorTreeNode[];
}

export interface TethrMirrorTree {
  enabled: boolean;
  dir?: string;
  tree?: TethrMirrorTreeNode[];
}

/** One entry in a filesystem-backed drive source (00 Tethr or an added folder). */
export interface TethrFsEntry {
  name: string;
  kind: "folder" | "file";
  path: string; // relative to the source root
  size?: number;
  modifiedAt?: string;
}

/** An extra Google Drive folder the user added to the file manager. */
export interface TethrDriveMount {
  id: string;
  label: string;
  path: string;
}

export interface TethrMemory {
  id: string;
  agentId: string | null;
  kind: string;
  content: string;
  source: string | null;
  createdAt: string;
}

export interface TethrOrgChange {
  id: string;
  outputId: string | null;
  op: string;
  targetAgentId: string | null;
  targetTag: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  summary: string;
  status: "applied" | "reverted";
  revertOfChangeId: string | null;
  revertedByChangeId: string | null;
  appliedBy: string;
  appliedAt: string;
}

// ---- Phase 25: memory --------------------------------------------------------
export type TethrMemoryTarget = "company" | "people";
export interface TethrMemoryOp {
  action: "add" | "patch" | "remove";
  content?: string;
  old_text?: string;
}
export interface TethrMemoryEntry {
  text: string;
  savedBy?: string;
  savedAt?: string;
  threadId?: string;
}
export interface TethrMemorySnapshot {
  backend: "hermes" | "builtin";
  stores: Record<TethrMemoryTarget, { entries: TethrMemoryEntry[]; used: number; limit: number }>;
  skills: Array<{ name: string; description: string }>;
}
export interface TethrMemoryState extends TethrMemorySnapshot {
  copyPath: string;
  inDrive: boolean;
  hermes: {
    installed: boolean;
    profile: string | null;
    on: boolean;
    ready: boolean;
    lockdownGaps: string[];
    indexed: number;
    lastImportAt: string | null;
    lastImportError: string | null;
    /** tethr may start Hermes's background service to save conversations. */
    wakeGateway: boolean;
  };
  /** Notes that couldn't be moved into the active store, with why. */
  notMoved: Array<{ target: TethrMemoryTarget; text: string; reason: string; at: string }>;
  /** Memory has no ceiling: notes in every turn, kept (searchable), retired. */
  noteCounts?: TethrNoteCounts;
  /** The notes in every turn, as rows (ids for pin, edit, remove). */
  coreNotes?: TethrMemoryNote[];
}

export interface TethrNoteCounts {
  core: number;
  kept: number;
  retired: number;
}

/** One note tethr keeps (server tethr_memory_notes). */
export interface TethrMemoryNote {
  id: string;
  target: TethrMemoryTarget;
  text: string;
  area: string | null;
  savedBy: string;
  threadId: string | null;
  pinned: boolean;
  inCore: boolean;
  status: "active" | "retired";
  recallCount: number;
  lastRecalledAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Phase 30: something newer says otherwise (since when, and why). */
  staleSince?: string | null;
  staleReason?: string | null;
  /** Phase 30: a retired note a newer one replaced (who, when, why, and what the newer one says). */
  replacedBy?: string | null;
  replacedAt?: string | null;
  replacedReason?: string | null;
  replacedWith?: string | null;
  /** Phase 33: the person this note is about (it is theirs: only they and admins see it), or null when it is shared. */
  about?: { memberId: string; name: string | null; you: boolean } | null;
}
/** Phase 26.9: the growth map (server growth-map/map.ts GrowthMapView). */
export type TethrAreaId =
  | "positioning"
  | "content"
  | "seo"
  | "geo"
  | "paid_ads"
  | "measurement"
  | "customer_voice"
  | "conversion"
  | "pricing"
  | "retention"
  | "email"
  | "partnerships";

export type TethrUnlockKey = "mapped" | "equipped" | "informed" | "aimed" | "staffed" | "proven";
export type TethrPlacedBy = "tethr" | "keywords";
export type TethrMapMetricState = "no_target" | "not_measured" | "target_hit" | "on_track" | "behind" | "in_progress";

export interface TethrAreaUnlock {
  key: TethrUnlockKey;
  label: string;
  earned: boolean;
  detail: string;
}

export interface TethrAreaAudit {
  score: number;
  summary: string;
  nextSteps: string[];
  file?: string;
  /** Where the write-up opens in the side panel (relative to 00 Tethr), when it's in Drive. */
  panelPath?: string | null;
  at: string;
  by: string;
}

export interface TethrGrowthArea {
  id: TethrAreaId;
  name: string;
  short: string;
  blurb: string;
  arm: 0 | 1;
  step: number;
  level: number;
  levelName: string;
  unlocks: TethrAreaUnlock[];
  next: TethrAreaUnlock | null;
  hidden: boolean;
  focus: boolean;
  active: boolean;
  knowledge: {
    notes: Array<{ text: string; savedBy?: string; savedAt?: string; placedBy: TethrPlacedBy }>;
    skills: Array<{ name: string; description: string; placedBy: TethrPlacedBy }>;
  };
  metrics: Array<{ id: string; name: string; goalTitle: string; unit: string; current: number | null; target: number | null; state: TethrMapMetricState; placedBy: TethrPlacedBy }>;
  agents: Array<{ tag: string; name: string; paused: boolean; running: boolean; placedBy: TethrPlacedBy }>;
  schedules: string[];
  playbooks: string[];
  data: Array<{ source: string; label: string; connected: boolean; detail: string }>;
  dataNote: string;
  blindSpots: string[];
  lastAudit: TethrAreaAudit | null;
  scoreChange: number | null;
  audits: Array<{ score: number; at: string }>;
}

/** Phase 28: who works with a skill and how often it was loaded this week. */
export interface TethrSkillUse {
  uses: number;
  by: string[];
  agents: string[];
}

/** Phase 28: what Sage, the learner, is doing. */
export interface TethrSageStatus {
  tag: string | null;
  on: boolean;
  watching: number;
  studying: boolean;
  lastSkill: { name: string; at: string; forAgent: string | null } | null;
}

export interface TethrGrowthMap {
  company: { name: string; level: number; max: number };
  focus: { area: TethrAreaId; name: string; at: string; why?: string } | null;
  areas: TethrGrowthArea[];
  links: Array<{ from: TethrAreaId; to: TethrAreaId; lit: boolean }>;
  /** Keyed `learned:<name>` / `playbook:<name>`. */
  skillUse?: Record<string, TethrSkillUse>;
  sage?: TethrSageStatus;
}

export interface TethrRecallHit {
  sessionId: string;
  title: string | null;
  source: string | null;
  startedAt: number | null;
  snippet: string | null;
  user: string;
  assistant: string;
}

/** One backup file: its name, when it was written, its size. */
export interface TethrBackupFile {
  file: string;
  at: string;
  sizeBytes: number;
}

/** Phase 34: the backup of tethr's own files (the stores, memory files and skills). */
export interface TethrBackupStatus {
  dir: string;
  last: TethrBackupFile | null;
  /** The folder copies go to (TETHR_BACKUP_COPY_DIR), when set. */
  copyDir: string | null;
  lastCopy: TethrBackupFile | null;
  copyError: string | null;
  /** Set while nothing has left this computer. */
  warning: string | null;
}

/** A store file tethr couldn't read: kept aside, and what stays safe until someone clears it. */
export interface TethrLostStore {
  name: string;
  at: string;
  copy: string | null;
  reason: string;
  meaning: string | null;
}

export const tethrKeys = {
  overview: (c: string) => ["tethr", c, "overview"] as const,
  agent: (c: string, a: string) => ["tethr", c, "agent", a] as const,
  routeRuns: (c: string) => ["tethr", c, "route-runs"] as const,
  chats: (c: string) => ["tethr", c, "chats"] as const,
  team: (c: string) => ["tethr", c, "team"] as const,
  me: (c: string) => ["tethr", c, "me"] as const,
  people: (c: string) => ["tethr", c, "people"] as const,
  agentSettings: (c: string, tag: string) => ["tethr", c, "team", "settings", tag] as const,
  chatModelChoice: (c: string, threadId: string) => ["tethr", c, "chats", threadId, "model-choice"] as const,
  usageCost: (c: string, days: number) => ["tethr", c, "usage", "cost", days] as const,
  usage: (c: string) => ["tethr", c, "usage", "accounts"] as const,
  usageHold: (c: string) => ["tethr", c, "usage", "hold"] as const,
  needsYou: (c: string) => ["tethr", c, "needs-you"] as const,
  /** Everyone's list (admins): under the same key, so one refresh covers both. */
  needsYouEveryone: (c: string) => ["tethr", c, "needs-you", "everyone"] as const,
  integrations: (c: string) => ["tethr", c, "integrations"] as const,
  connectorActivity: (c: string, label: string) => ["tethr", c, "integrations", "activity", label] as const,
  env: (c: string) => ["tethr", c, "env"] as const,
  goals: (c: string) => ["tethr", c, "goals"] as const,
  setup: (c: string) => ["tethr", c, "setup"] as const,
  memory: (c: string) => ["tethr", c, "memory"] as const,
  memoryNotes: (c: string, where: string, q: string) => ["tethr", c, "memory", "notes", where, q] as const,
  memorySearch: (c: string, q: string) => ["tethr", c, "memory", "search", q] as const,
  memorySkill: (c: string, name: string) => ["tethr", c, "memory", "skill", name] as const,
  chatRuns: (c: string, threadId: string) => ["tethr", c, "chats", threadId, "runs"] as const,
  growthMap: (c: string) => ["tethr", c, "growth-map"] as const,
  playbook: (c: string, name: string) => ["tethr", c, "growth-map", "playbook", name] as const,
  decisions: (c: string) => ["tethr", c, "decisions"] as const,
  inbox: (c: string) => ["tethr", c, "inbox"] as const,
  learning: (c: string) => ["tethr", c, "learning"] as const,
  routeRun: (c: string, id: string) => ["tethr", c, "route-runs", id] as const,
  outputs: (c: string, status?: string) => ["tethr", c, "outputs", status ?? "all"] as const,
  output: (c: string, id: string) => ["tethr", c, "output", id] as const,
  drive: (c: string, parentId: string | null) => ["tethr", c, "drive", parentId ?? "root"] as const,
  driveNode: (c: string, id: string) => ["tethr", c, "drive-node", id] as const,
  driveContent: (c: string, id: string, v?: string) =>
    ["tethr", c, "drive-content", id, v ?? "current"] as const,
  runs: (c: string) => ["tethr", c, "runs"] as const,
  budgets: (c: string) => ["tethr", c, "budgets"] as const,
  growth: (c: string) => ["tethr", c, "growth"] as const,
  audit: (c: string, kind: string, actor: string) => ["tethr", c, "audit", kind, actor] as const,
  notifications: (c: string) => ["tethr", c, "notifications"] as const,
  memories: (c: string, agentId?: string) => ["tethr", c, "memories", agentId ?? "all"] as const,
  status: (c: string) => ["tethr", c, "status"] as const,
  orgChanges: (c: string) => ["tethr", c, "org-changes"] as const,
  mirrorTree: (c: string) => ["tethr", c, "mirror-tree"] as const,
  fsList: (c: string, mount: string, path: string) =>
    ["tethr", c, "fsdrive", mount, path] as const,
  fsMounts: (c: string) => ["tethr", c, "fsdrive-mounts"] as const,
  throttle: (c: string) => ["tethr", c, "throttle"] as const,
  backup: () => ["tethr", "backup"] as const,
  lostStores: (c: string) => ["tethr", c, "stores", "lost"] as const,
};

/** After a person decides an output (Queue, chat card or bell): refresh every
 * view of what's waiting on them, every status filter of the list included. */
export function refreshAfterDecision(queryClient: QueryClient, c: string): void {
  // Every chat too: a card shows in the chat that asked, and on an agent's report card in the main chat.
  for (const queryKey of [["tethr", c, "outputs"], tethrKeys.growth(c), ["tethr", c, "overview"], tethrKeys.needsYou(c), tethrKeys.team(c), ["tethr", c, "chats"]]) {
    void queryClient.invalidateQueries({ queryKey });
  }
}

export interface ThrottleState {
  paused: boolean;
  reason?: string;
  at?: string;
  by?: string;
}

// Phase 18 — the fresh start (server/src/tethr/seed/fresh-start.ts). Archived
// specialists are paused with this exact reason (recoverable, never terminated).
export const TETHR_ARCHIVE_PAUSE_REASON = "archived: fresh start";

export interface TethrRestoreResult {
  restored: string[];
  routinesResumed: number;
  triggersEnabled: number;
  routingRowsRestored: number;
  hadArchive: boolean;
}

// Phase 16 — the growth board (server/src/tethr/growth.ts).
export interface TethrGrowthTask {
  id: string;
  identifier: string | null;
  title: string;
  status: string;
  priority: string;
  assigneeTag: string | null;
  parentId: string | null;
  parentTitle: string | null;
  childCount: number;
  doneChildCount: number;
  pendingOutputId: string | null;
  updatedAt: string;
  completedAt: string | null;
}

export interface TethrGrowthWorkflow {
  routineId: string;
  key: string | null;
  title: string;
  ownerTag: string | null;
  status: string;
  scheduleEnabled: boolean;
  cadence: string | null;
  lastTriggeredAt: string | null;
}

export interface TethrGrowthBoard {
  workflows: TethrGrowthWorkflow[];
  lanes: {
    waitingOnYou: TethrGrowthTask[];
    working: TethrGrowthTask[];
    blocked: TethrGrowthTask[];
    queued: TethrGrowthTask[];
    doneThisWeek: TethrGrowthTask[];
  };
  counts: {
    open: number;
    /** Tasks in review. */
    waitingOnYou: number;
    /** Everything the Queue holds for a decision. */
    pendingDecisions: number;
    doneThisWeek: number;
    workflowsOn: number;
    workflowsTotal: number;
  };
}

export const tethrApi = {
  overview: (c: string) => api.get<TethrOverview>(`/tethr/${c}/overview`),
  agent: (c: string, agentId: string) =>
    api.get<TethrAgentDetail>(`/tethr/${c}/agents/${agentId}`),
  route: (c: string, request: string, threadId?: string | null) =>
    api.post<{ routeRunId: string; threadId: string }>(`/tethr/${c}/route`, {
      request,
      threadId: threadId ?? null,
    }),
  routeRuns: (c: string, limit = 30) =>
    api.get<TethrRouteRun[]>(`/tethr/${c}/route-runs?limit=${limit}`),
  routeRun: (c: string, id: string) =>
    api.get<TethrRouteRunDetail>(`/tethr/${c}/route-runs/${id}`),
  chats: (c: string) => api.get<TethrChats>(`/tethr/${c}/chats`),
  /** Open a side chat with its first message (routes it and lists the thread). */
  openSideChat: (c: string, request: string, attachments: string[] = []) =>
    api.post<{ routeRunId: string; threadId: string; chat: TethrSideChat }>(`/tethr/${c}/chats`, { request, attachments }),
  /** Phase 19.1: upload a file to attach to the next chat message. */
  /** Open a side chat to the team, or make it its owner's alone again. */
  shareChat: (c: string, threadId: string, shared: boolean) => api.put<{ threadId: string; shared: boolean }>(`/tethr/${c}/chats/${threadId}/share`, { shared }),
  /** Lend one of your own connections to an agent, or take it back. */
  lendConnection: (c: string, label: string, body: { agentTag: string; lent: boolean; loginId?: string }) =>
    api.put<{ label: string; loginId: string; lentTo: string[] }>(`/tethr/${c}/connections/${encodeURIComponent(label)}/loans`, body),
  uploadChatAttachment: async (c: string, file: File, threadId?: string | null) => {
    // Read the bytes now: a pasted File can lose its data once the event ends.
    const safe = new File([await file.arrayBuffer()], file.name, { type: file.type });
    const form = new FormData();
    form.append("file", safe);
    // The file follows its chat: one the caller can't write in refuses it.
    return api.postForm<TethrChatAttachment>(`/tethr/${c}/chats/attachments${threadId ? `?thread=${threadId}` : ""}`, form);
  },
  removeSideChat: (c: string, threadId: string) =>
    api.delete<{ removed: boolean }>(`/tethr/${c}/chats/${threadId}`),
  /** Dismiss a card from the chat (an agent's report, "joined the team"…), or bring it back. */
  dismissCard: (c: string, runId: string, dismissed: boolean) =>
    api.post<{ dismissed: boolean }>(`/tethr/${c}/chats/cards/${runId}/dismiss`, { dismissed }),
  chatRuns: (c: string, threadId: string, limit = 40) =>
    api.get<TethrChatRun[]>(`/tethr/${c}/chats/${threadId}/runs?limit=${limit}`),
  /** Phase 18: send a message into a chat thread (runs as a turn of its Claude session). */
  sendChatMessage: (c: string, threadId: string, text: string, attachments: string[] = []) =>
    api.post<{ routeRunId: string; threadId: string }>(`/tethr/${c}/chats/${threadId}/messages`, { text, attachments }),
  integrations: (c: string) => api.get<TethrIntegrations>(`/tethr/${c}/integrations`),
  connectorActivity: (c: string, label: string) => api.get<TethrConnectorActivity>(`/tethr/${c}/integrations/${encodeURIComponent(label)}/activity`),
  /** Phase 20: goals with numbers, and tethr's setup (onboarding). */
  goals: (c: string) => api.get<TethrGoalsView>(`/tethr/${c}/goals`),
  saveGoal: (c: string, body: Record<string, unknown>) => api.post<TethrGoal>(`/tethr/${c}/goals`, body),
  saveMetric: (c: string, body: Record<string, unknown>) => api.post<TethrMetric>(`/tethr/${c}/goals/metrics`, body),
  recordMeasurement: (c: string, metricId: string, body: { value: number; at?: string; note?: string }) =>
    api.post<TethrMetric>(`/tethr/${c}/goals/metrics/${metricId}/measurements`, body),
  deleteMetric: (c: string, metricId: string) => api.delete<{ ok: true }>(`/tethr/${c}/goals/metrics/${metricId}`),
  setup: (c: string) => api.get<TethrSetup>(`/tethr/${c}/setup`),
  setupCompany: (
    c: string,
    body: {
      companyName: string;
      sells: string;
      adminName: string;
      adminEmail: string;
      position: string;
      positionTitle?: string;
      slackUserId?: string;
      timezone: string;
      internalAddresses?: string[];
    },
  ) => api.put<{ state: TethrSetupState; profile: TethrCompanyProfile }>(`/tethr/${c}/setup/company`, body),
  setupFocus: (c: string, body: { areas: string[]; growthPace: TethrGrowthPace; autoAdjust: boolean }) =>
    api.put<{ state: TethrSetupState; goals: TethrGoalsView }>(`/tethr/${c}/setup/focus`, body),
  setupStep: (c: string, step: TethrSetupStepKey, done = true) => api.post<TethrSetupState>(`/tethr/${c}/setup/steps/${step}`, { done }),
  startInterview: (c: string, restart = false) =>
    api.post<{ threadId: string; started: boolean }>(`/tethr/${c}/setup/interview`, { restart }),
  setupRhythm: (
    c: string,
    body: {
      timezone: string;
      rhythm: Record<TethrRhythmKey, { enabled: boolean; cron: string; slack: boolean }>;
      ideas?: { level: TethrIdeasLevel; adaptive: boolean; slackListen: boolean };
    },
  ) => api.put<TethrSetupState>(`/tethr/${c}/setup/rhythm`, body),
  /** Phase 21: ideas tethr offered on its own, and how one landed. */
  ideas: (c: string) => api.get<TethrIdea[]>(`/tethr/${c}/ideas`),
  ideaFeedback: (c: string, ideaId: string, verdict: "useful" | "not_now") => api.post<TethrIdea>(`/tethr/${c}/ideas/${ideaId}/feedback`, { verdict }),
  runRhythm: (c: string, key: TethrRhythmKey) =>
    api.post<{ issueId: string | null; threadId: string }>(`/tethr/${c}/setup/rhythm/${key}/run`, {}),
  completeSetup: (c: string, done = true) => api.post<TethrSetupState>(`/tethr/${c}/setup/complete`, { done }),
  setupAutonomy: (c: string, body: Omit<TethrSetupAutonomy, "defaultMode"> & { defaultMode: "ask" | "auto" }) =>
    api.put<TethrSetupState>(`/tethr/${c}/setup/autonomy`, body),
  /** Link the admin's Slack member ID, so Slack reaches the same tethr as the app. */
  setAdminSlack: (c: string, slackUserId: string) =>
    api.put<{ state: TethrSetupState; profile: TethrCompanyProfile }>(`/tethr/${c}/setup/admin-slack`, { slackUserId }),
  slackLookup: (c: string) =>
    api.post<{ found: { slackUserId: string; name: string | null } | null; reason: string | null }>(`/tethr/${c}/setup/slack-lookup`, {}),
  /** Phase 19.2: the instance .env (names and status only; values via reveal). */
  env: (c: string) => api.get<TethrEnv>(`/tethr/${c}/env`),
  revealEnv: (c: string, key: string) => api.post<{ key: string; value: string }>(`/tethr/${c}/env/reveal`, { key }),
  setEnv: (c: string, key: string, value: string) => api.put<{ ok: true }>(`/tethr/${c}/env`, { key, value }),
  deleteEnv: (c: string, key: string) => api.delete<{ ok: true }>(`/tethr/${c}/env/${encodeURIComponent(key)}`),
  /** Phase 18.5: the chat's long-term memory file (Memory.md in the workspace). */
  /** Phase 25: tethr's memory (Hermes, or the built-in store). */
  memory: (c: string) => api.get<TethrMemoryState>(`/tethr/${c}/memory`),
  changeMemory: (c: string, target: TethrMemoryTarget, operations: TethrMemoryOp[]) =>
    api.post<TethrMemorySnapshot & { usage: string }>(`/tethr/${c}/memory/entries`, { target, operations }),
  searchMemory: (c: string, q: string) =>
    api.get<{ hits: TethrRecallHit[] }>(`/tethr/${c}/memory/search?q=${encodeURIComponent(q)}`),
  memorySkill: (c: string, name: string) =>
    api.get<{ name: string; description: string; content: string }>(`/tethr/${c}/memory/skills/${encodeURIComponent(name)}`),
  deleteMemorySkill: (c: string, name: string) => api.delete<TethrMemorySnapshot>(`/tethr/${c}/memory/skills/${encodeURIComponent(name)}`),
  setHermesMemory: (c: string, on: boolean) =>
    api.post<TethrMemorySnapshot & { on: boolean; moved: number; notMoved: number }>(`/tethr/${c}/memory/hermes`, { on }),
  setHermesWakeGateway: (c: string, allowed: boolean) => api.post<{ wakeGateway: boolean }>(`/tethr/${c}/memory/wake-gateway`, { allowed }),
  memoryNotes: (c: string, opts: { where?: "core" | "kept" | "retired" | "all"; q?: string; offset?: number; limit?: number } = {}) => {
    const params = new URLSearchParams();
    if (opts.where) params.set("where", opts.where);
    if (opts.q) params.set("q", opts.q);
    if (opts.offset) params.set("offset", String(opts.offset));
    if (opts.limit) params.set("limit", String(opts.limit));
    return api.get<{ notes: TethrMemoryNote[]; counts: TethrNoteCounts }>(`/tethr/${c}/memory/notes?${params.toString()}`);
  },
  addMemoryNote: (c: string, target: TethrMemoryTarget, text: string) => api.post<{ note: TethrMemoryNote }>(`/tethr/${c}/memory/notes`, { target, text }),
  editMemoryNote: (c: string, id: string, patch: { text?: string; pinned?: boolean; current?: true; aboutMemberId?: string | null }) => api.patch<{ note: TethrMemoryNote }>(`/tethr/${c}/memory/notes/${id}`, patch),
  retireMemoryNote: (c: string, id: string) => api.post<{ note: TethrMemoryNote }>(`/tethr/${c}/memory/notes/${id}/retire`, {}),
  removeMemoryNote: (c: string, id: string) => api.delete<{ note: TethrMemoryNote }>(`/tethr/${c}/memory/notes/${id}`),
  tidyMemory: (c: string) => api.post<{ study: TethrStudy }>(`/tethr/${c}/memory/tidy`, {}),
  dismissNotMoved: (c: string, index: number | "all") =>
    api.post<{ notMoved: TethrMemoryState["notMoved"] }>(`/tethr/${c}/memory/not-moved/dismiss`, index === "all" ? {} : { index }),
  /** Phase 23: tethr's team of agents. */
  team: (c: string) => api.get<TethrTeam>(`/tethr/${c}/team`),
  agentSettings: (c: string, tag: string) => api.get<TethrAgentSettings>(`/tethr/${c}/team/${encodeURIComponent(tag)}/settings`),
  /** Phase 29.1: what a chat runs on, a person's pick for it (null parts follow the settings), and the cost meter. */
  chatModelChoice: (c: string, threadId: string) => api.get<TethrChatModelChoice>(`/tethr/${c}/chats/${threadId}/model-choice`),
  setChatModelChoice: (c: string, threadId: string, pick: Partial<TethrChoicePick>) =>
    api.put<TethrChatModelChoice>(`/tethr/${c}/chats/${threadId}/model-choice`, pick),
  usageCost: (c: string, days = 7) => api.get<TethrUsageCost>(`/tethr/${c}/usage/cost?days=${days}`),
  // Phase 32: logins, the company key, limits.
  usage: (c: string) => api.get<TethrUsageView>(`/tethr/${c}/usage`),
  usageHold: (c: string) => api.get<{ out: { until: string } | null }>(`/tethr/${c}/usage/hold`),
  addLogin: (c: string, body: { label: string; memberId?: string | null }) =>
    api.post<{ login: { id: string; label: string }; command: string }>(`/tethr/${c}/logins`, body),
  checkLogin: (c: string, loginId: string) => api.post<{ login: { id: string; status: TethrLoginStatus | null }; command: string }>(`/tethr/${c}/logins/${loginId}/check`, {}),
  updateLogin: (c: string, loginId: string, body: { label?: string; memberId?: string | null }) => api.patch<{ login: { id: string; label: string } }>(`/tethr/${c}/logins/${loginId}`, body),
  removeLogin: (c: string, loginId: string) => api.delete<{ ok: true; signOut: string; folder: string }>(`/tethr/${c}/logins/${loginId}`),
  updateBrainSettings: (c: string, patch: TethrBrainSettingsPatch) => api.put<{ settings: unknown }>(`/tethr/${c}/brains/settings`, patch),
  // Phase 36: tethr's own Claude sign-in for this computer's login.
  makeOwnFolder: (c: string) => api.post<{ command: string; note: string; ownFolder: TethrOwnFolderView }>(`/tethr/${c}/logins/mac/own-folder`, {}),
  checkOwnFolder: (c: string) => api.post<{ ownFolder: TethrOwnFolderView }>(`/tethr/${c}/logins/mac/own-folder/check`, {}),
  readOwnFolderConnectors: (c: string) => api.post<{ ownFolder: TethrOwnFolderView }>(`/tethr/${c}/logins/mac/own-folder/connectors`, {}),
  switchOwnFolder: (c: string, on: boolean) =>
    api.post<{ changed: boolean; sessionsStartedOver: number; ownFolder: TethrOwnFolderView }>(`/tethr/${c}/logins/mac/own-folder/switch`, { on }),
  /** The limit card's buttons: run a message again (on the next brain, or on a lighter model). */
  retryTurn: (c: string, runId: string, lighterModel = false) => api.post<{ routeRunId: string; threadId: string }>(`/tethr/${c}/chat-turns/${runId}/retry`, { lighterModel }),
  /** Phase 32 "Try now": the brain's hold ends early and the message runs once more. */
  tryTurnNow: (c: string, runId: string) => api.post<{ routeRunId: string; threadId: string }>(`/tethr/${c}/chat-turns/${runId}/try-now`, {}),
  me: (c: string) => api.get<TethrMe>(`/tethr/${c}/me`),
  people: (c: string) =>
    api.get<{ people: TethrMember[]; positions: Array<{ key: string; title: string; focus: string }>; unplaced?: TethrUnplacedUser[] }>(`/tethr/${c}/people`),
  linkSignIn: (c: string, id: string, userId: string) => api.post<{ person: TethrMember }>(`/tethr/${c}/people/${encodeURIComponent(id)}/link`, { userId }),
  unlinkSignIn: (c: string, id: string) => api.delete<{ person: TethrMember }>(`/tethr/${c}/people/${encodeURIComponent(id)}/link`),
  addPerson: (c: string, body: TethrPersonInput) => api.post<{ person: TethrMember }>(`/tethr/${c}/people`, body),
  updatePerson: (c: string, id: string, body: TethrPersonInput) => api.patch<{ person: TethrMember }>(`/tethr/${c}/people/${encodeURIComponent(id)}`, body),
  removePerson: (c: string, id: string) => api.delete<{ removed: string }>(`/tethr/${c}/people/${encodeURIComponent(id)}`),
  updateAgentSettings: (c: string, tag: string, patch: TethrAgentSettingsPatch) =>
    api.put<{ tag: string; connectors: string[] }>(`/tethr/${c}/team/${encodeURIComponent(tag)}/settings`, patch),
  setTeamAgentPaused: (c: string, tag: string, paused: boolean) =>
    api.post<{ tag: string; paused: boolean }>(`/tethr/${c}/team/${encodeURIComponent(tag)}/pause`, { paused }),
  proposeTeam: (c: string) => api.post<{ routeRunId: string; threadId: string }>(`/tethr/${c}/team/propose`, {}),
  /** Phase 26.2: Jev decisions. */
  decisions: (c: string) => api.get<TethrDecisions>(`/tethr/${c}/decisions`),
  setDecisions: (c: string, patch: { kind?: string; mode?: string; monthlyCapUsd?: number }) => api.put<TethrDecisions>(`/tethr/${c}/decisions`, patch),
  answerDecision: (c: string, id: string, answer: string) => api.post<{ ok: boolean }>(`/tethr/${c}/decisions/${id}/answer`, { answer }),
  /** Phase 26.3: tethr's Inbox. */
  inbox: (c: string) => api.get<TethrInbox>(`/tethr/${c}/inbox`),
  fileInboxItem: (c: string, id: string, destination: string) => api.post<TethrInboxItem>(`/tethr/${c}/inbox/${id}/file`, { destination }),
  leaveInboxItem: (c: string, id: string) => api.post<TethrInboxItem>(`/tethr/${c}/inbox/${id}/leave`, {}),
  putBackInboxItem: (c: string, id: string) => api.post<TethrInboxItem>(`/tethr/${c}/inbox/${id}/put-back`, {}),
  routeInboxItem: (c: string, id: string, to: string) => api.post<TethrInboxItem>(`/tethr/${c}/inbox/${id}/route`, { to }),
  decideFilingRule: (c: string, id: string, accept: boolean) => api.post<unknown>(`/tethr/${c}/inbox/rules/${id}`, { accept }),
  scanInbox: (c: string) => api.post<TethrInboxItem[]>(`/tethr/${c}/inbox/scan`, {}),
  fileThis: (c: string, path: string) => api.post<TethrInboxItem>(`/tethr/${c}/inbox/file-this`, { path }),
  /** Phase 26.5-26.6: learning. */
  learning: (c: string) => api.get<TethrLearning>(`/tethr/${c}/learning`),
  setLearner: (c: string, enabled: boolean) => api.post<{ enabled: boolean }>(`/tethr/${c}/learning/learner`, { enabled }),
  learningSettings: (c: string, body: { pace?: TethrLearningPace; applyMode?: "auto" | "ask" }) =>
    api.post<{ pace: TethrLearningPace; schedule: TethrPaceSchedule; applyMode: "auto" | "ask" }>(`/tethr/${c}/learning/settings`, body),
  startStudy: (c: string, topic: string, depth: "quick" | "deep" = "deep") => api.post<{ study: TethrStudy }>(`/tethr/${c}/learning/studies`, { topic, depth }),
  reviewSkills: (c: string) => api.post<{ study: TethrStudy }>(`/tethr/${c}/learning/studies`, { review: true }),
  stopStudy: (c: string, id: string) => api.post<{ study: TethrStudy | null }>(`/tethr/${c}/learning/studies/${id}/stop`, {}),
  undoStudySkill: (c: string, id: string, name: string) => api.post<{ skill: TethrStudy["skills"][number] }>(`/tethr/${c}/learning/studies/${id}/skills/${encodeURIComponent(name)}/undo`, {}),
  applyLesson: (c: string, id: string) => api.post<TethrLesson>(`/tethr/${c}/lessons/${id}/apply`, {}),
  rejectLesson: (c: string, id: string, reason?: string) => api.post<TethrLesson>(`/tethr/${c}/lessons/${id}/reject`, { reason }),
  offerLesson: (c: string, id: string) => api.post<TethrLesson>(`/tethr/${c}/lessons/${id}/offer`, {}),
  settleLesson: (c: string, id: string, keep: boolean) => api.post<TethrLesson>(`/tethr/${c}/lessons/${id}/settle`, { keep }),
  /** Phase 26.9: the growth map. */
  growthMap: (c: string) => api.get<TethrGrowthMap>(`/tethr/${c}/growth-map`),
  /** An installed playbook's text, for the Skills page. */
  playbook: (c: string, name: string) =>
    api.get<{ name: string; description: string; content: string }>(`/tethr/${c}/growth-map/playbooks/${encodeURIComponent(name)}`),
  exploreArea: (c: string, area: TethrAreaId) =>
    api.post<{ routeRunId: string; threadId: string }>(`/tethr/${c}/growth-map/${area}/explore`, {}),
  setAreaHidden: (c: string, area: TethrAreaId, hidden: boolean) => api.post<TethrGrowthMap>(`/tethr/${c}/growth-map/${area}/hidden`, { hidden }),
  updateIntegrations: (c: string, patch: TethrIntegrationsPatch) =>
    api.put<{ ok: boolean }>(`/tethr/${c}/integrations`, patch),
  stopChatTurn: (c: string, runId: string) =>
    api.post<{ stopped: boolean }>(`/tethr/${c}/chat-turns/${runId}/stop`, {}),
  /** Answer a question card. The answer goes into its chat as your message. */
  answerQuestion: (c: string, id: string, body: { choice?: string; comment?: string }) =>
    api.post<{ question: TethrQuestion; routeRunId: string | null; threadId: string; startedTasks?: number }>(`/tethr/${c}/questions/${id}/answer`, body),
  /** Everything waiting on a person: approvals, questions, missing connections. */
  needsYou: (c: string, scope: "mine" | "everyone" = "mine") => api.get<TethrNeedsYou>(`/tethr/${c}/needs-you${scope === "everyone" ? "?scope=everyone" : ""}`),
  /** After fixing a connection from a card: close the cards it answers and start what waited. */
  tickChecklistStep: (c: string, id: string, stepId: string, done: boolean) =>
    api.post<{ checklist: TethrChecklist; routeRunId: string | null }>(`/tethr/${c}/checklists/${id}/steps/${stepId}`, { done }),
  dismissChecklist: (c: string, id: string) => api.post<{ checklist: TethrChecklist }>(`/tethr/${c}/checklists/${id}/dismiss`, {}),
  /** Ask a checklist's chat about it: the card closes and the question goes in as your message. */
  askAboutChecklist: (c: string, id: string, message: string) =>
    api.post<{ checklist: TethrChecklist; routeRunId: string | null; threadId: string }>(`/tethr/${c}/checklists/${id}/ask`, { message }),
  recheckConnections: (c: string) => api.post<{ closed: number; startedTasks: number }>(`/tethr/${c}/team/recheck`, {}),
  /** A message still waiting behind another turn: change its words, or take it back. 409 once it has started. */
  editQueuedTurn: (c: string, runId: string, text: string) => api.patch<{ ok: true }>(`/tethr/${c}/chat-turns/${runId}`, { text }),
  removeQueuedTurn: (c: string, runId: string) => api.delete<{ ok: true }>(`/tethr/${c}/chat-turns/${runId}`),
  /** A message a restart cut off: the same words and files, sent again as a new turn. 409 once it has been. */
  resendChatTurn: (c: string, runId: string) => api.post<{ routeRunId: string; threadId: string }>(`/tethr/${c}/chat-turns/${runId}/resend`, {}),
  resetChatSession: (c: string, threadId: string) =>
    api.post<{ reset: boolean }>(`/tethr/${c}/chats/${threadId}/reset`, {}),
  outputs: (c: string, status?: string) =>
    api.get<TethrOutputListItem[]>(
      `/tethr/${c}/outputs${status ? `?status=${status}` : ""}`,
    ),
  output: (c: string, id: string) => api.get<TethrOutputDetail>(`/tethr/${c}/outputs/${id}`),
  decide: (c: string, id: string, decision: string, note?: string) =>
    api.post(`/tethr/${c}/outputs/${id}/decide`, { decision, note }),
  /** Close a pending card with a comment: nothing it asked for runs, and the comment goes to the chat that asked. */
  commentOnOutput: (c: string, id: string, comment: string) =>
    api.post<{ routeRunId: string | null; threadId: string }>(`/tethr/${c}/outputs/${id}/comment`, { comment }),
  revise: (c: string, id: string, note?: string) =>
    api.post<{ outputId: string }>(`/tethr/${c}/outputs/${id}/revise`, { note }),
  drive: (c: string, parentId: string | null) =>
    api.get<TethrDriveNode[]>(
      `/tethr/${c}/drive${parentId ? `?parentId=${parentId}` : ""}`,
    ),
  driveNode: (c: string, nodeId: string) =>
    api.get<{ node: TethrDriveNode; versions: TethrDriveVersion[] }>(
      `/tethr/${c}/drive/node/${nodeId}`,
    ),
  driveContent: (c: string, nodeId: string, versionId?: string) =>
    api.get<{ versionId: string; versionNumber: number; contentType: string | null; content: string }>(
      `/tethr/${c}/drive/node/${nodeId}/content${versionId ? `?versionId=${versionId}` : ""}`,
    ),
  saveDriveFile: (c: string, path: string, content: string, note?: string) =>
    api.post(`/tethr/${c}/drive/file`, { path, content, note }),
  setDriveTags: (c: string, nodeId: string, tags: string[]) =>
    api.post(`/tethr/${c}/drive/node/${nodeId}/tags`, { tags }),
  createDriveFolder: (c: string, parentId: string | null, name: string) =>
    api.post<TethrDriveNode>(`/tethr/${c}/drive/folder`, { parentId, name }),
  moveDriveNode: (
    c: string,
    nodeId: string,
    opts: { newParentId?: string | null; newName?: string },
  ) => api.post<TethrDriveNode>(`/tethr/${c}/drive/node/${nodeId}/move`, opts),
  archiveDriveNode: (c: string, nodeId: string) =>
    api.post<TethrDriveNode>(`/tethr/${c}/drive/node/${nodeId}/archive`, {}),
  runs: (c: string) =>
    api.get<{ schedules: TethrSchedule[]; runs: TethrRunRow[] }>(`/tethr/${c}/runs`),
  runNow: (c: string, agentId: string, request?: string) =>
    api.post<TethrRouteResult & { runId: string }>(
      `/tethr/${c}/agents/${agentId}/run-now`,
      request ? { request } : {},
    ),
  budgets: (c: string) => api.get<TethrBudgets>(`/tethr/${c}/budgets`),
  growth: (c: string) => api.get<TethrGrowthBoard>(`/tethr/${c}/growth`),
  audit: (c: string, opts: { kind?: string; actor?: string; limit?: number } = {}) => {
    const params = new URLSearchParams();
    if (opts.kind && opts.kind !== "all") params.set("kind", opts.kind);
    if (opts.actor) params.set("actor", opts.actor);
    if (opts.limit) params.set("limit", String(opts.limit));
    const qs = params.toString();
    return api.get<TethrAuditEvent[]>(`/tethr/${c}/audit${qs ? `?${qs}` : ""}`);
  },
  notifications: (c: string) =>
    api.get<TethrNotification[]>(`/tethr/${c}/notifications`),
  markNotificationRead: (c: string, id: string) =>
    api.post(`/tethr/${c}/notifications/${id}/read`, {}),
  markAllNotificationsRead: (c: string) =>
    api.post(`/tethr/${c}/notifications/read-all`, {}),
  digest: (c: string) =>
    api.post<{ outputId: string; title: string; pendingCount: number }>(
      `/tethr/${c}/digest`,
      {},
    ),
  createDivision: (c: string, body: { name: string; description?: string; icon?: string }) =>
    api.post<TethrDivision>(`/tethr/${c}/divisions`, body),
  createAgent: (
    c: string,
    body: {
      codename: string;
      title: string;
      mission?: string;
      divisionId?: string | null;
      isHead?: boolean;
      approvalGate?: string;
    },
  ) => api.post<{ agentId: string; tag: string }>(`/tethr/${c}/agents`, body),
  proposeAgent: (c: string, brief?: string) =>
    api.post<{ outputId: string; codename: string; tag: string }>(
      `/tethr/${c}/agents/propose`,
      { brief },
    ),
  memories: (c: string, agentId?: string) =>
    api.get<TethrMemory[]>(
      `/tethr/${c}/memories${agentId ? `?agentId=${agentId}` : ""}`,
    ),
  status: (c: string) => api.get<TethrStatus>(`/tethr/${c}/status`),
  throttle: (c: string) => api.get<ThrottleState>(`/tethr/${c}/throttle`),
  /** Phase 34 (instance admins): where the hourly backup of tethr's own files stands, and one right now. */
  backupStatus: () => api.get<TethrBackupStatus>(`/tethr/admin/backup`),
  runBackup: () => api.post<TethrBackupStatus>(`/tethr/admin/backup`, {}),
  /** The stores tethr couldn't read and that still fail safe here, and "carry on" for one. */
  lostStores: (c: string) => api.get<{ lost: TethrLostStore[] }>(`/tethr/${c}/stores/lost`),
  clearLostStore: (c: string, name: string) => api.post<{ cleared: boolean }>(`/tethr/${c}/stores/${encodeURIComponent(name)}/clear`, {}),
  setThrottle: (c: string, paused: boolean) =>
    api.post<ThrottleState>(`/tethr/${c}/throttle`, { paused }),
  restoreSpecialists: (c: string) =>
    api.post<TethrRestoreResult>(`/tethr/${c}/specialists/restore`, {}),
  orgChanges: (c: string) => api.get<TethrOrgChange[]>(`/tethr/${c}/org-changes`),
  revertOrgChange: (c: string, changeId: string) =>
    api.post<{ outputId: string }>(`/tethr/${c}/org-changes/${changeId}/revert`, {}),
  setLlmMode: (c: string, mode: "live" | "mock") =>
    api.post<{
      mode: "live" | "mock";
      provider: string;
      model: string;
      liveKeyPresent: boolean;
    }>(`/tethr/${c}/llm-mode`, { mode }),
  mirrorTree: (c: string) => api.get<TethrMirrorTree>(`/tethr/${c}/mirror/tree`),
  mirrorBackfill: (c: string, force?: boolean) =>
    api.post<{
      scanned: number;
      written: number;
      skippedUpToDate: number;
      skippedUnmapped: number;
      failed: number;
    }>(`/tethr/${c}/mirror/backfill${force ? "?force=true" : ""}`, {}),
  // Filesystem-backed drive sources (00 Tethr = "mirror", added folder = "ext:<id>").
  fsList: (c: string, mount: string, path: string) =>
    api.get<{ entries: TethrFsEntry[] }>(
      `/tethr/${c}/fsdrive/list?mount=${encodeURIComponent(mount)}&path=${encodeURIComponent(path)}`,
    ),
  fsRead: (c: string, mount: string, path: string) =>
    api.get<{ kind: "text" | "office" | "binary" | "toolarge" | "missing"; content?: string; ext?: string; size?: number }>(
      `/tethr/${c}/fsdrive/read?mount=${encodeURIComponent(mount)}&path=${encodeURIComponent(path)}`,
    ),
  /** A PDF or image as it is (for an iframe or img). */
  fsRawUrl: (c: string, mount: string, path: string) =>
    `/api/tethr/${c}/fsdrive/raw?mount=${encodeURIComponent(mount)}&path=${encodeURIComponent(path)}`,
  /** Select the file in Finder (macOS). */
  fsReveal: (c: string, mount: string, path: string) => api.post<{ ok: true }>(`/tethr/${c}/fsdrive/reveal`, { mount, path }),
  fsCreateFolder: (c: string, mount: string, path: string, name: string) =>
    api.post<{ path: string }>(`/tethr/${c}/fsdrive/folder`, { mount, path, name }),
  fsMove: (c: string, mount: string, from: string, toDir: string, newName?: string) =>
    api.post<{ path: string }>(`/tethr/${c}/fsdrive/move`, { mount, from, toDir, newName }),
  fsArchive: (c: string, mount: string, path: string) =>
    api.post<{ path: string }>(`/tethr/${c}/fsdrive/archive`, { mount, path }),
  fsMounts: (c: string) =>
    api.get<{ mounts: TethrDriveMount[]; driveRoot: string | null }>(`/tethr/${c}/fsdrive/mounts`),
  fsAddMount: (c: string, path: string, label?: string) =>
    api.post<{ mount: TethrDriveMount }>(`/tethr/${c}/fsdrive/mounts`, { path, label }),
  fsRemoveMount: (c: string, id: string) =>
    api.delete<{ removed: boolean }>(`/tethr/${c}/fsdrive/mounts/${id}`),
  updateAgentProfile: (
    c: string,
    agentId: string,
    patch: { autoApprove?: boolean; overseerRole?: TethrOverseerRole },
  ) =>
    api.patch<{ autoApprove: boolean; overseerRole: TethrOverseerRole }>(
      `/tethr/${c}/agents/${agentId}/profile`,
      patch,
    ),
  overseers: (c: string) => api.get<{ roster: TethrOverseerRoster }>(`/tethr/${c}/overseers`),
  setOverseers: (c: string, roster: Partial<TethrOverseerRoster>) =>
    api.put<{ roster: TethrOverseerRoster }>(`/tethr/${c}/overseers`, { roster }),
};
