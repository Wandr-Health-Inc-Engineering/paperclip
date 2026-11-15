// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TethrIntegrations, TethrMe } from "@/api/tethr";

// The Integrations page itself: a read or a save that fails says so in a plain
// line instead of leaving nothing (or quietly undoing the change). The cards
// with files of their own are tested in settings/.

vi.mock("../../context/CompanyContext", () => ({ useCompany: () => ({ selectedCompanyId: "c1" }) }));
vi.mock("../../context/BreadcrumbContext", () => ({ useBreadcrumbs: () => ({ setBreadcrumbs: () => {} }) }));
vi.mock("../../lib/router", () => ({ Link: ({ children }: { children: unknown }) => children }));
// The Health card's one setting goes through this page's save: a stand-in switch is all this test needs of it.
vi.mock("./settings/HealthCard", () => ({
  HealthCard: ({ slackAlerts }: { slackAlerts: { onChange: (on: boolean) => void } }) => (
    <button type="button" onClick={() => slackAlerts.onChange(true)}>
      Post alerts to Slack
    </button>
  ),
}));
for (const [path, name] of [
  ["./settings/AccountsCard", "AccountsCard"],
  ["./settings/ConnectionsCard", "ConnectionsCard"],
  ["./settings/ThinkingCard", "ThinkingCard"],
  ["./settings/CostCard", "CostCard"],
  ["./settings/JevDecisionsCard", "JevDecisionsCard"],
  ["./settings/LearnerCard", "LearnerCard"],
  ["./settings/BackupCard", "BackupCard"],
] as const) {
  vi.doMock(path, () => ({ [name]: () => null }));
}

const integrations: TethrIntegrations = {
  defaultMode: "ask",
  internalAddresses: ["example.test"],
  shell: "off",
  alertsToSlack: false,
  assistant: { engine: "session", model: "sonnet", effort: "auto", jobs: {} },
  team: { newAgents: "ask", maxAgents: 6, monthlyBudgetUsd: 100, autonomy: { actOnReports: false, dailyReview: { enabled: false, time: "08:30", weekdaysOnly: true }, maxSelfTurnsPerDay: 8 } },
  workspace: { dir: "/x/00 Tethr/tethr", inDrive: true },
  connectors: [],
  discoveredAt: null,
};
const admin: TethrMe = {
  member: { id: "ada", name: "Ada Park", title: "Founder", position: "founder", role: "admin", email: null, slackLinked: false },
  role: "admin",
  onTeam: true,
  local: false,
  instanceAdmin: true,
  name: "Ada Park",
  rights: { people: true, slackLink: true, integrations: true, setup: true, pause: true, memory: true, learning: true, team: true, work: true },
};

const readIntegrations = vi.fn(async (): Promise<TethrIntegrations> => integrations);
const updateIntegrations = vi.fn(async (): Promise<TethrIntegrations> => {
  throw new Error("Only an admin can change Integrations.");
});
const memory = vi.fn(async () => {
  throw new Error("Request failed: 500");
});
const throttle = vi.fn(async () => ({ paused: false }));
const setThrottle = vi.fn(async () => {
  throw new Error("Request failed: 502");
});
vi.mock("@/api/tethr", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/tethr")>();
  return {
    ...actual,
    tethrApi: {
      ...actual.tethrApi,
      me: async () => admin,
      status: async () => {
        throw new Error("Request failed: 500");
      },
      integrations: readIntegrations,
      updateIntegrations,
      usage: async () => ({ runsOn: null, brains: null }),
      throttle,
      setThrottle,
      memory,
      overseers: async () => ({ roster: {} }),
    },
  };
});

const { TethrSettings } = await import("./TethrSettings");

describe("the Integrations page", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  beforeEach(() => {
    readIntegrations.mockClear();
    readIntegrations.mockImplementation(async () => integrations);
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
  });
  const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
  const render = async () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    act(() =>
      root!.render(
        <QueryClientProvider client={client}>
          <TethrSettings />
        </QueryClientProvider>,
      ),
    );
    await settle();
  };
  const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label);

  it("says so when Integrations can't be read, instead of loading forever", async () => {
    readIntegrations.mockRejectedValue(new Error("Request failed: 502"));
    await render();
    expect(host.textContent).toBe("Integrations couldn't be read. The page tries again on its own.");
  });

  it("keeps a change that didn't save in view until dismissed", async () => {
    await render();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await act(async () => button("Post alerts to Slack")!.click());
    await settle();
    const alert = host.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("That change didn't save, so it's back as it was. Only an admin can change Integrations.");
    await act(async () => button("Dismiss")!.click());
    await settle();
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("says when a card of its own couldn't read or save, and still shows the rest", async () => {
    await render();
    expect(host.textContent).toContain("Where tethr's memory lives couldn't be read.");
    // The page itself still renders without the classic engine's status; its folded section says so.
    await act(async () => button("Classic engine and infrastructure")!.click());
    expect(host.textContent).toContain("The classic engine's details couldn't be read.");
    const pause = host.querySelector<HTMLButtonElement>('[role="switch"]')!;
    await act(async () => pause.click());
    await settle();
    expect(setThrottle).toHaveBeenCalled();
    expect(host.textContent).toContain("That didn't switch: Request failed: 502");
  });

  it("words the pause switch plainly, with the same switch as the other cards", async () => {
    await render();
    const card = [...host.querySelectorAll("section")].find((s) => s.textContent?.startsWith("Agents active"))!;
    expect(card.textContent).toContain("Switching this off pauses every agent at once: nothing scheduled runs and no message is worked on until they're back on.");
    expect(card.textContent).toContain("An admin can also tell tethr in Slack to pause agents or resume agents.");
    // No plus sign, no quoted commands, no line in capitals.
    expect(card.textContent).not.toMatch(/[+“”"]/);
    expect(card.querySelector(".tethr-eyebrow")).toBeNull();
    const toggle = card.querySelector('[role="switch"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(toggle.getAttribute("data-slot")).toBe("toggle");
    // Off pauses.
    await act(async () => (toggle as HTMLButtonElement).click());
    expect(setThrottle).toHaveBeenLastCalledWith("c1", true);
  });
});
