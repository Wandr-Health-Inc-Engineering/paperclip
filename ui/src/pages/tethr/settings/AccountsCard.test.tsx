// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TethrLoginView, TethrUsageView } from "@/api/tethr";

let view: TethrUsageView;
const addLogin = vi.fn(async () => ({ login: { id: "n1", label: "Alec" }, command: 'CLAUDE_CONFIG_DIR="/x/logins/claude-n1" claude auth login' }));
const checkLogin = vi.fn(async () => ({ login: { id: "n1", status: { checkedAt: "", signedIn: true, email: "alec@example.test", organization: null, plan: "team", error: null } }, command: "" }));
const removeLogin = vi.fn(async () => ({ ok: true as const, signOut: 'CLAUDE_CONFIG_DIR="/x/logins/claude-a1" claude auth logout', folder: "/x/logins/claude-a1" }));
const updateBrainSettings = vi.fn(async () => ({ settings: {} }));
const readUsage = vi.fn(async () => view);
vi.mock("@/api/tethr", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/tethr")>();
  const people = async () => ({ people: [{ id: "alec", name: "Alec Rivera", email: null, position: "coo", title: "COO", role: "member", status: "active", slackUserId: null }], positions: [] });
  return { ...actual, tethrApi: { ...actual.tethrApi, usage: readUsage, people, addLogin, checkLogin, removeLogin, updateBrainSettings } };
});

const { AccountsCard } = await import("./AccountsCard");

const soon = () => new Date(Date.now() + 3_600_000).toISOString();
const login = (over: Partial<TethrLoginView> = {}): TethrLoginView => ({
  id: "mac",
  label: "This computer's login",
  mac: true,
  status: { checkedAt: "", signedIn: true, email: "mark@example.test", organization: "Example Co", plan: "max", error: null },
  owner: { memberId: "mark", name: "Mark Karam" },
  mine: true,
  canManage: true,
  usedFor: ["Mark's chats", "Agents"],
  holds: [],
  usage: {
    windows: [
      { label: "Session", usedPercent: 42, resetsAt: soon() },
      { label: "Week", usedPercent: 96, resetsAt: null },
      { label: "Week (Opus)", usedPercent: 5, resetsAt: null },
    ],
    error: null,
    readAt: "",
  },
  command: "claude auth login",
  ...over,
});
const usage = (over: Partial<TethrUsageView> = {}): TethrUsageView => ({
  logins: [login()],
  key: { set: false, spentUsd: 0, limitUsd: 300, resetsAt: soon(), forChats: false, personCapUsd: 50, mineUsd: 0 },
  onLimit: "ask",
  runsOn: [],
  brains: [],
  byJob: [],
  allOut: null,
  admin: true,
  ...over,
});

