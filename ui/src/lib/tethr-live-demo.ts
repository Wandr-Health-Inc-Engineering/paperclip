import {
  agentNodeId,
  connectionNodeId,
  personNodeId,
  TETHR_NODE,
  type ActivityAgent,
  type ActivityEvent,
  type ActivityKind,
  type ActivityNodes,
  type ActivityTone,
  type TeamActivity,
} from "@paperclipai/shared/tethr-activity";
import { restingStates, statesAfter, type LiveStates } from "./tethr-live-events";

// The Team page's preview (`?demo`): a scripted loop of made-up events played
// through the same map and feed as the real ones, so the page can be looked at
// without running a model. Pure: a frame is worked out from how long the
// preview has run. Nothing here reads from or writes to tethr.

type Beat = { at: number; kind: ActivityKind; from: string; to: string; tone: ActivityTone; text: string };

const ADA = personNodeId("ada");
const NOOR = personNodeId("noor");
const LEO = personNodeId("leo");
const PAID = agentNodeId("@paid-ads");
const KEYWORDS = agentNodeId("@keywords");
const SEARCH = agentNodeId("@search");
const OUTREACH = agentNodeId("@outreach");
const SAGE = agentNodeId("@sage");
const GOOGLE_ADS = connectionNodeId("Google Ads");
const GMAIL = connectionNodeId("Gmail");

const agent = (tag: string, name: string, title: string, icon: string, over: Partial<ActivityAgent> = {}): ActivityAgent => ({
  tag,
  name,
  title,
  icon,
  leadTag: null,
  paused: false,
  learner: false,
  state: "idle",
  since: null,
  waitsOn: null,
  why: null,
  schedule: null,
  nextRunAt: null,
  openTasks: 0,
  ownerId: "noor",
  lastReportAt: null,
  threadId: `demo-${tag.slice(1)}`,
  ...over,
});

const NODES: ActivityNodes = {
  people: [
    { id: "ada", name: "Ada Park", initials: "AP", title: "Founder", waiting: 0 },
    { id: "noor", name: "Noor Haddad", initials: "NH", title: "Head of growth", waiting: 0 },
    { id: "leo", name: "Leo Chen", initials: "LC", title: "CTO", waiting: 0 },
  ],
  tethr: { running: false, since: null, context: { tokens: 57_000, limit: 150_000, fill: 0.38 }, runsOn: null },
  agents: [
    agent("@paid-ads", "Paid Ads", "Runs paid search", "target", { schedule: "Mondays 9:00 am", openTasks: 2 }),
    agent("@keywords", "Keywords", "Keyword research", "search", { leadTag: "@paid-ads" }),
    agent("@ad-copy", "Ad Copy", "Writes the ads", "wand", { leadTag: "@paid-ads" }),
    agent("@search", "Search", "Organic search", "telescope", { schedule: "weekdays 8:00 am", ownerId: "leo" }),
    agent("@outreach", "Outreach", "Partner outreach", "mail", { schedule: "Tue, Thu 10:00 am", ownerId: "ada", openTasks: 1 }),
    agent("@numbers", "Numbers", "The weekly scorecard", "trending-up", { schedule: "Fridays 4:00 pm", paused: true, ownerId: "ada" }),
    agent("@sage", "Sage", "Learns skills for the team", "lightbulb", { learner: true, schedule: "weekdays 9:00 am", ownerId: "ada" }),
  ],
  connections: [
    { label: "Google Ads", owner: "@paid-ads", approvedMonthly: 900, planned: 912, spent: null, currency: "USD" },
    { label: "Gmail", owner: "@outreach", approvedMonthly: null, planned: null, spent: null, currency: "USD" },
    { label: "Stripe", owner: null, approvedMonthly: null, planned: null, spent: null, currency: "USD" },
  ],
};

const S = 1000;

