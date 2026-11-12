import type { Request, RequestHandler } from "express";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const DEFAULT_DEV_ORIGINS = [
  "http://localhost:3100",
  "http://127.0.0.1:3100",
];

function parseOrigin(value: string | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}`.toLowerCase();
  } catch {
    return null;
  }
}

function trustedOriginsForRequest(req: Request) {
  const origins = new Set(DEFAULT_DEV_ORIGINS.map((value) => value.toLowerCase()));
  const forwardedHost = req.header("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwardedHost || req.header("host")?.trim();
  if (host) {
    origins.add(`http://${host}`.toLowerCase());
    origins.add(`https://${host}`.toLowerCase());
  }
  // Behind some reverse proxies the Host / X-Forwarded-Host header may
  // not match the public URL (for example when TLS terminates at the
  // edge and the inbound Host is an internal service name). Trust the
  // explicitly-configured PAPERCLIP_PUBLIC_URL when it's set.
  const publicUrl = parseOrigin(process.env.PAPERCLIP_PUBLIC_URL?.trim());
  if (publicUrl) origins.add(publicUrl);
  return origins;
}

function isTrustedBoardMutationRequest(req: Request) {
  const allowedOrigins = trustedOriginsForRequest(req);
  const origin = parseOrigin(req.header("origin"));
  if (origin && allowedOrigins.has(origin)) return true;

  const refererOrigin = parseOrigin(req.header("referer"));
  if (refererOrigin && allowedOrigins.has(refererOrigin)) return true;

  return false;
}

export function isCrossSiteLocalRequest(req: Request): boolean {
  if (req.header("sec-fetch-site")?.trim().toLowerCase() === "cross-site") return true;
  const rawOrigin = req.header("origin");
  if (rawOrigin === undefined) return false;
  const origin = parseOrigin(rawOrigin);
  return !origin || !trustedOriginsForRequest(req).has(origin);
}

export function boardMutationGuard(): RequestHandler {
  return (req, res, next) => {
    if (SAFE_METHODS.has(req.method.toUpperCase())) {
      next();
      return;
    }

    if (req.actor.type !== "board") {
      next();
      return;
    }

    // Board bearer keys are not browser-session requests: origin/referer can be absent.
    if (req.actor.source === "board_key") {
      next();
      return;
    }

    // Local-trusted mode: every loopback request is the instance admin, so a page on
    // another site could change things with a body-less or form POST (tethr security
    // audit C3/M4, 2026-11-11). Native clients (the CLI, hooks, the iOS app) send no
    // Origin and no Sec-Fetch-Site, so they pass; a browser's cross-site request,
    // or one whose Origin isn't this server, doesn't.
    if (req.actor.source === "local_implicit") {
      if (isCrossSiteLocalRequest(req)) {
        res.status(403).json({ error: "Board mutation requires trusted browser origin" });
        return;
      }
      next();
      return;
    }

    if (!isTrustedBoardMutationRequest(req)) {
      res.status(403).json({ error: "Board mutation requires trusted browser origin" });
      return;
    }

    next();
  };
}
