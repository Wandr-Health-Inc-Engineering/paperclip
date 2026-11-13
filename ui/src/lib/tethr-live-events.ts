import {
  agentNodeId,
  classifyStep,
  connectionNodeId,
  personNodeId,
  stationLabel,
  stationNodeId,
  TETHR_NODE,
  type ActivityAgent,
  type ActivityConnection,
  type ActivityEvent,
  type ActivityNodes,
  type ActivityStation,
  type ActivityTone,
  type AgentActivityState,
} from "@paperclipai/shared/tethr-activity";
import type { StatusTone } from "@/components/tethr/primitives";
import { MAP_LIMITS, nodeAt, type MapItem, type MapLayout, type MapModel } from "./tethr-live-map";

// The live team map's rules (phase 30b), pure: what each node shows, which
// events travel as a pulse, the order new events are played in, what a row of
// the feed says, and how the map reads to someone who can't see it.

// ---- what each node shows -------------------------------------------------------------

export interface NodeLive {
  state: AgentActivityState;
  paused: boolean;
  since: string | null;
  /** For a person: how many things wait on them. For an agent: how many things it asked. */
  count: number;
}
export type LiveStates = Record<string, NodeLive>;

const IDLE: NodeLive = { state: "idle", paused: false, since: null, count: 0 };

/** Every node's state as the server reports it now. */
export function statesOf(nodes: ActivityNodes): LiveStates {
  const states: LiveStates = { [TETHR_NODE]: { ...IDLE, state: nodes.tethr.running ? "working" : "idle", since: nodes.tethr.since } };
  for (const p of nodes.people) states[personNodeId(p.id)] = { ...IDLE, state: p.waiting > 0 ? "waiting" : "idle", count: p.waiting };
  for (const a of nodes.agents) states[agentNodeId(a.tag)] = { state: a.state, paused: a.paused, since: a.since, count: a.state === "waiting" ? 1 : 0 };
  for (const c of nodes.connections) states[connectionNodeId(c.label)] = IDLE;
  return states;
}

/**
 * The states to draw while pulses are on their way: a node whose work has
 * started lights up when its pulse lands, not before.
 */
export function beforeArrival(states: LiveStates, arriving: ReadonlySet<string>): LiveStates {
  if (!arriving.size) return states;
  const held = [...arriving].filter((id) => states[id]?.state === "working");
  return held.length ? { ...states, ...Object.fromEntries(held.map((id) => [id, { ...states[id]!, state: "idle" as const, since: null }])) } : states;
}

/** The status dot a node wears, or none: idle is a hairline only. */
export function dotOf(live: NodeLive | undefined): StatusTone | null {
  if (!live) return null;
  if (live.paused) return "paused";
  if (live.state === "working") return "live";
  if (live.state === "waiting") return "warn";
  return live.state === "held" ? "bad" : null;
}

/** An event's dot in the feed. */
export function toneDot(tone: ActivityTone): StatusTone {
  const dots: Record<ActivityTone, StatusTone> = { neutral: "idle", working: "live", waiting: "warn", bad: "bad", ok: "ok" };
  return dots[tone];
}

