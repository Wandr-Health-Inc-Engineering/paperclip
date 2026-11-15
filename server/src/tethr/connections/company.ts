// Company connections tethr adds to a turn by itself (phase 33): remote MCP
// servers reached with the company's own key, so the company's work doesn't
// ride on one person's claude.ai connector. Each entry is switched on only
// while its key is set in the environment. The key goes into the turn's MCP
// config file (owner-only, removed after the turn) and nowhere else: never the
// model's environment, never its prompt.
//
// Kept free of other tethr code: the label mapping and the gate's policy read it.

export interface CompanyEntry {
  /** The MCP server's name in a turn ("company_stripe"): tool names are mcp__company_stripe__<tool>. */
  server: string;
  /** Its connection label on Integrations: the same one as the claude.ai connector of that name. */
  label: string;
  url: string;
  /** The environment variable that holds its key. */
  keyEnv: string;
}

export const COMPANY_SERVER_PREFIX = "company_";

/** Every company connection tethr knows how to add. */
export const COMPANY_ENTRIES: readonly CompanyEntry[] = [{ server: "company_stripe", label: "Stripe", url: "https://mcp.stripe.com", keyEnv: "STRIPE_AGENT_KEY" }];

const keyOf = (entry: CompanyEntry, env: NodeJS.ProcessEnv): string => (env[entry.keyEnv] ?? "").trim();

/** The company connections that are switched on: their key is set. */
export function companyEntries(env: NodeJS.ProcessEnv = process.env): CompanyEntry[] {
  return COMPANY_ENTRIES.filter((entry) => keyOf(entry, env) !== "");
}

/** The switched-on company connection with this label, if there is one. */
export function companyEntryFor(label: string | null, env: NodeJS.ProcessEnv = process.env): CompanyEntry | null {
  return companyEntries(env).find((entry) => entry.label === label) ?? null;
}

/**
 * The MCP servers to add to a turn's config, each with its key as a bearer
 * header. `allow` says which labels this turn may use at all (a connection
 * that is Off, or an agent that wasn't given it, gets no server).
 */
export function companyMcpServers(allow: (label: string) => boolean, env: NodeJS.ProcessEnv = process.env): Record<string, { type: "http"; url: string; headers: Record<string, string> }> {
  return Object.fromEntries(
    companyEntries(env)
      .filter((entry) => allow(entry.label))
      .map((entry) => [entry.server, { type: "http" as const, url: entry.url, headers: { Authorization: `Bearer ${keyOf(entry, env)}` } }]),
  );
}
