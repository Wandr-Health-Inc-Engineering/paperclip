import path from "node:path";
import type { TethrRouteHop } from "@paperclipai/db";
import type { TethrRunTokens } from "@paperclipai/shared";
import { labelOfStartupServer } from "../connections/labels.js";
import { classify, type PolicyContext } from "./policy.js";
import { SAVED_FILE_RE } from "./tethr-tools.js";

// Claude Code stream-json → chat turn state (phase 18). Pure: the runner feeds
// it each stdout line and writes the state to the turn's tethr_route_runs row.
// Raw tool results are never kept (they can hold customer data); only a status
// per tool call ("ok" / "failed" / "blocked").

export interface TurnState {
  text: string;
  hops: TethrRouteHop[];
  sessionId: string | null;
  /** MCP tool names seen this turn (calls + ToolSearch results), for discovery. */
  toolNames: Set<string>;
  resultText: string | null;
  resultIsError: boolean;
  /** Prompt size of the latest model call (input + cache read + cache write):
   * the session's real context size, used to decide when to rotate it. */
  contextTokens: number | null;
  /** The full model id the run said it's on (the init event). */
  model: string | null;
  /** Phase 36: the login's connections the init event listed, by label, with how each started.
   * Null until an init event with a server list arrives. Names and states only. */
  startup: Map<string, StartupState> | null;
  /** What the whole turn used, from its closing result event: all four counts.
   * (Core's adapter reads only three of them: cache writes are missing there.) */
  usage: TethrRunTokens | null;
  /** The same, added up call by call as the turn streams: what's known when a
   * turn is stopped or dies before its result event. */
  streamedUsage: TethrRunTokens;
  /** The largest prompt of any model call this turn (some models cost more on long prompts). */
  largestPromptTokens: number;
  /** Phase 32: the stream's usage-limit events (the last few), for limits.ts. Never content. */
  limitEvents: unknown[];
  /** Internal: output tokens already counted for the model call that is streaming now. */
  callOutputCounted: number;
  /** Internal: did the current assistant message stream deltas? */
  deltaInMessage: boolean;
  /** Internal: a new message started after some text, so add a paragraph break. */
  pendingBreak: boolean;
}

export function newTurnState(): TurnState {
  return {
    text: "",
    hops: [],
    sessionId: null,
    toolNames: new Set(),
    resultText: null,
    resultIsError: false,
    contextTokens: null,
    model: null,
    startup: null,
    usage: null,
    streamedUsage: { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 },
    largestPromptTokens: 0,
    limitEvents: [],
    callOutputCounted: 0,
    deltaInMessage: false,
    pendingBreak: false,
  };
}

/** How many usage-limit events a turn keeps. */
const LIMIT_EVENTS_KEPT = 5;

/** How a login's connection started, as the CLI's startup line says ("pending": still connecting, so nothing to say yet). */
export type StartupState = "connected" | "needs_auth" | "failed" | "pending";

/** The CLI's own status words ("needs-auth") in tethr's terms. Anything else it may say counts as failed. */
function startupState(status: unknown): StartupState {
  if (status === "connected") return "connected";
  if (status === "needs-auth" || status === "needs_auth") return "needs_auth";
  if (status === "pending") return "pending";
  return "failed";
}

/** When a label has more than one server (PostHog's claude.ai connector and its Claude Code server), the one that got furthest counts. */
const STARTUP_RANK: Record<StartupState, number> = { connected: 3, pending: 2, needs_auth: 1, failed: 0 };

/**
 * The `mcp_servers` of the CLI's startup event (`{"type":"system","subtype":"init",
 * "mcp_servers":[{"name":"claude.ai Gmail","status":"connected"},…]}`) as the
 * login's connections, by label. tethr's own server, a company entry and any
 * server tethr doesn't know are left out (connections/labels.ts). Null when the
 * event carries no list at all (an older CLI): nothing can be said then.
 */
export function connectorsAtStartup(servers: unknown): Map<string, StartupState> | null {
  if (!Array.isArray(servers)) return null;
  const out = new Map<string, StartupState>();
  for (const server of servers) {
    if (!server || typeof server !== "object") continue;
    const { name, status } = server as Record<string, unknown>;
    if (typeof name !== "string") continue;
    const label = labelOfStartupServer(name);
    if (!label) continue;
    const state = startupState(status);
    const was = out.get(label);
    if (!was || STARTUP_RANK[state] > STARTUP_RANK[was]) out.set(label, state);
  }
  return out;
}

