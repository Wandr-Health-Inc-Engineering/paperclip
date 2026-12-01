import { CLAUDE_CODE_CONNECTOR_SERVERS } from "@paperclipai/shared/tethr-activity";
import { nativeConnectorOf } from "../native-connectors.js";
import { COMPANY_ENTRIES, COMPANY_SERVER_PREFIX, companyEntries } from "./company.js";

// A connection is known by its label, whichever MCP server provides it (phase
// 33). This is the one place that maps a label to its server names and back:
// the gate's policy (classify), the deny rules, and discovery all ask here, so
// a company connection tethr adds itself gets the same class, mode and rules
// as the claude.ai connector of that name.
//
// Phase 36: a login's connection can also be a server added to Claude Code
// itself (the `posthog` server PostHog's own setup adds), not only a claude.ai
// connector. Only the names in CLAUDE_CODE_CONNECTOR_SERVERS count; any other
// server in a login's folder stays a stray, never a connection.

/** tethr's own MCP server. */
export const TETHR_SERVER = "tethr";
export const TETHR_TOOLS_LABEL = "Tethr tools";
const CLAUDE_AI_PREFIX = "claude_ai_";
/** How the CLI's startup line names a claude.ai connector: "claude.ai Gmail". */
const CLAUDE_AI_STARTUP_PREFIX = "claude.ai ";

/** The connection a Claude Code server stands for, when it is one tethr knows by name. */
function claudeCodeLabel(server: string): string | null {
  return Object.prototype.hasOwnProperty.call(CLAUDE_CODE_CONNECTOR_SERVERS, server) ? CLAUDE_CODE_CONNECTOR_SERVERS[server]! : null;
}

/** The Claude Code servers tethr takes for this label ("PostHog" → ["posthog"]). */
function claudeCodeServersOf(label: string): string[] {
  return Object.entries(CLAUDE_CODE_CONNECTOR_SERVERS)
    .filter(([, l]) => l === label)
    .map(([server]) => server);
}

/** Who provides a connection: tethr itself, the company (its own key), or the Claude login the turn runs on. */
export type ConnectionProvider = "tethr" | "company" | "login";

export function providerOfServer(server: string): ConnectionProvider {
  if (server === TETHR_SERVER) return "tethr";
  return server.startsWith(COMPANY_SERVER_PREFIX) && COMPANY_ENTRIES.some((entry) => entry.server === server) ? "company" : "login";
}

/** Is this server one of a login's connections: a claude.ai connector, or a Claude Code server tethr knows by name? */
export function isLoginConnectorServer(server: string): boolean {
  return server.startsWith(CLAUDE_AI_PREFIX) || claudeCodeLabel(server) !== null;
}

/** The claude.ai connector's server name for a label ("Google Calendar" → "claude_ai_Google_Calendar"). */
export function claudeAiServer(label: string): string {
  return `${CLAUDE_AI_PREFIX}${label.replace(/ /g, "_")}`;
}

/** The connection label of a tool on this server. `toolName` matters only on tethr's own server (Google Ads' tools are their own connection). */
export function labelOfServer(server: string, toolName = ""): string {
  if (server === TETHR_SERVER) return nativeConnectorOf(toolName) ?? TETHR_TOOLS_LABEL;
  const company = COMPANY_ENTRIES.find((entry) => entry.server === server);
  if (company) return company.label;
  const code = claudeCodeLabel(server);
  if (code) return code;
  return server.startsWith(CLAUDE_AI_PREFIX) ? server.slice(CLAUDE_AI_PREFIX.length).replace(/_/g, " ") : server;
}

/** The servers a login provides a label through: its claude.ai connector and the Claude Code servers tethr knows for it. */
export function loginServersOfLabel(label: string): string[] {
  if (label === TETHR_TOOLS_LABEL) return [];
  return [claudeAiServer(label), ...claudeCodeServersOf(label)];
}

/**
 * Every server that provides a label in a turn: the login's (the claude.ai
 * connector and a Claude Code server tethr knows for it), and a company entry
 * of that name while it is switched on (with its key unset there is no such
 * server, so nothing about a turn changes).
 */
export function serversOfLabel(label: string, env: NodeJS.ProcessEnv = process.env): string[] {
  if (label === TETHR_TOOLS_LABEL) return [TETHR_SERVER];
  return [...loginServersOfLabel(label), ...companyEntries(env).filter((entry) => entry.label === label).map((entry) => entry.server)];
}

/**
 * The connection a server in the CLI's startup line is ("claude.ai Gmail" →
 * "Gmail", "posthog" → "PostHog"), or null: tethr's own server, a company
 * entry (tethr adds those itself) and any server tethr doesn't know.
 */
export function labelOfStartupServer(name: string): string | null {
  if (name.startsWith(CLAUDE_AI_STARTUP_PREFIX)) {
    const label = name.slice(CLAUDE_AI_STARTUP_PREFIX.length).trim();
    return label || null;
  }
  return claudeCodeLabel(name);
}

/** "mcp__claude_ai_Gmail__send_message" → its server and tool name, or null when it isn't an MCP tool. */
export function splitMcpTool(tool: string): { server: string; name: string } | null {
  if (!tool.startsWith("mcp__")) return null;
  const rest = tool.slice(5);
  const sep = rest.indexOf("__");
  return sep > 0 ? { server: rest.slice(0, sep), name: rest.slice(sep + 2) } : null;
}
