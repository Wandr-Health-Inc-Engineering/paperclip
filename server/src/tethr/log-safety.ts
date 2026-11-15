// What the request log must never keep (phase 34; security audit, low).
//
// On any 4xx or 5xx the request logger writes the request beside the error. It
// used to keep the whole body (a refused "save this key" kept the key; a failed
// hook call kept an email's text) and the cookie header. Now:
// - sign-in headers and cookies are replaced, in the request and the response;
// - a body or a query is kept as its shape: field names, what kind of value
//   each holds and how long, never the values. A field named like a secret
//   isn't described at all;
// - a failed database query keeps its statement and drops the values it ran with,
//   in the error fields and in the request log's own one-line message.
// The address a request was sent to is still logged with its query string: tethr
// puts nothing secret in an address.
//
// Core's logger (middleware/logger.ts) takes REQUEST_LOG_REDACTION as its pino
// `redact` option: one line there, everything else here. This file imports
// nothing, so the logger can load it first.

const REDACTED = "[Redacted]";

/** Request headers that prove who is calling. */
const SECRET_REQUEST_HEADERS = [
  "authorization",
  "proxy-authorization",
  "cookie",
  "x-api-key",
  "x-slack-signature",
  "x-paperclip-signature",
  "x-paperclip-cloud-tenant-token",
  "x-paperclip-dev-server-status-token",
  "x-openclaw-token",
  "x-openclaw-auth",
];

const HEADER_PATHS = [...SECRET_REQUEST_HEADERS.map((name) => `req.headers["${name}"]`), 'res.headers["set-cookie"]'];
/** The keys the logger writes a request's body and query under. */
const SHAPE_ONLY_KEYS = ["reqBody", "reqQuery"];
/** Where an error's own words land: a failed query's words include the values it ran with. */
const ERROR_TEXT_PATHS = ["err.message", "err.stack", "errorContext.message", "errorContext.stack"];
/** A failed query also carries its values as a field of the error. */
const ERROR_VALUE_PATHS = ["err.params"];

const SECRET_FIELD = /(api[-_]?key|token|auth|bearer|secret|passw(or)?d|credential|jwt|private[-_]?key|cookie|connection[-_]?string)/i;
const MAX_DEPTH = 4;
const MAX_FIELDS = 40;
const MAX_LIST_ITEMS = 3;

/** A value as its shape: names, kinds and sizes, never what it says. */
export function shapeOf(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return `[text, ${value.length} characters]`;
  if (typeof value === "number" || typeof value === "boolean") return `[${typeof value}]`;
  if (Array.isArray(value)) {
    if (depth >= MAX_DEPTH) return `[list of ${value.length}]`;
    const shown = value.slice(0, MAX_LIST_ITEMS).map((item) => shapeOf(item, depth + 1));
    return value.length > MAX_LIST_ITEMS ? [...shown, `[and ${value.length - MAX_LIST_ITEMS} more]`] : shown;
  }
  if (typeof value !== "object") return `[${typeof value}]`;
  if (depth >= MAX_DEPTH) return "[object]";
  const fields = Object.entries(value as Record<string, unknown>);
  const shape: Record<string, unknown> = {};
  for (const [name, inner] of fields.slice(0, MAX_FIELDS)) shape[name] = SECRET_FIELD.test(name) ? REDACTED : shapeOf(inner, depth + 1);
  if (fields.length > MAX_FIELDS) shape["[more fields]"] = fields.length - MAX_FIELDS;
  return shape;
}

const QUERY_VALUES = "\nparams: ";

/** A failed query's message is "Failed query: <statement>\nparams: <values>": keep the statement (and a stack's frames), drop the values. */
export function withoutQueryValues(text: string): string {
  const start = text.indexOf(QUERY_VALUES);
  if (start < 0) return text;
  const from = start + QUERY_VALUES.length;
  const frames = text.indexOf("\n    at ", from);
  return `${text.slice(0, from)}${REDACTED}${frames < 0 ? "" : text.slice(frames)}`;
}

/** The request log's one-line message for a failed request: never a failed query's values. */
export function requestErrorMessage(method: string | undefined, url: string | undefined, status: number, errorText: string): string {
  return `${method} ${url} ${status} — ${withoutQueryValues(errorText)}`;
}

function censor(value: unknown, path: string[]): unknown {
  const [top] = path;
  if (top && SHAPE_ONLY_KEYS.includes(top)) return shapeOf(value);
  if (ERROR_TEXT_PATHS.includes(path.join("."))) return typeof value === "string" ? withoutQueryValues(value) : value;
  return REDACTED;
}

/** The request logger's `redact` option. */
export const REQUEST_LOG_REDACTION = { paths: [...HEADER_PATHS, ...SHAPE_ONLY_KEYS, ...ERROR_TEXT_PATHS, ...ERROR_VALUE_PATHS], censor };
