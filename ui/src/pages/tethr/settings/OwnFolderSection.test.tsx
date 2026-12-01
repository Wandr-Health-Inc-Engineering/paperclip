// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TethrLoginView, TethrOwnFolderView, TethrUsageView } from "@/api/tethr";

let view: TethrUsageView;
const COMMAND = 'CLAUDE_CONFIG_DIR="/x/logins/claude-tethr" claude auth login';
const TEAM = { checkedAt: "", signedIn: true, email: "tethr@example.test", organization: "Wandr Team", plan: "team", error: null };
const makeOwnFolder = vi.fn(async () => ({ command: COMMAND, note: "Run this in Terminal.", ownFolder: folder() }));
const checkOwnFolder = vi.fn(async () => ({ ownFolder: folder({ status: TEAM }) }));
const readOwnFolderConnectors = vi.fn(async () => ({ ownFolder: folder({ status: TEAM, connectors: { own: null, computer: null, pending: true } }) }));
const switchOwnFolder = vi.fn(async (_c: string, on: boolean) => ({ changed: true, sessionsStartedOver: 3, ownFolder: folder({ status: TEAM, on }) }));
const readUsage = vi.fn(async () => view);
vi.mock("@/api/tethr", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/tethr")>();
  return { ...actual, tethrApi: { ...actual.tethrApi, usage: readUsage, makeOwnFolder, checkOwnFolder, readOwnFolderConnectors, switchOwnFolder } };
});

const { AccountsCard } = await import("./AccountsCard");

function folder(over: Partial<TethrOwnFolderView> = {}): TethrOwnFolderView {
  return {
    made: true,
    on: false,
    since: null,
    status: null,
    computerStatus: { ...TEAM, email: "mark@example.test", organization: "Wandr", plan: "max" },
    command: COMMAND,
    note: "Run this in Terminal. In the browser, pick the organization tethr should use (your Team account). Your own Claude Code stays signed in as it is.",
    connectors: { own: null, computer: null, pending: false },
    ...over,
  };
}
const mac = (ownFolder: TethrOwnFolderView | null): TethrLoginView => ({
  id: "mac",
  label: "This computer's login",
  mac: true,
  status: { checkedAt: "", signedIn: true, email: "mark@example.test", organization: "Wandr", plan: "max", error: null },
  owner: { memberId: "mark", name: "Mark Karam" },
  mine: true,
  canManage: true,
  usedFor: ["Mark's chats"],
  holds: [],
  usage: { windows: null, error: null, readAt: null },
  command: "claude auth login",
  ownFolder,
});
const usage = (ownFolder: TethrOwnFolderView | null): TethrUsageView => ({
  logins: [mac(ownFolder)],
  key: { set: false, spentUsd: 0, limitUsd: 300, resetsAt: new Date(Date.now() + 3_600_000).toISOString(), forChats: false, personCapUsd: 50, mineUsd: 0 },
  onLimit: "ask",
  runsOn: [],
  brains: [],
  byJob: [],
  allOut: null,
  admin: true,
});

