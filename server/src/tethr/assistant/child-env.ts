// What a chat turn's Claude process may see of the server's environment (phase 32).
//
// Core's adapter starts the CLI with the server's whole environment plus the
// turn's own values, so every key tethr holds (Slack, Google Ads, the database,
// sign-in secrets) used to reach a process that reads the web. A value the turn
// sets wins over the server's, so each secret is passed as an empty string:
// that blanks it for the child with no change to core. Pure: it only reads the
// environment it is given.

/** Names that hold a secret by how they end. */
const SECRET_ENDING = /(?:_KEY|_TOKEN|_SECRET|_CREDENTIALS|PASSWORD)$/i;
/** Whole groups of settings that belong to tethr's own connections and sign-in. */
const SECRET_PREFIXES = ["BETTER_AUTH_", "SLACK_", "GOOGLE_ADS_", "TYPESAFE_", "POSTHOG_", "STRIPE_", "MERCURY_", "TETHR_GDRIVE_"] as const;
/** A database address carries its password. */
const SECRET_CONTAINS = /DATABASE_URL/i;

/** The CLI's own sign-in token, on a host that signs in that way: only this Mac's login may keep it. */
export const CLAUDE_OAUTH_TOKEN = "CLAUDE_CODE_OAUTH_TOKEN";

/** Should a server setting with this name be kept from a chat turn's Claude process? */
export function isSecretName(name: string): boolean {
  return SECRET_ENDING.test(name) || SECRET_CONTAINS.test(name) || SECRET_PREFIXES.some((prefix) => name.toUpperCase().startsWith(prefix));
}

/** Names an operator chose to pass through (TETHR_CHILD_ENV_KEEP, comma separated), e.g. a cloud provider's own sign-in. */
function keptNames(env: NodeJS.ProcessEnv): Set<string> {
  return new Set(
    (env.TETHR_CHILD_ENV_KEEP ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean),
  );
}

/** Every secret the server holds, as an empty value for the child. A setting that is already empty isn't listed. */
export function blankedSecrets(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const keep = keptNames(env);
  const blanks: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value && isSecretName(name) && !keep.has(name)) blanks[name] = "";
  }
  return blanks;
}