export interface EventContext {
  policy: PolicyContext;
  /** The 00 Tethr root, so file events are shown relative to it. */
  mirrorRoot: string | null;
  now?: () => string;
}

function appendText(state: TurnState, chunk: string) {
  if (!chunk) return;
  if (state.pendingBreak && state.text && !state.text.endsWith("\n\n")) {
    state.text = state.text.replace(/\s+$/, "") + "\n\n";
  }
  state.pendingBreak = false;
  state.text += chunk;
}

/** A usage object's four counts (missing ones are zero), or null when it isn't one. */
function tokensOf(usage: unknown): TethrRunTokens | null {
  if (!usage || typeof usage !== "object") return null;
  const u = usage as Record<string, unknown>;
  const n = (k: string) => (typeof u[k] === "number" && Number.isFinite(u[k]) ? Math.max(0, u[k] as number) : 0);
  return { input: n("input_tokens"), cacheWrite: n("cache_creation_input_tokens"), cacheRead: n("cache_read_input_tokens"), output: n("output_tokens") };
}

function noteUsage(state: TurnState, usage: unknown) {
  const t = tokensOf(usage);
  if (!t) return;
  const total = t.input + t.cacheRead + t.cacheWrite;
  if (total > 0) state.contextTokens = total;
  state.largestPromptTokens = Math.max(state.largestPromptTokens, total);
}

/** What the turn used: its result event's totals, else what streamed so far, else null (no model call was seen). */
export function turnTokens(state: TurnState): TethrRunTokens | null {
  if (state.usage) return state.usage;
  const s = state.streamedUsage;
  return s.input + s.cacheWrite + s.cacheRead + s.output > 0 ? { ...s } : null;
}

/**
 * The result event's text when the CLI itself wrote it: an error result's
 * text, or the text of a result in a turn where the model wrote nothing (no
 * output in the result's own count, none streamed). Null when the text is the
 * model's answer, or there is none.
 */
export function cliResultText(state: TurnState): string | null {
  if (state.resultText === null) return null;
  if (state.resultIsError) return state.resultText;
  const modelWroteNothing = state.usage?.output === 0 && state.streamedUsage.output === 0;
  return modelWroteNothing ? state.resultText : null;
}

/**
 * What the CLI itself said about how the turn ended, never the model's words:
 * the result's text when the CLI wrote it, and the adapter's error line unless
 * that line quotes the model's answer (core's adapter puts the result's text
 * in it). A usage limit and a sign-in problem are read from this only: a web
 * page, an email or a report the model quoted can never put a brain on hold.
 */
export function cliWords(state: TurnState, adapterError: string | null | undefined): string {
  const own = cliResultText(state);
  const quotesTheAnswer = state.resultText !== null && own === null;
  return [own, quotesTheAnswer ? null : adapterError].filter(Boolean).join("\n");
}

function relativeFile(file: string, ctx: EventContext): string {
  const abs = path.resolve(ctx.policy.cwd ?? ctx.policy.workspaceDir, file);
  for (const root of [ctx.mirrorRoot, ctx.policy.workspaceDir]) {
    if (!root) continue;
    const r = path.resolve(root);
    if (abs.startsWith(r + path.sep)) return abs.slice(r.length + 1);
  }
  return path.basename(abs);
}