describe("give tethr its own sign-in", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  beforeEach(() => {
    for (const fn of [makeOwnFolder, checkOwnFolder, readOwnFolderConnectors, switchOwnFolder]) fn.mockClear();
    readUsage.mockImplementation(async () => view);
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
  });
  const render = async () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root!.render(
        <QueryClientProvider client={client}>
          <AccountsCard companyId="c1" />
        </QueryClientProvider>,
      );
    });
    await settle();
    return host.textContent ?? "";
  };
  const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)));
  const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label);
  const opener = () => [...host.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")].find((b) => b.textContent?.includes("sign-in"))!;

  it("starts as a quiet line on this computer's login, and makes the folder when asked", async () => {
    view = usage(folder({ made: false, command: null }));
    const text = await render();
    expect(text).toContain("Uses your own Claude Code sign-in.");
    expect(text).toContain("Give tethr its own sign-in");
    expect(text).toContain("tethr uses the same Claude sign-in as your own Claude Code");
    // Folded until opened.
    expect(button("Make tethr's folder")).toBeUndefined();
    await act(async () => opener().click());
    const steps = [...host.querySelectorAll('ol[aria-label="Steps"] li')].map((li) => li.textContent);
    expect(steps).toEqual(["1Make tethr's folder", "2Run the sign-in command in Terminal", "3Check it's signed in", "4Check its connectors", "5Switch tethr onto it"]);
    expect(host.querySelector('[aria-current="step"]')!.textContent).toContain("Make tethr's folder");
    await act(async () => button("Make tethr's folder")!.click());
    await settle();
    expect(makeOwnFolder).toHaveBeenCalledWith("c1");
  });

  it("shows the command to run with Copy, then Check", async () => {
    view = usage(folder());
    const text = await render();
    // Open while it's being set up.
    expect(text).toContain("pick the organization tethr should use (your Team account)");
    expect(text).toContain(COMMAND);
    expect(button("Copy")).toBeDefined();
    expect(text).toContain("Not checked yet");
    expect(button("Check connectors")).toBeUndefined();
    expect(button("Switch tethr to its own sign-in")).toBeUndefined();
    const checks = [...host.querySelectorAll("button")].filter((b) => b.textContent === "Check");
    await act(async () => checks[checks.length - 1]!.click());
    await settle();
    expect(checkOwnFolder).toHaveBeenCalledWith("c1");
  });

  it("compares the two sign-ins' connectors side by side, and says what's missing", async () => {
    view = usage(
      folder({
        status: TEAM,
        connectors: {
          own: { readAt: "", error: null, servers: [{ name: "claude.ai Gmail", label: "Gmail", state: "connected", claudeAi: true }] },
          computer: {
            readAt: "",
            error: null,
            servers: [
              { name: "claude.ai Gmail", label: "Gmail", state: "connected", claudeAi: true },
              { name: "claude.ai Mercury", label: "Mercury", state: "connected", claudeAi: true },
              { name: "posthog", label: "PostHog", state: "connected", claudeAi: false },
            ],
          },
          pending: false,
        },
      }),
    );
    const text = await render();
    expect(text).toContain("Signed in: tethr@example.test · Wandr Team · team plan");
    expect(text).toContain("Your own Claude Code");
    expect(text).toContain("tethr's sign-in (Wandr Team)");
    expect(text).toContain("Not on the Wandr Team sign-in yet: Mercury. Connect it on claude.ai while signed in to that organization.");
    expect(text).toContain("Added to your own Claude Code, not to tethr's folder: PostHog.");
    await act(async () => button("Check connectors")!.click());
    await settle();
    expect(readOwnFolderConnectors).toHaveBeenCalledWith("c1");
  });

  it("says a reading is on its way", async () => {
    view = usage(folder({ status: TEAM, connectors: { own: null, computer: null, pending: true } }));
    const text = await render();
    expect(button("Reading connectors…")!.disabled).toBe(true);
    expect(text).toContain("this takes up to a minute");
  });

  it("switches only after an inline confirm that says what starts over and that your own Claude Code isn't touched", async () => {
    const read = { readAt: "", error: null, servers: [] };
    view = usage(folder({ status: TEAM, connectors: { own: read, computer: read, pending: false } }));
    await render();
    await act(async () => button("Switch tethr to its own sign-in")!.click());
    const confirm = host.querySelector('[aria-label="Confirm the switch"]')!;
    expect(confirm.textContent).toContain("Every saved conversation on this computer's login starts over");
    expect(confirm.textContent).toContain("Your own Claude Code isn't touched.");
    expect(switchOwnFolder).not.toHaveBeenCalled();
    await act(async () => button("Not now")!.click());
    expect(host.querySelector('[aria-label="Confirm the switch"]')).toBeNull();
    await act(async () => button("Switch tethr to its own sign-in")!.click());
    await act(async () => button("Switch")!.click());
    await settle();
    expect(switchOwnFolder).toHaveBeenCalledWith("c1", true);
  });

  it("once on, names the account on this computer's login and offers to switch back", async () => {
    view = usage(folder({ status: TEAM, on: true }));
    const text = await render();
    expect(text).toContain("tethr signs in separately (Wandr Team · team plan).");
    expect(text).toContain("tethr's own sign-in");
    await act(async () => opener().click());
    await act(async () => button("Switch back to your own sign-in")!.click());
    expect(host.querySelector('[aria-label="Confirm the switch"]')!.textContent).toContain("tethr's folder stays signed in");
    await act(async () => button("Switch back")!.click());
    await settle();
    expect(switchOwnFolder).toHaveBeenCalledWith("c1", false);
  });

  it("isn't there for a login that isn't this computer's", async () => {
    view = { ...usage(null), logins: [{ ...mac(null), id: "a1", label: "Alec", mac: false }] };
    const text = await render();
    expect(text).not.toContain("own sign-in");
    expect(text).not.toContain("Uses your own Claude Code sign-in.");
  });
});
