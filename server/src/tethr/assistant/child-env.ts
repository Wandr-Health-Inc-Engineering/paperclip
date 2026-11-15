// What a chat turn's Claude process may see of the server's environment (phase 32).
//
// Core's adapter starts the CLI with the server's whole environment plus the
// turn's own values, so every setting the server holds (Slack, Google Ads, the
// database, webhooks, tunnels, sign-in secrets) used to reach a process that
// reads the web. A value the turn sets wins over the server's, so every setting
// the CLI doesn't need is passed as an empty string: that blanks it for the
// child with no change to core. What the CLI needs is a short list of known-safe
// names (the system's own, the locale, Node's, proxies, and the CLI's own); a
// secret is blanked even when its name is on that list. Pure: it only reads the
// environment it is given.

/** Names that hold a secret by how they end. */
const SECRET_ENDING = /(?:_KEY|_TOKEN|_SECRET|_CREDENTIALS|PASSWORD)$/i;
/** Whole groups of settings that belong to tethr's own connections and sign-in. */
const SECRET_PREFIXES = ["BETTER_AUTH_", "SLACK_", "GOOGLE_ADS_", "TYPESAFE_", "POSTHOG_", "STRIPE_", "MERCURY_", "TETHR_GDRIVE_"] as const;
/** A database address carries its password. */
const SECRET_CONTAINS = /DATABASE_URL/i;

/** The system's own settings, by name: what a process needs to start, find its home and speak the locale. */
const SAFE_NAMES = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LANGUAGE",
  "TZ",
  "TMPDIR",
  "TEMP",
  "TMP",
  "TERM",
  "COLORTERM",
  "NO_COLOR",
  "FORCE_COLOR",
  "PWD",
  "SHLVL",
  "HOSTNAME",
  "COMMAND_MODE",
  // Reaching Anthropic from behind a proxy or a company certificate.
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  // The CLI's own settings that don't start with its prefix.
  "USE_BUILTIN_RIPGREP",
  "MAX_THINKING_TOKENS",
  "MAX_MCP_OUTPUT_TOKENS",
  // Windows.
  "SYSTEMROOT",
  "COMSPEC",
  "PATHEXT",
  "WINDIR",
  "APPDATA",
  "LOCALAPPDATA",
  "USERPROFILE",
]);
/**
 * Whole groups the CLI and the tools it starts read: its own settings, Node's,
 * the locale, the desktop session (macOS keeps a sign-in's keychain reachable
 * through these), and core's own run settings.
 */
const SAFE_PREFIXES = ["CLAUDE_", "ANTHROPIC_", "MCP_", "DISABLE_", "BASH_", "NODE_", "LC_", "XDG_", "__CF_", "XPC_", "PAPERCLIP_"] as const;

/** The CLI's own sign-in token, on a host that signs in that way: only this Mac's login may keep it. */
export const CLAUDE_OAUTH_TOKEN = "CLAUDE_CODE_OAUTH_TOKEN";

/** Should a server setting with this name be kept from a chat turn's Claude process because it holds a secret? */
export function isSecretName(name: string): boolean {
  return SECRET_ENDING.test(name) || SECRET_CONTAINS.test(name) || SECRET_PREFIXES.some((prefix) => name.toUpperCase().startsWith(prefix));
}

/** May a chat turn's Claude process see this server setting? Only a known-safe name that isn't a secret. */
export function childMayKeep(name: string): boolean {
  const upper = name.toUpperCase();
  if (isSecretName(name)) return false;
  return SAFE_NAMES.has(upper) || SAFE_PREFIXES.some((prefix) => upper.startsWith(prefix));
}

const KEEP_SETTING = "TETHR_CHILD_ENV_KEEP";

/** Names an operator chose to pass through (TETHR_CHILD_ENV_KEEP, comma separated, itself only a list of names), e.g. a cloud provider's own sign-in. */
function keptNames(env: NodeJS.ProcessEnv): Set<string> {
  return new Set(
    [
      KEEP_SETTING,
      ...(env[KEEP_SETTING] ?? "")
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean),
    ],
  );
}

/** Every setting the server holds that the child may not see, as an empty value for it. A setting that is already empty isn't listed. */
export function blankedSecrets(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const keep = keptNames(env);
  const blanks: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value && !childMayKeep(name) && !keep.has(name)) blanks[name] = "";
  }
  return blanks;
}
