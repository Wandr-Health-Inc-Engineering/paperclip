// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TethrChatRun, TethrRouteHop } from "@/api/tethr";

const thread = vi.fn(async () => ({ now: "", nodes: {}, events: [], thread: { id: "t1", context: { tokens: 75_000, limit: 150_000, fill: 0.5 }, runsOn: null } }));
vi.mock("@/api/tethr-activity", () => ({
  activityKeys: { thread: (c: string, t: string) => ["tethr", c, "activity", "thread", t] },
  activityApi: { thread },
}));
vi.mock("@/lib/router", () => ({ Link: ({ children }: { children: unknown }) => children }));

const { ChatMapPanel, ChatMapToggle, useChatMap } = await import("./chat-map");

// The live map for one chat: the stations a turn touches, opened from the working pill.

const hop = (tool: string, status: TethrRouteHop["status"], over: Partial<TethrRouteHop> = {}): TethrRouteHop => ({ layer: "tool", actorTag: "tethr", decision: "", reason: "", at: "2026-11-12T15:00:00.000Z", tool, toolUseId: `${tool}-${status}`, status, ...over });
const turn = (id: string, status: string, hops: TethrRouteHop[] = [], over: Partial<TethrChatRun> = {}) =>
  ({ id, threadId: "t1", invocationSource: "chat", sourceKey: null, status, hops, createdAt: "2026-11-12T14:59:00.000Z", outputs: [], requestText: "SECRET-REQUEST", resultText: "SECRET-ANSWER", ...over }) as TethrChatRun;

const STEPS = [
  hop("Read", "ok", { decision: "Reading notes.md" }),
  hop("mcp__claude_ai_Gmail__search_threads", "ok", { actorTag: "Gmail", decision: "Gmail: search threads SECRET-SEARCH" }),
  hop("mcp__claude_ai_Gmail__send_message", "blocked", { actorTag: "Gmail", decision: "Email to jane@x.com", reason: "SECRET-BODY" }),
  hop("WebFetch", "running", { decision: "Opening example.com/secret/path" }),
];

