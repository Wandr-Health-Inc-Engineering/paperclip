import { describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { privateHostnameGuard } from "../middleware/private-hostname-guard.js";

const unknownHostname = "blocked-host.invalid";

function createApp(opts: { enabled: boolean; allowedHostnames?: string[]; bindHost?: string }) {
  const app = express();
  app.use(
    privateHostnameGuard({
      enabled: opts.enabled,
      allowedHostnames: opts.allowedHostnames ?? [],
      bindHost: opts.bindHost ?? "0.0.0.0",
    }),
  );
  app.get("/api/health", (_req, res) => {
    res.status(200).json({ status: "ok" });
  });
  app.get("/dashboard", (_req, res) => {
    res.status(200).send("ok");
  });
  return app;
}

describe("privateHostnameGuard", () => {
  it("allows requests when disabled", async () => {
    const app = createApp({ enabled: false });
    const res = await request(app).get("/api/health").set("Host", "dotta-macbook-pro:3100");
    expect(res.status).toBe(200);
  });

  it("allows loopback hostnames", async () => {
    const app = createApp({ enabled: true });
    const res = await request(app).get("/api/health").set("Host", "localhost:3100");
    expect(res.status).toBe(200);
  });

  it("allows explicitly configured hostnames", async () => {
    const app = createApp({ enabled: true, allowedHostnames: ["dotta-macbook-pro"] });
    const res = await request(app).get("/api/health").set("Host", "dotta-macbook-pro:3100");
    expect(res.status).toBe(200);
  });

  it("checks Host even when X-Forwarded-Host names an allowed host (DNS rebinding, tethr audit C3)", async () => {
    const app = createApp({ enabled: true });
    const rebound = await request(app).get("/api/health").set("Host", "evil.example:3100").set("X-Forwarded-Host", "localhost");
    expect(rebound.status).toBe(403);
    const forged = await request(app).get("/api/health").set("Host", "localhost:3100").set("X-Forwarded-Host", "evil.example");
    expect(forged.status).toBe(403);
    const proxied = await request(app).get("/api/health").set("Host", "127.0.0.1:3100").set("X-Forwarded-Host", "localhost:3100");
    expect(proxied.status).toBe(200);
  });

  it("blocks unknown hostnames with remediation command", async () => {
    const app = createApp({ enabled: true, allowedHostnames: ["some-other-host"] });
    const res = await request(app).get("/api/health").set("Host", `${unknownHostname}:3100`);
    expect(res.status).toBe(403);
    expect(res.body?.error).toContain(`please run pnpm paperclipai allowed-hostname ${unknownHostname}`);
  });

  it("blocks unknown hostnames on page routes with plain-text remediation command", async () => {
    const middleware = privateHostnameGuard({
      enabled: true,
      allowedHostnames: ["some-other-host"],
      bindHost: "0.0.0.0",
    });
    const req = {
      path: "/dashboard",
      header: (name: string) => (name.toLowerCase() === "host" ? `${unknownHostname}:3100` : undefined),
      accepts: () => "html",
    } as any;
    const res = {
      status: vi.fn().mockReturnThis(),
      type: vi.fn().mockReturnThis(),
      send: vi.fn(),
      json: vi.fn(),
    } as any;
    const next = vi.fn();

    middleware(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.send).toHaveBeenCalledWith(
      expect.stringContaining(`please run pnpm paperclipai allowed-hostname ${unknownHostname}`),
    );
  }, 20_000);
});

describe("live-events socket upgrade check (tethr audit C3)", () => {
  it("refuses a rebound Host or another site's Origin; lets native clients through", async () => {
    const { upgradeAllowed } = await import("../realtime/live-events-ws.js");
    const { resolvePrivateHostnameAllowSet } = await import("../middleware/private-hostname-guard.js");
    const allow = resolvePrivateHostnameAllowSet({ allowedHostnames: [], bindHost: "127.0.0.1" });
    const req = (headers: Record<string, string>) => ({ headers });
    expect(upgradeAllowed(req({ host: "127.0.0.1:3100" }), allow)).toBe(true);
    expect(upgradeAllowed(req({ host: "127.0.0.1:3100", origin: "http://127.0.0.1:3100" }), allow)).toBe(true);
    expect(upgradeAllowed(req({ host: "evil.example:3100", origin: "http://evil.example:3100" }), allow)).toBe(false);
    expect(upgradeAllowed(req({ host: "127.0.0.1:3100", origin: "https://evil.example" }), allow)).toBe(false);
    expect(upgradeAllowed(req({ host: "evil.example:3100", "x-forwarded-host": "localhost" }), allow)).toBe(false);
    expect(upgradeAllowed(req({ host: "evil.example:3100" }), null)).toBe(true);
  });
});
