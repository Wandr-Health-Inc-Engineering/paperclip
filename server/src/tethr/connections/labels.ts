import { nativeConnectorOf } from "../native-connectors.js";
import { COMPANY_ENTRIES, COMPANY_SERVER_PREFIX, companyEntries } from "./company.js";

// A connection is known by its label, whichever MCP server provides it (phase
// 33). This is the one place that maps a label to its server names and back:
// the gate's policy (classify), the deny rules, and discovery all ask here, so
// a company connection tethr adds itself gets the same class, mode and rules
// as the claude.ai connector of that name.

/** tethr's own MCP server. */
export const TETHR_SERVER = "tethr";
export const TETHR_TOOLS_LABEL = "Tethr tools";
const CLAUDE_AI_PREFIX = "claude_ai_";

/** Who provides a connection: tethr itself, the company (its own key), or the Claude login the turn runs on. */
export type ConnectionProvider = "tethr" | "company" | "login";

export function providerOfServer(server: string): ConnectionProvider {
  if (server === TETHR_SERVER) return "tethr";
  return server.startsWith(COMPANY_SERVER_PREFIX) && COMPANY_ENTRIES.some((entry) => entry.server === server) ? "company" : "login";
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
  return server.startsWith(CLAUDE_AI_PREFIX) ? server.slice(CLAUDE_AI_PREFIX.length).replace(/_/g, " ") : server;
}

/**
 * Every server that provides a label in a turn: the claude.ai connector, and a
 * company entry of that name while it is switched on (with its key unset there
 * is no such server, so nothing about a turn changes).
 */
export function serversOfLabel(label: string, env: NodeJS.ProcessEnv = process.env): string[] {
  if (label === TETHR_TOOLS_LABEL) return [TETHR_SERVER];
  return [claudeAiServer(label), ...companyEntries(env).filter((entry) => entry.label === label).map((entry) => entry.server)];
}

/** "mcp__claude_ai_Gmail__send_message" → its server and tool name, or null when it isn't an MCP tool. */
export function splitMcpTool(tool: string): { server: string; name: string } | null {
  if (!tool.startsWith("mcp__")) return null;
  const rest = tool.slice(5);
  const sep = rest.indexOf("__");
  return sep > 0 ? { server: rest.slice(0, sep), name: rest.slice(sep + 2) } : null;
}