/** One loop of the preview: a message in, work handed out, a change, an approval, a question, reports back. */
const BEATS: Beat[] = [
  { at: 1.5 * S, kind: "turn.started", from: ADA, to: TETHR_NODE, tone: "working", text: "tethr started on a message from Ada Park" },
  { at: 4.5 * S, kind: "turn.started", from: TETHR_NODE, to: PAID, tone: "working", text: "@paid-ads started WD-14" },
  { at: 6.5 * S, kind: "turn.ended", from: TETHR_NODE, to: ADA, tone: "ok", text: "tethr answered Ada Park" },
  { at: 9 * S, kind: "turn.started", from: PAID, to: KEYWORDS, tone: "working", text: "@keywords started WD-15" },
  { at: 11.5 * S, kind: "step", from: PAID, to: GOOGLE_ADS, tone: "neutral", text: "@paid-ads read the Google Ads account" },
  { at: 14 * S, kind: "change", from: PAID, to: GOOGLE_ADS, tone: "ok", text: "@paid-ads lowered a daily budget: $30 to $25" },
  { at: 16.5 * S, kind: "report", from: KEYWORDS, to: PAID, tone: "ok", text: "@keywords reported back to @paid-ads: WD-15 is done" },
  { at: 19 * S, kind: "card.made", from: PAID, to: NOOR, tone: "waiting", text: "@paid-ads asked Noor Haddad to approve spending in Google Ads" },
  { at: 20.5 * S, kind: "turn.ended", from: PAID, to: PAID, tone: "ok", text: "@paid-ads finished its turn" },
  { at: 22.5 * S, kind: "turn.started", from: TETHR_NODE, to: OUTREACH, tone: "working", text: "@outreach started WD-16" },
  { at: 25 * S, kind: "step", from: OUTREACH, to: GMAIL, tone: "neutral", text: "@outreach used Gmail: search threads" },
  { at: 27.5 * S, kind: "card.decided", from: NOOR, to: PAID, tone: "ok", text: "Noor Haddad approved @paid-ads's request for spending in Google Ads" },
  { at: 29 * S, kind: "turn.started", from: TETHR_NODE, to: PAID, tone: "working", text: "@paid-ads started a follow-up" },
  { at: 31 * S, kind: "change", from: PAID, to: GOOGLE_ADS, tone: "ok", text: "@paid-ads turned on a campaign in Google Ads, approved by Noor Haddad" },
  { at: 33 * S, kind: "report", from: PAID, to: TETHR_NODE, tone: "ok", text: "@paid-ads reported back to tethr: WD-14 is done" },
  { at: 35 * S, kind: "question.asked", from: OUTREACH, to: ADA, tone: "waiting", text: "@outreach asked Ada Park a question" },
  { at: 36.5 * S, kind: "turn.ended", from: OUTREACH, to: OUTREACH, tone: "ok", text: "@outreach finished its turn" },
  { at: 38.5 * S, kind: "hold", from: SEARCH, to: SEARCH, tone: "bad", text: "@search is waiting on a connection" },
  { at: 41 * S, kind: "question.answered", from: ADA, to: OUTREACH, tone: "ok", text: "Ada Park answered @outreach's question" },
  { at: 42.5 * S, kind: "turn.started", from: TETHR_NODE, to: OUTREACH, tone: "working", text: "@outreach started a follow-up" },
  { at: 45 * S, kind: "report", from: OUTREACH, to: TETHR_NODE, tone: "ok", text: "@outreach reported back to tethr: WD-16 is done" },
  { at: 47 * S, kind: "study.started", from: SAGE, to: SAGE, tone: "working", text: "@sage started a study" },
  { at: 49.5 * S, kind: "question.answered", from: LEO, to: SEARCH, tone: "ok", text: "Leo Chen connected Search Console for @search" },
  { at: 52.5 * S, kind: "study.ended", from: SAGE, to: TETHR_NODE, tone: "ok", text: "@sage finished a study and saved a skill" },
];

/** A report's turn ends with it: the reporter stops working. */
const REPORT_ENDS_TURN: Beat["kind"] = "report";

/** Earlier in the hour, so the last-hour strip has something to show: minutes ago, and which beat it repeats. */
const EARLIER: Array<[minutesAgo: number, beat: number]> = [
  [57, 0],
  [55, 2],
  [49, 9],
  [46, 20],
  [41, 3],
  [38, 5],
  [36, 14],
  [29, 15],
  [27, 17],
  [21, 21],
  [18, 23],
  [12, 1],
  [9, 6],
  [5, 14],
];