/** Apply one stream-json line. Returns true when something visible changed. */
export function applyStreamLine(state: TurnState, line: string, ctx: EventContext): boolean {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return false;
  let ev: Record<string, unknown>;
  try {
    ev = JSON.parse(trimmed);
  } catch {
    return false;
  }
  const now = ctx.now ?? (() => new Date().toISOString());
  // Ignore anything from inside a subagent; only the main conversation shows.
  if (ev.parent_tool_use_id) return false;

  switch (ev.type) {
    case "system": {
      if (ev.subtype === "init" && typeof ev.session_id === "string") state.sessionId = ev.session_id;
      if (ev.subtype === "init" && typeof ev.model === "string" && ev.model.trim()) state.model = ev.model.trim();
      if (ev.subtype === "init") state.startup = connectorsAtStartup(ev.mcp_servers) ?? state.startup;
      return false;
    }
    case "stream_event": {
      const event = (ev.event ?? {}) as Record<string, unknown>;
      if (event.type === "message_start") {
        const usage = ((event.message ?? {}) as Record<string, unknown>).usage;
        noteUsage(state, usage);
        // One per model call: its prompt is counted here, its output when it ends.
        const started = tokensOf(usage);
        if (started) {
          state.streamedUsage.input += started.input;
          state.streamedUsage.cacheWrite += started.cacheWrite;
          state.streamedUsage.cacheRead += started.cacheRead;
        }
        state.callOutputCounted = 0;
        state.deltaInMessage = false;
        if (state.text) state.pendingBreak = true;
        return false;
      }
      if (event.type === "message_delta") {
        // A call's output count is a running total: add only what's new since the last one.
        const soFar = tokensOf(event.usage)?.output ?? 0;
        state.streamedUsage.output += Math.max(0, soFar - state.callOutputCounted);
        state.callOutputCounted = Math.max(state.callOutputCounted, soFar);
        return false;
      }
      const delta = (event.delta ?? {}) as Record<string, unknown>;
      if (event.type === "content_block_delta" && delta.type === "text_delta" && typeof delta.text === "string") {
        state.deltaInMessage = true;
        appendText(state, delta.text);
        return true;
      }
      return false;
    }
    case "assistant": {
      const message = (ev.message ?? {}) as { content?: Array<Record<string, unknown>>; usage?: unknown };
      noteUsage(state, message.usage);
      let changed = false;
      for (const block of message.content ?? []) {
        if (block.type === "text" && typeof block.text === "string" && !state.deltaInMessage) {
          appendText(state, block.text);
          changed = true;
        }
        if (block.type === "tool_use" && typeof block.name === "string") {
          const input = (block.input ?? {}) as Record<string, unknown>;
          const c = classify(block.name, input, ctx.policy);
          if (block.name.startsWith("mcp__")) state.toolNames.add(block.name);
          const hop: TethrRouteHop = {
            layer: "tool",
            actorTag: c.connector ?? "tethr",
            decision: c.summary,
            reason: "",
            at: now(),
            tool: block.name,
            toolUseId: typeof block.id === "string" ? block.id : undefined,
            status: "running",
          };
          if (["Write", "Edit", "MultiEdit"].includes(block.name) && typeof input.file_path === "string") {
            hop.file = relativeFile(input.file_path, ctx);
          }
          state.hops.push(hop);
          changed = true;
        }
      }
      // A finished message: the next one starts a new paragraph.
      if (state.text) state.pendingBreak = true;
      return changed;
    }
    case "user": {
      const message = (ev.message ?? {}) as { content?: Array<Record<string, unknown>> };
      let changed = false;
      for (const block of message.content ?? []) {
        if (block.type !== "tool_result") continue;
        const content = block.content;
        if (Array.isArray(content)) {
          for (const c of content as Array<Record<string, unknown>>) {
            if (c.type === "tool_reference" && typeof c.tool_name === "string" && c.tool_name.startsWith("mcp__")) {
              state.toolNames.add(c.tool_name);
            }
          }
        }
        const hop = state.hops.find((h) => h.toolUseId && h.toolUseId === block.tool_use_id);
        if (!hop) continue;
        const textOf = Array.isArray(content)
          ? (content as Array<Record<string, unknown>>).map((c) => (typeof c.text === "string" ? c.text : "")).join(" ")
          : String(content ?? "");
        hop.status = block.is_error ? (/Tethr approval gate:/.test(textOf) || /denied/i.test(textOf) ? "blocked" : "failed") : "ok";
        // Tethr's own tools say which file they actually saved (none when they
        // failed; a "(2)" name when one was taken), so the chip shows that file.
        if (hop.status === "ok" && hop.tool?.startsWith("mcp__tethr__")) {
          const saved = SAVED_FILE_RE.exec(textOf.replace(/ (?=\[Saved file: )/g, "\n"));
          if (saved) hop.file = relativeFile(path.join(ctx.policy.workspaceDir, saved[1]), ctx);
        }
        if (hop.status === "blocked") hop.reason = textOf.replace(/^.*?Tethr approval gate:\s*/s, "").slice(0, 300);
        changed = true;
      }
      return changed;
    }
    case "rate_limit_event": {
      state.limitEvents = [...state.limitEvents, ev].slice(-LIMIT_EVENTS_KEPT);
      return false;
    }
    case "result": {
      state.resultText = typeof ev.result === "string" ? ev.result : null;
      state.resultIsError = ev.is_error === true;
      state.usage = tokensOf(ev.usage) ?? state.usage;
      if (!state.text && state.resultText && !state.resultIsError) {
        appendText(state, state.resultText);
        return true;
      }
      return false;
    }
    default:
      return false;
  }
}
