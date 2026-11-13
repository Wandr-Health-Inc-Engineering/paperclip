import { afterEach, describe, expect, it, vi } from "vitest";
import { checkedLine, checksToShow, fetchHealth, healthSummary, type TethrHealth, type TethrHealthCheck } from "./tethr-health";

const now = new Date("2026-11-12T18:00:00.000Z");
const check = (key: string, status: TethrHealthCheck["status"]): TethrHealthCheck => ({ key, name: key, status, detail: `${key} sentence.` });
const health = (...checks: TethrHealthCheck[]): TethrHealth => ({
  ok: !checks.some((c) => c.status === "bad"),
  status: checks.some((c) => c.status === "bad") ? "bad" : checks.some((c) => c.status === "warn") ? "warn" : "ok",
  checkedAt: "2026-11-12T17:58:00.000Z",
  checks,
});

describe("the Health card's words", () => {
  it("sums the checks up in one line", () => {
    expect(healthSummary(health(check("a", "ok"), check("b", "ok")))).toBe("All 2 checks are fine.");
    expect(healthSummary(health(check("a", "ok")))).toBe("The one check is fine.");
    expect(healthSummary(health(check("a", "warn"), check("b", "ok")))).toBe("1 needs a look, of 2 checks.");
    expect(healthSummary(health(check("a", "bad"), check("b", "warn"), check("c", "warn"), check("d", "ok")))).toBe("1 is failing and 2 need a look, of 4 checks.");
    expect(healthSummary(health(check("a", "bad"), check("b", "bad")))).toBe("2 are failing, of 2 checks.");
  });

  it("shows only what needs a look, the failing ones first, until asked for all", () => {
    const all = health(check("database", "ok"), check("slack", "warn"), check("drive", "bad"), check("backup", "warn"));
    expect(checksToShow(all, false).map((c) => c.key)).toEqual(["drive", "slack", "backup"]);
    expect(checksToShow(all, true).map((c) => c.key)).toEqual(["database", "slack", "drive", "backup"]);
    expect(checksToShow(health(check("database", "ok")), false)).toEqual([]);
  });

  it("says when it was checked", () => {
    expect(checkedLine(health(check("a", "ok")), now)).toBe("checked 2 minutes ago");
  });
});

describe("reading deep health", () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (status: number, body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })));

  it("takes a 503 with the checks as an answer, not an error", async () => {
    const failing = health(check("drive", "bad"));
    answer(503, failing);
    expect(await fetchHealth()).toEqual(failing);
    answer(200, health(check("drive", "ok")));
    expect((await fetchHealth()).status).toBe("ok");
  });

  it("still fails when the server didn't send the checks", async () => {
    answer(503, { error: "Service unavailable" });
    await expect(fetchHealth()).rejects.toThrow("Service unavailable");
    answer(500, { error: "Internal server error" });
    await expect(fetchHealth()).rejects.toThrow("Internal server error");
  });
});
