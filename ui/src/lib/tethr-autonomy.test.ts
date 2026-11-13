import { describe, expect, it } from "vitest";
import { autonomySummary, capProblem, noBudgetNote, ownerLine, spendLine } from "./tethr-autonomy";

const ASK = { spend: { mode: "ask" as const, monthlyCapUsd: null }, outside: "ask" as const, deletes: "ask" as const };

describe("a connector's autonomy, in words", () => {
  it("sums up only the kinds the connector can do", () => {
    expect(autonomySummary(["spend"], ASK)).toBe("Changes run on their own · spending asks");
    expect(autonomySummary(["spend", "outside", "deletes"], { spend: { mode: "auto", monthlyCapUsd: 1500 }, outside: "auto", deletes: "ask" })).toBe(
      "Changes run on their own · spending on its own up to $1,500/mo · outside people on their own · deletes ask",
    );
    expect(autonomySummary([], ASK)).toBe("Changes run on their own");
  });

  it("checks a cap before it's saved", () => {
    expect(capProblem(null)).toBeNull();
    expect(capProblem(500)).toBeNull();
    expect(capProblem(0)).toMatch(/at least \$1/);
    expect(capProblem(Number.NaN)).toMatch(/at least \$1/);
  });

  it("says where spending stands against the approved budget", () => {
    const ads = { label: "Google Ads", cap: 1000, planned: { amount: 760, currency: "USD" }, plannedError: null, spentThisMonth: 0, recent: [] };
    expect(spendLine(ads)).toBe("Approved budget: $1,000 a month. The account is planned at $760 a month.");
    expect(spendLine({ ...ads, capSetBy: { by: "Sam Rivera", at: "2026-11-10T21:35:00Z" } })).toBe("Approved budget: $1,000 a month, set by Sam Rivera. The account is planned at $760 a month.");
    expect(spendLine({ label: "Shop", cap: 200, planned: null, plannedError: null, spentThisMonth: 80, recent: [] })).toBe("Approved budget: $200 a month. Spent through tethr this month: $80.");
  });

  it("says when no budget is approved, with what the account plans anyway", () => {
    const none = { label: "Google Ads", cap: null, planned: { amount: 912, currency: "USD" }, plannedError: null, spentThisMonth: 0, recent: [] };
    expect(noBudgetNote(none)).toBe("No approved budget. The account is planned at $912 a month.");
    expect(spendLine({ ...none, planned: null, plannedError: "timed out" })).toBe("No approved budget. tethr couldn't read the account (timed out).");
    expect(spendLine({ label: "Shop", cap: null, planned: null, plannedError: null, spentThisMonth: 80, recent: [] })).toBe("No approved budget. Spent through tethr this month: $80.");
    expect(noBudgetNote({ ...none, cap: 1200 })).toBeNull();
    expect(noBudgetNote(undefined)).toBeNull();
  });

  it("says who owns a connection", () => {
    expect(ownerLine("Google Ads", { tag: "@paid-ads", explicit: true })).toBe("@paid-ads owns Google Ads. A change there by tethr or another agent asks first.");
    expect(ownerLine("Google Ads", { tag: "@paid-ads", explicit: false })).toBe(
      "@paid-ads runs Google Ads: it's the only agent that can change it. A change there by tethr or another agent asks first.",
    );
    expect(ownerLine("Google Ads", null)).toBeNull();
  });
});
