import type { Request, RequestHandler } from "express";

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1";
}

function parseHostname(raw: string): string {
  try {
    return new URL(`http://${raw}`).hostname.trim().toLowerCase();
  } catch {
    return raw.trim().toLowerCase();
  }
}

/**
 * Every hostname the request names: its Host header and, when present, the first
 * X-Forwarded-Host. Each must be allowed (tethr security audit C3, 2026-11-11): a page
 * served from a rebound domain (evil.example → 127.0.0.1) could send
 * `X-Forwarded-Host: localhost` itself, and the old guard believed it over Host. A
 * proxy in front sets both, so either way both are checked.
 */
export function requestHostnames(req: Pick<Request, "header">): string[] | null {
  const hostHeader = req.header("host")?.trim();
  if (!hostHeader) return null;
  const names = [parseHostname(hostHeader)];
  const forwardedHost = req.header("x-forwarded-host")?.split(",")[0]?.trim();
  if (forwardedHost) names.push(parseHostname(forwardedHost));
  return names;
}

export function isHostnameAllowed(hostname: string, allowSet: Set<string>): boolean {
  return isLoopbackHostname(hostname) || allowSet.has(hostname);
}

function normalizeAllowedHostnames(values: string[]): string[] {
  const unique = new Set<string>();
  for (const value of values) {
    const trimmed = value.trim().toLowerCase();
    if (!trimmed) continue;
    unique.add(trimmed);
  }
  return Array.from(unique);
}

export function resolvePrivateHostnameAllowSet(opts: { allowedHostnames: string[]; bindHost: string }): Set<string> {
  const configuredAllow = normalizeAllowedHostnames(opts.allowedHostnames);
  const bindHost = opts.bindHost.trim().toLowerCase();
  const allowSet = new Set<string>(configuredAllow);

  if (bindHost && bindHost !== "0.0.0.0") {
    allowSet.add(bindHost);
  }
  allowSet.add("localhost");
  allowSet.add("127.0.0.1");
  allowSet.add("::1");
  return allowSet;
}

function blockedHostnameMessage(hostname: string): string {
  return (
    `Hostname '${hostname}' is not allowed for this Paperclip instance. ` +
    `If you want to allow this hostname, please run pnpm paperclipai allowed-hostname ${hostname}`
  );
}

export function privateHostnameGuard(opts: {
  enabled: boolean;
  allowedHostnames: string[];
  bindHost: string;
}): RequestHandler {
  if (!opts.enabled) {
    return (_req, _res, next) => next();
  }

  const allowSet = resolvePrivateHostnameAllowSet({
    allowedHostnames: opts.allowedHostnames,
    bindHost: opts.bindHost,
  });

  return (req, res, next) => {
    const hostnames = requestHostnames(req);
    const wantsJson = req.path.startsWith("/api") || req.accepts(["json", "html", "text"]) === "json";

    if (!hostnames) {
      const error = "Missing Host header. If you want to allow a hostname, run pnpm paperclipai allowed-hostname <host>.";
      if (wantsJson) {
        res.status(403).json({ error });
      } else {
        res.status(403).type("text/plain").send(error);
      }
      return;
    }

    const blocked = hostnames.find((hostname) => !isHostnameAllowed(hostname, allowSet));
    if (!blocked) {
      next();
      return;
    }

    const error = blockedHostnameMessage(blocked);
    if (wantsJson) {
      res.status(403).json({ error });
    } else {
      res.status(403).type("text/plain").send(error);
    }
  };
}
