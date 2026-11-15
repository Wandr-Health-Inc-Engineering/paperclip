// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TethrAgentSettings, TethrMe } from "@/api/tethr";

// An agent's settings sheet, opened by the person it answers to (a member): they
// may narrow what it does, and see what only an admin may widen as an admin's,
// instead of trying it and being refused (audit A3: the server refuses it anyway).

const asking = { spend: { mode: "ask" as const, monthlyCapUsd: 900 }, outside: "ask" as const, deletes: "ask" as const };
const settings: TethrAgentSettings = {
  tag: "@paid-ads",
  name: "Paid Ads",
  icon: "target",
  settingsFrom: null,
  canChange: true,
  adminOnly: ["ownerMemberId", "monthlyCapUsd"],
  connectors: ["Google Ads"],
  tools: [{ connector: "Google Ads", company: "auto", own: { mode: "ask", autonomy: asking }, mode: "ask", autonomy: asking, kinds: ["spend", "outside", "deletes"], readsAccount: true }],
  canAdd: ["Gmail"],
  summary: { onItsOwn: [], needsApproval: ["Google Ads"], lookOnly: [] },
  limits: { budgetMonthlyUsd: 20, maxRunsPerDay: 4, spentMonthlyUsd: 3 },
  paused: false,
  owner: { memberId: "noor", name: "Noor Haddad", title: "Head of growth", chosen: true },
  ownerFrom: null,
  people: [
    { id: "ada", name: "Ada Park", title: "Founder" },
    { id: "noor", name: "Noor Haddad", title: "Head of growth" },
  ],
  subTeam: [],
};
const rights = (admin: boolean) => ({ people: admin, slackLink: admin, integrations: admin, setup: admin, pause: admin, memory: admin, learning: admin, team: admin, work: true });
const person = (admin: boolean): TethrMe => ({
  member: { id: admin ? "ada" : "noor", name: admin ? "Ada Park" : "Noor Haddad", title: "", position: "founder", role: admin ? "admin" : "member", email: null, slackLinked: false },
  role: admin ? "admin" : "member",
  onTeam: true,
  local: false,
  instanceAdmin: false,
  name: admin ? "Ada Park" : "Noor Haddad",
  rights: rights(admin),
});

let who: TethrMe;
const updateAgentSettings = vi.fn(async () => ({ tag: "@paid-ads", connectors: ["Google Ads"] }));
vi.mock("@/api/tethr", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/tethr")>();
  return {
    ...actual,
    tethrApi: { ...actual.tethrApi, me: async () => who, agentSettings: async () => settings, learning: async () => ({ learner: { agent: null } }), updateAgentSettings },
  };
});

const { AgentSettingsSheet } = await import("./agent-settings");

describe("an agent's settings sheet, for its own person", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  beforeEach(() => updateAgentSettings.mockClear());
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
  });
  const render = async (admin: boolean) => {
    who = person(admin);
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <AgentSettingsSheet companyId="c1" tag="@paid-ads" onClose={() => {}} />
        </QueryClientProvider>,
      );
    });
    await act(async () => new Promise((r) => setTimeout(r, 0)));
  };
  // The sheet is portaled to the page.
  const sheet = () => document.querySelector('[role="dialog"]')!;
  const pill = (group: string, label: string) => [...sheet().querySelectorAll(`[aria-label="${group}"] button`)].find((b) => b.textContent === label) as HTMLButtonElement;
  const field = (label: string) => sheet().querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  const type = async (input: HTMLInputElement, value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
  };

  it("shows a member what only an admin may widen as an admin's, and lets them narrow", async () => {
    await render(false);
    // Who it answers to: read, not picked.
    expect(sheet().textContent).toContain("Noor Haddad. Only an admin changes who it answers to.");
    expect([...sheet().querySelectorAll("button")].some((b) => b.textContent === "Ada Park")).toBe(false);
    // No new tools.
    expect(sheet().querySelector('select[aria-label="Add a tool"]')).toBeNull();
    expect(sheet().textContent).toContain("Only an admin gives it a new tool.");
    // A wider mode, and a kind on its own, are an admin's; narrower is theirs.
    expect(pill("Google Ads mode", "Automatic").disabled).toBe(true);
    expect(pill("Google Ads mode", "Automatic").title).toBe("Only an admin can let it do more");
    expect(pill("Google Ads mode", "Read only").disabled).toBe(false);
    await act(async () => pill("Google Ads mode", "Read only").click());
    expect(updateAgentSettings).toHaveBeenLastCalledWith("c1", "@paid-ads", { tools: { "Google Ads": { mode: "read" } } });
  });

  it("keeps the approved budget and raising the limits an admin's, and lowering them the member's", async () => {
    settings.tools[0] = { ...settings.tools[0]!, mode: "auto", own: { mode: "auto", autonomy: asking } };
    try {
      await render(false);
      expect(field("Google Ads approved budget").disabled).toBe(true);
      expect(pill("Google Ads outside people", "Automatic").disabled).toBe(true);
      expect(sheet().textContent).toContain("You can lower either; only an admin raises them.");
      await type(field("Monthly budget"), "50");
      expect(updateAgentSettings).not.toHaveBeenCalled();
      expect(field("Monthly budget").value).toBe("20");
      await type(field("Runs"), "2");
      expect(updateAgentSettings).toHaveBeenLastCalledWith("c1", "@paid-ads", { maxRunsPerDay: 2 });
    } finally {
      settings.tools[0] = { ...settings.tools[0]!, mode: "ask", own: { mode: "ask", autonomy: asking } };
    }
  });

  it("gives an admin every control", async () => {
    await render(true);
    expect(sheet().querySelector('select[aria-label="Add a tool"]')).not.toBeNull();
    expect(pill("Google Ads mode", "Automatic").disabled).toBe(false);
    expect([...sheet().querySelectorAll("button")].some((b) => b.textContent === "Ada Park")).toBe(true);
    await type(field("Monthly budget"), "50");
    expect(updateAgentSettings).toHaveBeenLastCalledWith("c1", "@paid-ads", { budgetMonthlyUsd: 50 });
  });
});