describe("a chat's own map", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = vi.fn();
  const render = async (run: TethrChatRun | null) => {
    if (!root) {
      host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
    }
    await act(async () => {
      root!.render(
        <QueryClientProvider client={client}>
          <ChatMapPanel companyId="c1" threadId="t1" run={run} onClose={onClose} />
        </QueryClientProvider>,
      );
    });
  };
  const nodes = () => [...host.querySelectorAll(".tethr-live-node")].map((b) => b.getAttribute("aria-label"));
  /** Let the panel's read of the chat's session land. */
  const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));

  beforeEach(() => {
    // The panel measures itself; jsdom has no layout.
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 600 });
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
    onClose.mockClear();
    client.clear();
    window.localStorage.clear();
  });

  it("shows what the turn touches as stations, each read aloud with how it stands", async () => {
    await render(turn("r1", "running", STEPS));
    await settle();
    expect(thread).toHaveBeenCalledWith("c1", "t1");
    expect(nodes()).toEqual([
      expect.stringMatching(/^tethr, working for .+, 50% of context$/),
      "Memory, not touched",
      "Files, touched 1 time",
      "The web, in use now",
      "You, not touched",
      "The team, not touched",
      "Skills, not touched",
      "Approvals, stopped here",
      "Gmail, touched 1 time",
    ]);
    const dot = (name: string) => [...host.querySelectorAll(".tethr-live-node")].find((b) => b.getAttribute("aria-label")!.startsWith(name))!.querySelector(".tethr-dot")?.className ?? "";
    expect(dot("The web")).toContain("tethr-dot-live");
    expect(dot("Approvals")).toContain("tethr-dot-bad");
    expect(dot("Files")).toBe("");
    // The ring says how full the chat is, and the header says it in words.
    expect(host.querySelector(".tethr-live-centre-fill")!.getAttribute("stroke-dasharray")).toBe("50 100");
    expect(host.textContent).toContain("50% of context");
    expect(host.querySelector("aside")!.getAttribute("aria-label")).toBe("A map of what this turn touches");
  });

  it("takes the keyboard only where something happens: the pin and close, never a station or a step", async () => {
    await render(turn("r1", "running", STEPS));
    await settle();
    // A station does nothing when chosen, so it's an image, not a button.
    expect(host.querySelectorAll("button.tethr-live-node")).toHaveLength(0);
    expect([...host.querySelectorAll(".tethr-live-node")].every((n) => n.getAttribute("role") === "img")).toBe(true);
    const stops = [...host.querySelectorAll<HTMLElement>("button, a[href], [tabindex]")].filter((el) => el.tabIndex >= 0);
    expect(stops.map((el) => el.getAttribute("aria-label"))).toEqual(["Pin: keep open after the turn ends", "Close the map (Esc)"]);
  });

  it("lists the steps in words, newest first, names only", async () => {
    await render(turn("r1", "running", STEPS));
    expect([...host.querySelectorAll("ol > li")].map((li) => li.querySelector("span.min-w-0")!.textContent)).toEqual([
      "tethr opened example.com",
      "tethr was stopped at the approval gate: Gmail",
      "tethr used Gmail: search threads",
      "tethr read notes.md",
    ]);
    expect(host.innerHTML).not.toMatch(/SECRET|jane@|secret\/path/);
  });

  it("closes when the turn ends, unless it was pinned open", async () => {
    await render(turn("r1", "running", STEPS));
    expect(onClose).not.toHaveBeenCalled();
    await render(turn("r1", "done", STEPS));
    expect(onClose).toHaveBeenCalledTimes(1);
    onClose.mockClear();
    // Pinned: it stays, and this device remembers.
    await render(turn("r2", "running", STEPS));
    const pin = host.querySelector<HTMLButtonElement>('button[aria-label^="Pin"]')!;
    expect(pin.getAttribute("aria-pressed")).toBe("false");
    act(() => pin.click());
    expect(host.querySelector('button[aria-label^="Unpin"]')!.getAttribute("aria-pressed")).toBe("true");
    await render(turn("r2", "done", STEPS));
    expect(onClose).not.toHaveBeenCalled();
    expect(host.textContent).toContain("finished");
    // The close button and Esc still close it.
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Close the map (Esc)"]')!.click());
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("opens from the working pill's button", () => {
    const onToggle = vi.fn();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<ChatMapToggle open={false} onToggle={onToggle} />));
    const button = host.querySelector("button")!;
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(button.getAttribute("aria-label")).toBe("Show the map of this turn");
    act(() => button.click());
    expect(onToggle).toHaveBeenCalledTimes(1);
    act(() => root!.render(<ChatMapToggle open onToggle={onToggle} />));
    expect(host.querySelector("button")!.getAttribute("aria-pressed")).toBe("true");
  });

  it("follows the turn that is running, else the chat's last, and starts closed in another chat", () => {
    const seen: Array<ReturnType<typeof useChatMap>> = [];
    function Probe({ runs, threadId }: { runs: TethrChatRun[]; threadId: string }) {
      seen.push(useChatMap(runs, threadId));
      return null;
    }
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const card = turn("card", "done", [], { sourceKey: "tethr-agent-report" });
    const runs = [turn("old", "done"), turn("now", "running"), card];
    act(() => root!.render(<Probe runs={runs} threadId="t1" />));
    expect(seen.at(-1)!.run!.id).toBe("now");
    expect(seen.at(-1)!.open).toBe(false);
    act(() => seen.at(-1)!.toggle(false));
    expect(seen.at(-1)!.open).toBe(true);
    // With a file open over it, the button brings the map back instead of closing it.
    act(() => seen.at(-1)!.toggle(true));
    expect(seen.at(-1)!.open).toBe(true);
    act(() => seen.at(-1)!.toggle(false));
    expect(seen.at(-1)!.open).toBe(false);
    // Nothing running: the last turn of the conversation, never a card.
    act(() => seen.at(-1)!.toggle(false));
    act(() => root!.render(<Probe runs={[turn("old", "done"), turn("last", "done"), card]} threadId="t1" />));
    expect(seen.at(-1)!.run!.id).toBe("last");
    act(() => root!.render(<Probe runs={[]} threadId="t2" />));
    expect(seen.at(-1)!.open).toBe(false);
    expect(seen.at(-1)!.run).toBeNull();
  });
});
