import { claudeAiServer, labelOfServer } from "../connections/labels.js";

// Phase 36: what `claude mcp list` says about a Claude folder's connectors, as
// names and states only. The CLI prints one line per server (Claude Code
// 2.1.252):
//
//   claude.ai Gmail: https://gmail.mcp.claude.com/mcp - ✔ Connected
//   posthog: https://mcp.posthog.com/mcp (HTTP) - ✔ Connected
//   asana: https://mcp.asana.com/sse (SSE) - ! Needs authentication
//   local: npx -y some-server - ✗ Failed to connect — <why>
//
// or "No MCP servers configured. …" when the folder has none. The address, the
// command and the reason after the dash are never kept: an address can carry a
// key in its query, and a reason can quote anything. Pure: no CLI runs here.

/** How a server answered: connected, waiting for a sign-in, broken, or not in use. */
export type ConnectorState = "connected" | "needs_auth" | "failed" | "off";

export interface ConnectorReading {
  /** The server's name as the CLI shows it ("claude.ai Gmail", "posthog"). */
  name: string;
  /** tethr's connection label for it ("Gmail"; a server added to Claude Code itself keeps its own name). */
  label: string;
  state: ConnectorState;
  /** A claude.ai connector (it comes with the sign-in's organization), not a server added to Claude Code itself. */
  claudeAi: boolean;
}

/** One reading of a folder's connectors. `servers` is null when it couldn't be read (`error` says why). */
export interface ConnectorsReading {
  readAt: string;
  servers: ConnectorReading[] | null;
  error: string | null;
}

const CLAUDE_AI_NAME = "claude.ai ";
/** Where a server's status starts: " - " and then one of the CLI's status marks ("✔ Connected", "- Not configured"). */
const STATUS_START = / - (?=[✔✓✗✘×!⏸⊘-] )/u;
const NAME_MAX = 80;
const SERVERS_MAX = 80;

/** The CLI's status words as a state. Anything it says that isn't one of these counts as failed. */
export function connectorState(status: string): ConnectorState {
  const words = status.split(" — ")[0]!.trim();
  if (/needs authentication/i.test(words)) return "needs_auth";
  if (/not configured|disabled|pending approval|rejected/i.test(words)) return "off";
  if (/failed|error/i.test(words)) return "failed";
  if (/^\W*connected$/i.test(words)) return "connected";
  return "failed";
}

/** tethr's label for a server the CLI names: "claude.ai Google Calendar" is "Google Calendar". */
export function connectorLabel(name: string): string {
  return name.startsWith(CLAUDE_AI_NAME) ? labelOfServer(claudeAiServer(name.slice(CLAUDE_AI_NAME.length).trim())) : labelOfServer(name);
}

/** A name for a line on screen: one line, no control characters, not too long. */
function cleanName(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, "").trim().slice(0, NAME_MAX);
}

/**
 * Read what `claude mcp list` printed: each server's name, label and state.
 * Null when nothing in it reads as the CLI's list (it printed something else).
 */
export function parseMcpList(stdout: string): ConnectorReading[] | null {
  const text = stdout.replace(/\r/g, "");
  if (/No MCP servers configured/i.test(text)) return [];
  const servers: ConnectorReading[] = [];
  const seen = new Set<string>();
  for (const raw of text.split("\n")) {
    // eslint-disable-next-line no-control-regex
    const line = raw.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").trim();
    const colon = line.indexOf(": ");
    if (colon <= 0) continue;
    const rest = line.slice(colon + 2);
    const at = rest.search(STATUS_START);
    if (at < 0) continue;
    const name = cleanName(line.slice(0, colon));
    if (!name || seen.has(name)) continue;
    seen.add(name);
    servers.push({ name, label: connectorLabel(name), state: connectorState(rest.slice(at + 3)), claudeAi: name.startsWith(CLAUDE_AI_NAME) });
    if (servers.length >= SERVERS_MAX) break;
  }
  // The CLI says "No MCP servers configured" when there are none: a list it printed with no line we could read isn't "none".
  return servers.length ? servers : null;
}