describe("logins and usage", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  let client: QueryClient;
  beforeEach(() => {
    for (const fn of [addLogin, checkLogin, removeLogin, updateBrainSettings]) fn.mockClear();
    readUsage.mockReset();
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
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root!.render(
        <QueryClientProvider client={client}>
          <AccountsCard companyId="c1" />
        </QueryClientProvider>,
      );
    });
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    return host.textContent ?? "";
  };
  const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)));
  const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label);

  it("shows an admin each login with its sign-in, what runs on it and two meters", async () => {
    view = usage();
    const text = await render();
    expect(text).toContain("logins and usage");
    expect(text).toContain("This computer's login");
    expect(text).toContain("mark@example.test · Example Co · Max plan");
    expect(text).toContain("Runs Mark's chats, Agents.");
    // The session and the week; a model's own week isn't one of the two.
    const meters = [...host.querySelectorAll('[role="meter"]')];
    expect(meters.map((m) => m.getAttribute("aria-label"))).toEqual(["Session limit", "Week limit"]);
    expect(meters.map((m) => m.getAttribute("aria-valuenow"))).toEqual(["42", "96"]);
    expect(text).toMatch(/42% used · resets /);
    // A week at 96% is drawn full.
    expect(meters[1]!.querySelector("span")!.className).toContain("tethr-ring-bad");
    expect(meters[0]!.querySelector("span")!.className).not.toContain("tethr-ring");
    // Nothing set up yet: it says where everything runs, and how to change that.
    expect(text).toContain("Everything runs on this computer's Claude login for now, everyone's chats included.");
    expect(text).toContain("Not set. Add TETHR_COMPANY_API_KEY on the Environment page");
    // This computer's login can be checked, never forgotten.
    expect(button("Check")).toBeDefined();
    expect(button("Forget")).toBeUndefined();
  });

  it("adds a login: a name, then the one command to run, then Check", async () => {
    view = usage();
    await render();
    await act(async () => button("Add a login")!.click());
    const name = host.querySelector("input[placeholder]") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Alec");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // An admin says whose it is: their own unless they pick a person, or the company.
    await settle();
    const whose = host.querySelector('select[aria-label="Whose login it is"]') as HTMLSelectElement;
    expect([...whose.options].map((o) => o.textContent)).toEqual(["Mine", "Alec Rivera", "The company's (nobody's chats run on it; company work can)"]);
    await act(async () => {
      whose.value = "alec";
      whose.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => button("Make its folder")!.click());
    await settle();
    expect(addLogin).toHaveBeenCalledWith("c1", { label: "Alec", memberId: "alec" });
    expect(host.textContent).toContain('CLAUDE_CONFIG_DIR="/x/logins/claude-n1" claude auth login');
    expect(button("Copy")).toBeDefined();
    // The new login's own Check (this computer's login has one too, above it).
    const checks = [...host.querySelectorAll("button")].filter((b) => b.textContent === "Check");
    await act(async () => checks[checks.length - 1]!.click());
    await settle();
    expect(checkLogin).toHaveBeenCalledWith("c1", "n1");
    expect(host.textContent).toContain("Signed in.");
  });

  it("shows a login that is out, and the company key's month against its limit", async () => {
    view = usage({
      logins: [login({ holds: [{ kind: "session", model: null, until: soon() }] }), login({ id: "a1", label: "Alec", mac: false, mine: false, owner: { memberId: "alec", name: "Alec Rivera" }, usedFor: ["Alec's chats"], status: { checkedAt: "", signedIn: false, email: null, organization: null, plan: null, error: null }, usage: { windows: null, error: null, readAt: null }, command: 'CLAUDE_CONFIG_DIR="/x/logins/claude-a1" claude auth login' })],
      key: { set: true, spentUsd: 255, limitUsd: 300, resetsAt: soon(), forChats: true, personCapUsd: 50, mineUsd: 12.5 },
    });
    const text = await render();
    expect(text).toMatch(/Out of usage until .+ \(session limit\)/);
    // A signed-out login shows the command that signs it in.
    expect(text).toContain("Not signed in");
    expect(text).toContain('CLAUDE_CONFIG_DIR="/x/logins/claude-a1" claude auth login');
    expect(text).toContain("Alec Rivera's. Runs Alec's chats.");
    expect(text).toContain("$255 of $300 this month");
    expect(text).toContain("your chats: $12.50 of $50");
    const key = host.querySelector('[aria-label="The company key\'s month"]')!;
    expect(key.getAttribute("aria-valuenow")).toBe("85");
    expect(key.querySelector("span")!.className).toContain("tethr-ring-warn");
    // What happens when one runs out is an admin's setting.
    const switchNext = [...host.querySelectorAll('[role="radio"]')].find((b) => b.textContent === "Switch to the next") as HTMLButtonElement;
    await act(async () => switchNext.click());
    expect(updateBrainSettings).toHaveBeenCalledWith("c1", { onLimit: "switch" });
    // Forgetting asks first, then says how to sign the folder out.
    await act(async () => button("Forget")!.click());
    await act(async () => button("Forget it")!.click());
    await settle();
    expect(removeLogin).toHaveBeenCalledWith("c1", "a1");
    expect(host.textContent).toContain('CLAUDE_CONFIG_DIR="/x/logins/claude-a1" claude auth logout');
  });

  it("shows a member only their own login and the key's totals, with nothing of an admin's to change", async () => {
    view = usage({
      admin: false,
      logins: [login({ id: "a1", label: "Alec", mac: false, owner: { memberId: "alec", name: "Alec Rivera" }, usedFor: ["Alec's chats"] })],
      key: { set: true, spentUsd: 41.2, limitUsd: 300, resetsAt: soon(), forChats: false, personCapUsd: 50, mineUsd: 0 },
      runsOn: null,
      brains: null,
      byJob: null,
    });
    const text = await render();
    expect(text).toContain("your claude login");
    expect(text).toContain("Alec");
    expect(text).toContain("$41.20 of $300 this month");
    expect(text).not.toContain("When one runs out");
    expect(text).not.toContain("Monthly limit");
    expect(text).not.toContain("This week by job");
    // They have their own login already: no second one. They can unlink it.
    expect(button("Link your Claude login")).toBeUndefined();
    expect(button("Unlink")).toBeDefined();
    act(() => root?.unmount());
    host.remove();
    // A member with none is offered to link one.
    view = { ...view, logins: [] };
    await render();
    expect(button("Link your Claude login")).toBeDefined();
  });

  it("keeps a forgotten login's sign-out command through the refresh, until Done, and moves the keyboard with it", async () => {
    const alec = login({ id: "a1", label: "Alec", mac: false, mine: false, owner: { memberId: "alec", name: "Alec Rivera" }, usedFor: [] });
    view = usage({ logins: [login(), alec] });
    await render();
    await act(async () => button("Forget")!.click());
    // The refresh after forgetting no longer lists it.
    view = usage({ logins: [login()] });
    await act(async () => button("Forget it")!.click());
    await settle();
    await settle();
    expect(readUsage.mock.calls.length).toBeGreaterThan(1);
    const notice = [...host.querySelectorAll('[role="status"]')].find((el) => el.textContent?.includes("tethr forgot Alec"))!;
    expect(notice.textContent).toContain('CLAUDE_CONFIG_DIR="/x/logins/claude-a1" claude auth logout');
    // The row it replaced is gone, so the notice holds the keyboard.
    expect(document.activeElement).toBe(notice);
    // Another refresh keeps it.
    await act(async () => client.invalidateQueries());
    await settle();
    expect(host.textContent).toContain("tethr forgot Alec");
    // Done: the notice goes, and the keyboard moves to the next control (Add a login).
    await act(async () => button("Done")!.click());
    expect(host.textContent).not.toContain("tethr forgot Alec");
    expect(document.activeElement).toBe(button("Add a login"));
  });

  it("keeps the last good reading when a refresh fails, and says so; says so plainly when nothing could be read", async () => {
    view = usage();
    await render();
    readUsage.mockRejectedValue(new Error("Request failed: 502"));
    await act(async () => client.invalidateQueries());
    await settle();
    expect(host.textContent).toContain("This computer's login");
    expect(host.textContent).toContain("Couldn't refresh just now. This is what was read just now.");
    act(() => root?.unmount());
    host.remove();
    await render();
    expect(host.textContent).toBe("Claude logins and usage couldn't be read. The page tries again on its own.");
  });
});