/** "42s", "3m 12s", "1h 05m": how long since, for a node's sub-line. */
export function elapsedShort(since: string | null, now: number): string {
  const seconds = since ? Math.max(0, Math.floor((now - Date.parse(since)) / 1000)) : NaN;
  if (Number.isNaN(seconds)) return "";
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** "42 seconds", "3 minutes", "1 hour": the same, read aloud. */
export function elapsedLong(since: string | null, now: number): string {
  const seconds = since ? Math.max(0, Math.floor((now - Date.parse(since)) / 1000)) : NaN;
  if (Number.isNaN(seconds)) return "";
  const say = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  if (seconds < 60) return say(seconds, "second");
  if (seconds < 3600) return say(Math.floor(seconds / 60), "minute");
  return say(Math.floor(seconds / 3600), "hour");
}

/** "$760", "1,200 EUR". */
export function money(amount: number, currency = "USD"): string {
  const text = Math.round(amount).toLocaleString("en-US");
  return currency === "USD" ? `$${text}` : `${text} ${currency}`;
}

/** A connection's figures: what's planned (or spent) against the approved budget. */
export function budgetLine(c: ActivityConnection): string | null {
  const used = c.planned ?? c.spent;
  const verb = c.planned !== null ? "planned" : "spent";
  if (used !== null && c.approvedMonthly !== null) return `${money(used, c.currency)} of ${money(c.approvedMonthly, c.currency)}`;
  if (used !== null) return `${money(used, c.currency)} ${verb}`;
  return c.approvedMonthly !== null ? `up to ${money(c.approvedMonthly, c.currency)}` : null;
}

const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

/** An agent's quiet line: how long it has worked, whom it needs, why it's held, else when it runs. */
export function agentLine(a: ActivityAgent, nodes: ActivityNodes, now: number): string {
  if (a.paused) return "paused";
  if (a.state === "working") return elapsedShort(a.since, now) || "working";
  if (a.state === "held") return a.waitsOn?.kind === "connection" ? `needs ${a.waitsOn.label}` : "held";
  if (a.state === "waiting") {
    const person = a.waitsOn?.kind === "person" ? nodes.people.find((p) => p.id === (a.waitsOn as { id: string }).id) : undefined;
    return person ? `needs ${firstName(person.name)}` : "needs a person";
  }
  return a.schedule ?? "on request";
}

/** tethr's own quiet line: how long its turn has run, else how full the main chat is. */
export function tethrLine(nodes: ActivityNodes, now: number): string {
  if (nodes.tethr.running) return elapsedShort(nodes.tethr.since, now) || "working";
  return nodes.tethr.context ? `${Math.round(nodes.tethr.context.fill * 100)}% of context` : "runs the team";
}

// ---- who is on the map ----------------------------------------------------------------

/** The agents that sit on the ring themselves: everyone without a lead, the learner last. */
export function ringAgents(agents: ActivityAgent[]): ActivityAgent[] {
  const top = agents.filter((a) => !a.leadTag);
  return [...top.filter((a) => !a.learner), ...top.filter((a) => a.learner)];
}

/** The Team page's map: people above, agents below with their sub-agents around them, connections at the sides. */
export function teamModel(nodes: ActivityNodes): MapModel {
  const lower = ringAgents(nodes.agents).map(
    (a): MapItem => ({
      id: agentNodeId(a.tag),
      name: a.name,
      sub: a.schedule ?? "on request",
      satellites: nodes.agents.filter((s) => s.leadTag === a.tag).map((s) => ({ id: agentNodeId(s.tag), name: s.name })),
    }),
  );
  return {
    // Its line changes as it works; the layout keeps room for the longest it can be.
    centre: { id: TETHR_NODE, name: "tethr", sub: "100% of context" },
    upper: nodes.people.map((p) => ({ id: personNodeId(p.id), name: p.name, sub: p.title || null })),
    lower,
    ports: nodes.connections.map((c) => ({ id: connectionNodeId(c.label), name: c.label, sub: budgetLine(c) })),
  };
}

export interface LiveFigures {
  working: number;
  needsYou: number;
  held: number;
}

/** The three numbers over the feed, counted from the states the map is drawing (the server's, or a replay's). */
export function liveFigures(nodes: ActivityNodes, states: LiveStates = statesOf(nodes)): LiveFigures {
  const active = [TETHR_NODE, ...nodes.agents.filter((a) => !a.paused).map((a) => agentNodeId(a.tag))];
  const inState = (state: AgentActivityState) => active.filter((id) => states[id]?.state === state).length;
  return {
    working: inState("working"),
    needsYou: nodes.people.reduce((sum, p) => sum + (states[personNodeId(p.id)]?.count ?? 0), 0),
    held: inState("held"),
  };
}

/** Agents exist and every one is paused. */
export function allPaused(nodes: ActivityNodes): boolean {
  return nodes.agents.length > 0 && nodes.agents.every((a) => a.paused);
}

export interface LiveChip {
  id: string;
  name: string;
  tone: StatusTone | null;
  count: number;
}

/** The phone's row of chips: tethr, the people, then every agent, each with its dot. */
export function liveChips(nodes: ActivityNodes): LiveChip[] {
  const states = statesOf(nodes);
  const chip = (id: string, name: string): LiveChip => ({ id, name, tone: dotOf(states[id]), count: states[id]?.count ?? 0 });
  return [chip(TETHR_NODE, "tethr"), ...nodes.people.map((p) => chip(personNodeId(p.id), p.name)), ...nodes.agents.map((a) => chip(agentNodeId(a.tag), a.name))];
}

/** How the live view is arranged for its width: no map on a phone, the feed under the map when narrow, beside it when wide. */
export function liveArrangement(width: number): "phone" | "stacked" | "wide" {
  if (width < MAP_LIMITS.minWidth) return "phone";
  return width < 1000 ? "stacked" : "wide";
}

export type TeamView = "live" | "chart";

/** Which view the Team page opens on: the one this device last chose, else Live on a wide screen. */
export function teamViewFor(stored: string | null, screenWidth: number): TeamView {
  if (stored === "live" || stored === "chart") return stored;
  return screenWidth >= 768 ? "live" : "chart";
}

// ---- events as pulses -----------------------------------------------------------------

export interface Pulse {
  key: string;
  from: string;
  to: string;
  tone: ActivityTone;
}

/**
 * The pulse an event travels as, or none. Out when work starts, back when a
 * report lands, to a person when something waits on them. A hold has no
 * motion, and nothing travels to something that isn't on the map.
 */
export function pulseFor(event: ActivityEvent, layout: MapLayout): Pulse | null {
  if (event.kind === "hold") return null;
  const from = nodeAt(layout, event.from);
  const to = nodeAt(layout, event.to);
  if (!from || !to || from.id === to.id) return null;
  return { key: event.id, from: from.id, to: to.id, tone: event.tone };
}

// ---- playing new events in order ------------------------------------------------------

export const PLAYBACK = {
  /** Between one event and the next. */
  gapMs: 520,
  travelMs: 820,
  rippleMs: 640,
  /** More than this waiting means a backlog: show the state at once instead. */
  maxQueue: 14,
  /** A refresh this long after the last one means the tab was away. */
  staleMs: 25_000,
} as const;

export interface Playback {
  /** Nothing has been shown yet: the first events are the current state, not news. */
  primed: boolean;
  known: ReadonlySet<string>;
  /** Events not played yet, oldest first. */
  queue: ActivityEvent[];
  refreshedAt: number;
}

export const NEW_PLAYBACK: Playback = { primed: false, known: new Set(), queue: [], refreshedAt: 0 };

/** Take in a refresh (newest first): what is new waits its turn, unless it is a backlog. */
export function takeIn(state: Playback, events: ActivityEvent[], now: number): Playback {
  const ids = new Set(events.map((e) => e.id));
  const fresh = events.filter((e) => !state.known.has(e.id)).reverse();
  const kept = state.queue.filter((e) => ids.has(e.id));
  // The same queue stays the same array, so whoever is playing it isn't interrupted by a refresh with no news.
  const waiting = fresh.length || kept.length !== state.queue.length ? [...kept, ...fresh] : state.queue;
  const away = now - state.refreshedAt > PLAYBACK.staleMs;
  const backlog = !state.primed || away || waiting.length > PLAYBACK.maxQueue;
  return { primed: true, known: ids, queue: backlog ? (state.queue.length ? [] : state.queue) : waiting, refreshedAt: now };
}

/** The next event to play, and what is left. */
export function playNext(state: Playback): { event: ActivityEvent | null; state: Playback } {
  const [event, ...rest] = state.queue;
  return event ? { event, state: { ...state, queue: rest } } : { event: null, state };
}

/** The events on show: everything but what still waits to be played. */
export function shownEvents(events: ActivityEvent[], state: Playback): ActivityEvent[] {
  if (!state.queue.length) return events;
  const waiting = new Set(state.queue.map((e) => e.id));
  return events.filter((e) => !waiting.has(e.id));
}

// ---- states from events (the preview and the replay) -----------------------------------

const live = (states: LiveStates, id: string): NodeLive => states[id] ?? IDLE;
const ASKS = new Set<ActivityEvent["kind"]>(["card.made", "question.asked", "checklist.made"]);
const ANSWERS = new Set<ActivityEvent["kind"]>(["card.decided", "question.answered", "checklist.done"]);

/** A node after its work stops: waiting if it still has something asked, else idle. */
function rested(node: NodeLive): NodeLive {
  return node.count > 0 ? { ...node, state: "waiting" } : { ...node, state: "idle", since: null };
}

/** What one event changes: who starts working, who waits on whom, who is held. */
export function applyEvent(states: LiveStates, event: ActivityEvent): LiveStates {
  const next = { ...states };
  const set = (id: string, change: (node: NodeLive) => NodeLive) => {
    next[id] = change(live(next, id));
  };
  if (event.kind === "turn.started" || event.kind === "study.started") set(event.to, (n) => ({ ...n, state: "working", since: event.at }));
  if (event.kind === "turn.ended" || event.kind === "study.ended") set(event.from, (n) => (event.tone === "bad" ? { ...n, state: "held", since: event.at } : rested(n)));
  if (event.kind === "hold") set(event.from, (n) => ({ ...n, state: "held", since: event.at }));
  if (ASKS.has(event.kind)) {
    // A missing connection holds the agent; anything else leaves it waiting once its turn ends.
    set(event.from, (n) => ({ ...n, count: n.count + 1, state: event.tone === "bad" ? "held" : n.state === "working" ? "working" : "waiting", since: n.state === "working" ? n.since : event.at }));
    set(event.to, (n) => ({ ...n, count: n.count + 1, state: "waiting" }));
  }
  if (ANSWERS.has(event.kind) && event.from !== event.to) {
    set(event.from, (n) => ({ ...n, count: Math.max(0, n.count - 1), state: n.count > 1 ? "waiting" : "idle" }));
    set(event.to, (n) => {
      const left = { ...n, count: Math.max(0, n.count - 1) };
      return left.state === "working" ? left : rested(left);
    });
  }
  return next;
}

/** Every node idle (paused ones stay paused): where a replay starts. */
export function restingStates(nodes: ActivityNodes): LiveStates {
  const states = statesOf(nodes);
  return Object.fromEntries(Object.entries(states).map(([id, node]) => [id, { ...IDLE, paused: node.paused }]));
}

/** The states after these events, oldest first. */
export function statesAfter(start: LiveStates, events: ActivityEvent[]): LiveStates {
  return events.reduce(applyEvent, start);
}

// ---- the feed -------------------------------------------------------------------------

export const FEED_ROWS = 16;

export interface FeedRow {
  event: ActivityEvent;
  /** How many steps in a row this stands for (the same actor, at the same station, in one turn). */
  count: number;
}

/** The feed's rows, newest first: a run of the same kind of step is one row. */
export function feedRows(events: ActivityEvent[], max = FEED_ROWS): FeedRow[] {
  const rows: FeedRow[] = [];
  for (const event of events) {
    const last = rows[rows.length - 1];
    const same = last && event.kind === "step" && last.event.kind === "step" && last.event.from === event.from && last.event.to === event.to && last.event.runId === event.runId;
    if (same) last.count += 1;
    else rows.push({ event, count: 1 });
  }
  return rows.slice(0, max);
}

/** The names a sentence may name: tethr, every agent's tag and name, every person. */
export function namesOf(nodes: ActivityNodes): string[] {
  return ["tethr", ...nodes.agents.flatMap((a) => [a.tag, a.name]), ...nodes.people.map((p) => p.name)].filter(Boolean);
}

export interface TextPart {
  text: string;
  strong: boolean;
}

const escapeForPattern = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A sentence split so its names can be set in medium weight. */
export function emphasize(text: string, names: string[]): TextPart[] {
  const known = [...new Set(names)].filter(Boolean).sort((a, b) => b.length - a.length);
  if (!known.length) return [{ text, strong: false }];
  // A name counts only as a whole word ("tethr" in "tethr's" does; "Sam" in "Samples" doesn't).
  const pattern = new RegExp(`(^|[^\\w@-])(${known.map(escapeForPattern).join("|")})(?![\\w-])`, "g");
  const parts: TextPart[] = [];
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    const start = (match.index ?? 0) + match[1]!.length;
    if (start > at) parts.push({ text: text.slice(at, start), strong: false });
    parts.push({ text: match[2]!, strong: true });
    at = start + match[2]!.length;
  }
  if (at < text.length) parts.push({ text: text.slice(at), strong: false });
  return parts;
}