export interface DemoScript {
  nodes: ActivityNodes;
  beats: Beat[];
  loopMs: number;
  /** Why a held agent is held, by its node. */
  holds: Record<string, string>;
}

export function demoScript(): DemoScript {
  return { nodes: NODES, beats: BEATS, loopMs: 56 * S, holds: { [SEARCH]: "Waiting on Search Console" } };
}

/** The preview's team in numbers, counted as the page counts the real one (the learner isn't one of the agents). */
export function demoTeamSize(): { people: number; agents: number } {
  return { people: NODES.people.length, agents: NODES.agents.filter((a) => !a.learner).length };
}

const eventOf = (beat: Beat, id: string, at: number): ActivityEvent => ({ id, at: new Date(at).toISOString(), kind: beat.kind, from: beat.from, to: beat.to, tone: beat.tone, text: beat.text });

/** The states this loop's beats so far leave everyone in. A report ends the reporter's turn. */
function loopStates(script: DemoScript, played: ActivityEvent[]): LiveStates {
  const withEndings = played.flatMap((e): ActivityEvent[] => (e.kind === REPORT_ENDS_TURN ? [e, { ...e, kind: "turn.ended", to: e.from }] : [e]));
  return statesAfter(restingStates(script.nodes), withEndings);
}

/** Whom a waiting agent waits on: the person of its latest unanswered ask this loop. */
function askedOf(played: ActivityEvent[], node: string): string | null {
  const ask = [...played].reverse().find((e) => e.from === node && e.to.startsWith("person:"));
  return ask ? ask.to.slice("person:".length) : null;
}

function nodesAt(script: DemoScript, played: ActivityEvent[], progress: number): ActivityNodes {
  const states = loopStates(script, played);
  const changes = played.filter((e) => e.kind === "change").length;
  return {
    people: script.nodes.people.map((p) => ({ ...p, waiting: states[personNodeId(p.id)]?.count ?? 0 })),
    tethr: {
      ...script.nodes.tethr,
      running: states[TETHR_NODE]?.state === "working",
      since: states[TETHR_NODE]?.since ?? null,
      context: { tokens: Math.round((0.38 + 0.24 * progress) * 150_000), limit: 150_000, fill: 0.38 + 0.24 * progress },
    },
    agents: script.nodes.agents.map((a) => {
      const node = agentNodeId(a.tag);
      const state = states[node]?.state ?? "idle";
      const person = state === "waiting" ? askedOf(played, node) : null;
      return {
        ...a,
        state,
        since: states[node]?.since ?? null,
        waitsOn: person ? { kind: "person" as const, id: person } : state === "held" ? { kind: "connection" as const, label: "Search Console" } : null,
        why: state === "held" ? (script.holds[node] ?? null) : null,
      };
    }),
    // The account's planned spend follows the changes: over the budget, then under it, then back up.
    connections: script.nodes.connections.map((c) => (c.label === "Google Ads" ? { ...c, planned: [912, 760, 880][Math.min(changes, 2)]! } : c)),
  };
}

/**
 * The preview at `elapsedMs` since it started: who is doing what, and the
 * events so far, newest first. The same shape the server sends.
 */
export function demoFrame(script: DemoScript, elapsedMs: number, now: number): TeamActivity {
  const elapsed = Math.max(0, elapsedMs);
  const start = now - elapsed;
  const loop = Math.floor(elapsed / script.loopMs);
  const within = elapsed - loop * script.loopMs;
  const thisLoop = script.beats.filter((b) => b.at <= within).map((b, i) => eventOf(b, `demo:${loop}:${i}`, start + loop * script.loopMs + b.at));
  const before = [loop - 2, loop - 1]
    .filter((l) => l >= 0)
    .flatMap((l) => script.beats.map((b, i) => eventOf(b, `demo:${l}:${i}`, start + l * script.loopMs + b.at)));
  const earlier = EARLIER.map(([minutesAgo, beat], i) => eventOf(script.beats[beat]!, `demo:earlier:${i}`, start - minutesAgo * 60 * S));
  const events = [...earlier, ...before, ...thisLoop].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return { now: new Date(now).toISOString(), nodes: nodesAt(script, thisLoop, within / script.loopMs), events };
}
