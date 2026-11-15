// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TethrHealth, TethrHealthCheck } from "@/lib/tethr-health";

const ok = (key: string, name: string): TethrHealthCheck => ({ key, name, status: "ok", detail: `${name} is fine.` });
const fine: TethrHealth = {
  ok: true,
  status: "ok",
  checkedAt: new Date(Date.now() - 2 * 60 * 1000).toISOString(),
  checks: [ok("database", "Database"), ok("claude_cli", "Claude CLI"), ok("slack", "Slack")],
};
const troubled: TethrHealth = {
  ...fine,
  ok: false,
  status: "bad",
  checks: [
    ok("database", "Database"),
    { key: "backup", name: "Backups", status: "warn", detail: "The last backup was 12 minutes ago, but backups stay on this computer." },
    { key: "slack", name: "Slack", status: "bad", detail: "The connection to Slack is down, so tethr can't hear messages sent there." },
  ],
};

const fetchHealth = vi.fn(async (): Promise<TethrHealth> => fine);
vi.mock("@/lib/tethr-health", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tethr-health")>();
  return { ...actual, fetchHealth };
});

const { HealthCard } = await import("./HealthCard");
type SlackAlerts = Parameters<typeof HealthCard>[0]["slackAlerts"];

describe("the Health card", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
    vi.clearAllMocks();
  });
  const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
  const render = async (slackAlerts?: SlackAlerts) => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    act(() =>
      root!.render(
        <QueryClientProvider client={client}>
          <HealthCard slackAlerts={slackAlerts} />
        </QueryClientProvider>,
      ),
    );
    await settle();
  };
  const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label);
  const rows = () => [...host.querySelectorAll("li")].map((li) => li.textContent);
  const dot = (el: Element) => el.querySelector(".tethr-dot")!.className;

  it("is one line when nothing is wrong, and lists every check when asked", async () => {
    await render();
    expect(host.textContent).toContain("All 3 checks are fine.");
    expect(host.textContent).toContain("checked 2 minutes ago");
    expect(rows()).toEqual([]);
    expect(dot(host)).toContain("tethr-dot-ok");
    await act(async () => button("Show all 3")!.click());
    expect(rows()).toEqual(["Database · Database is fine.", "Claude CLI · Claude CLI is fine.", "Slack · Slack is fine."]);
    await act(async () => button("Show less")!.click());
    expect(rows()).toEqual([]);
  });

  it("shows what is failing first, then what needs a look, each with its sentence and its dot", async () => {
    fetchHealth.mockResolvedValueOnce(troubled);
    await render();
    expect(host.textContent).toContain("1 is failing and 1 needs a look, of 3 checks.");
    expect(dot(host)).toContain("tethr-dot-bad");
    expect(rows()).toEqual([
      "Slack · The connection to Slack is down, so tethr can't hear messages sent there.",
      "Backups · The last backup was 12 minutes ago, but backups stay on this computer.",
    ]);
    const [slack, backups] = [...host.querySelectorAll("li")];
    expect(dot(slack!)).toContain("tethr-dot-bad");
    expect(dot(backups!)).toContain("tethr-dot-warn");
  });

  it("checks again on demand", async () => {
    fetchHealth.mockResolvedValueOnce(troubled);
    await render();
    await act(async () => button("Check again")!.click());
    await settle();
    expect(fetchHealth).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("All 3 checks are fine.");
  });

  it("keeps alerts off Slack until an admin switches it on; anyone else only reads it", async () => {
    const onChange = vi.fn();
    await render({ on: false, locked: false, onChange });
    expect(host.textContent).toContain("Off: alerts ring the bell for the admins only. Nothing is posted to Slack.");
    const toggle = host.querySelector('[role="switch"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await act(async () => (toggle as HTMLButtonElement).click());
    expect(onChange).toHaveBeenCalledWith(true);
    act(() => root?.unmount());
    host.remove();
    await render({ on: true, locked: true, onChange });
    expect(host.textContent).toContain("On: alerts also post in tethr's Slack channel");
    expect(host.querySelector('[role="switch"]')).toBeNull();
  });

  it("keeps the last reading when checking again fails, and says so", async () => {
    await render();
    fetchHealth.mockRejectedValueOnce(new Error("Request failed: 502"));
    await act(async () => button("Check again")!.click());
    await settle();
    expect(host.textContent).toContain("All 3 checks are fine.");
    expect(host.textContent).toContain("Couldn't check again just now. This is the last reading.");
  });

  it("says so plainly when health can't be read at all", async () => {
    fetchHealth.mockRejectedValueOnce(new Error("Request failed: 502"));
    await render();
    expect(host.textContent).toContain("tethr's health couldn't be read. The server may be restarting.");
    expect(host.querySelectorAll("button")).toHaveLength(0);
  });
});