/** "9:41 am" in the reader's own time zone. */
export function clockTime(at: string, timeZone?: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone })
    .format(date)
    .replace(/\s?(AM|PM)$/, (m) => ` ${m.trim().toLowerCase()}`);
}

/**
 * The time each row shows: its clock time, or nothing when the row above it
 * happened in the same minute, so a burst of rows reads as sentences under one time.
 */
export function rowTimes(rows: FeedRow[], timeZone?: string): string[] {
  const times = rows.map((row) => clockTime(row.event.at, timeZone));
  return times.map((time, i) => (i > 0 && time === times[i - 1] ? "" : time));
}

/**
 * Where a row leads: a pending card on Needs you, else the turn or card in its
 * chat, else the chat of the agent it is about.
 */
export function eventHref(event: ActivityEvent, companyId: string, nodes: ActivityNodes): string | null {
  if (event.cardId && event.kind === "card.made") return `/queue/${event.cardId}`;
  if (event.threadId) {
    // The main chat's thread is the company's own id.
    const params = new URLSearchParams({ ...(event.threadId === companyId ? {} : { chat: event.threadId }), ...(event.runId ? { focus: event.runId } : {}) });
    const query = params.toString();
    return query ? `/chat?${query}` : "/chat";
  }
  const tag = [event.from, event.to].find((id) => id.startsWith("agent:"))?.slice("agent:".length);
  const agent = tag ? nodes.agents.find((a) => a.tag === tag) : undefined;
  return agent ? `/chat?chat=${agent.threadId}` : null;
}

// ---- the last hour --------------------------------------------------------------------

export const STRIP_WINDOW_MS = 60 * 60_000;

export interface StripTick {
  id: string;
  /** 0 (an hour ago) to 1 (now). */
  at: number;
  tone: ActivityTone;
}

/** One tick per event in the last hour, oldest first. */
export function stripTicks(events: ActivityEvent[], now: number): StripTick[] {
  return lastHour(events, now).map((e) => ({ id: e.id, at: 1 - (now - Date.parse(e.at)) / STRIP_WINDOW_MS, tone: e.tone }));
}

/** The last hour's events, oldest first: what Replay plays. */
export function lastHour(events: ActivityEvent[], now: number): ActivityEvent[] {
  return events.filter((e) => now - Date.parse(e.at) <= STRIP_WINDOW_MS && Date.parse(e.at) <= now).reverse();
}

// ---- for someone who can't see the map ---------------------------------------------------

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "@paid-ads, working for 3 minutes, waiting on nobody". */
export function agentAria(a: ActivityAgent, nodes: ActivityNodes, now: number): string {
  const doing = a.paused
    ? "paused"
    : a.state === "working"
      ? `working for ${elapsedLong(a.since, now) || "a moment"}`
      : a.state === "held"
        ? `held: ${(a.why ?? "it can't run").replace(/^./, (c) => c.toLowerCase())}`
        : a.state === "waiting"
          ? `waiting${a.since ? ` for ${elapsedLong(a.since, now)}` : ""}`
          : "idle";
  const on =
    a.waitsOn?.kind === "person" ? (nodes.people.find((p) => p.id === (a.waitsOn as { id: string }).id)?.name ?? "a person") : a.waitsOn?.kind === "connection" ? a.waitsOn.label : "nobody";
  return `${a.tag}, ${doing}, waiting on ${on}`;
}

export function personAria(p: { name: string; title: string; waiting: number }): string {
  return `${p.name}${p.title ? `, ${p.title}` : ""}, ${p.waiting ? `${plural(p.waiting, "thing")} waiting on them` : "nothing waiting on them"}`;
}

export function tethrAria(nodes: ActivityNodes, now: number): string {
  const doing = nodes.tethr.running ? `working for ${elapsedLong(nodes.tethr.since, now) || "a moment"}` : "idle";
  const context = nodes.tethr.context ? `, its chat ${Math.round(nodes.tethr.context.fill * 100)}% full` : "";
  return `tethr, ${doing}${context}`;
}

export function connectionAria(c: ActivityConnection): string {
  const figures = budgetLine(c);
  return `${c.label}${c.owner ? `, run by ${c.owner}` : ""}${figures ? `, ${figures} this month` : ""}`;
}

/** The whole map in a sentence or two. */
export function mapAlt(nodes: ActivityNodes): string {
  const { working, needsYou, held } = liveFigures(nodes);
  const who = [plural(nodes.people.length, "person", "people"), plural(nodes.agents.length, "agent"), ...(nodes.connections.length ? [plural(nodes.connections.length, "connection")] : [])];
  return `The team as a map: tethr at the centre, ${who.join(", ")}. ${working} working, ${needsYou} waiting on a person, ${held} held.`;
}

// ---- the same map for one chat -----------------------------------------------------------

/** One tool step of a chat turn, as the chat already has it. */
export interface ChatStep {
  tool?: string;
  toolUseId?: string;
  actorTag?: string;
  decision?: string;
  file?: string;
  status?: string;
  at: string;
}

/** The stations every chat shows, left to right around the ring (you at the top). Goals and tools join once a turn touches them. */
const CHAT_STATIONS: ActivityStation[] = ["memory", "files", "web", "you", "team", "skills", "approvals"];

export interface ChatMap {
  model: MapModel;
  states: LiveStates;
  /** Newest first: one event when a step goes out, one when it comes back. These are what pulse. */
  events: ActivityEvent[];
  /** Newest first: one row per step, toned by how it ended. This is the chat map's feed. */
  rows: ActivityEvent[];
}

const sortStep = (step: ChatStep) => classifyStep({ tool: step.tool, connector: step.actorTag, file: step.file, summary: step.decision, status: step.status });

/**
 * A chat's own map: the stations its turn touches around the centre, each
 * connection it used along the bottom, and every step as a pulse out and back.
 * The same classifier as the team's activity, so names only here too.
 */
export function chatMap(steps: ChatStep[], centre: { id: string; name: string }, running: boolean, since: string | null): ChatMap {
  const sorted = steps.filter((s) => !!s.tool).map((step, index) => ({ step, index, ...sortStep(step) }));
  const touched = new Set<string>(sorted.map((s) => s.station));
  const connections = [...touched].filter((s) => s.startsWith("connection:")) as ActivityStation[];
  const whenTouched = (station: ActivityStation) => (touched.has(station) ? [station] : []);
  const item = (station: ActivityStation): MapItem => ({ id: stationNodeId(station), name: stationLabel(station), sub: null });
  const states: LiveStates = { [centre.id]: { ...IDLE, state: running ? "working" : "idle", since } };
  const events: ActivityEvent[] = [];
  const rows: ActivityEvent[] = [];
  for (const { step, index, station, phrase } of sorted) {
    const node = stationNodeId(station);
    const id = `step:${step.toolUseId ?? index}`;
    const base = { kind: "step" as const, at: step.at, text: `${centre.name} ${phrase}` };
    const stopped = step.status === "failed" || step.status === "blocked";
    events.push({ ...base, id: `${id}:out`, from: centre.id, to: node, tone: stopped ? "bad" : "working" });
    if (step.status === "ok") events.push({ ...base, id: `${id}:back`, from: node, to: centre.id, tone: "ok" });
    rows.push({ ...base, id, from: centre.id, to: node, tone: stopped ? "bad" : step.status === "running" ? "working" : "neutral" });
    // The latest step at a station decides how it looks; a station counts as touched from its first step.
    states[node] = { ...IDLE, state: step.status === "running" ? "working" : stopped ? "held" : "idle", since: step.status === "running" ? step.at : null, count: (states[node]?.count ?? 0) + 1 };
  }
  return {
    model: { centre: { ...centre, sub: null }, upper: [...whenTouched("goals"), ...CHAT_STATIONS, ...whenTouched("tools")].map(item), lower: connections.map(item), ports: [] },
    states,
    events: events.reverse(),
    rows: rows.reverse(),
  };
}
