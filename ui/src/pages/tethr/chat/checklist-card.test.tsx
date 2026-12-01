// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TethrChecklist } from "@/api/tethr";

vi.mock("../../../lib/router", () => ({ Link: ({ children }: { children: unknown }) => children, useNavigate: () => vi.fn() }));
const askAboutChecklist = vi.fn(async (_c: string, _id: string, _message: string) => ({ checklist: {}, routeRunId: "r1", threadId: "t1" }));
const sendChatMessage = vi.fn();
vi.mock("@/api/tethr", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/tethr")>();
  return { ...actual, tethrApi: { ...actual.tethrApi, askAboutChecklist, sendChatMessage } };
});

const { ChecklistCard } = await import("./checklist-card");

// Phase 35: a step can name the page it happens on, and the card opens it.

const list = (steps: TethrChecklist["steps"]): TethrChecklist => ({
  id: "l1",
  threadId: "t1",
  runId: null,
  agentTag: "@paid-ads",
  title: "Fix the final URLs",
  why: null,
  steps,
  status: "open",
  createdAt: "2026-11-17T10:00:00.000Z",
  doneAt: null,
});
const step = (id: string, over: Partial<TethrChecklist["steps"][number]> = {}) => ({ id, do: `Step ${id}`, detail: null, copy: null, done: false, doneAt: null, ...over });

describe("a checklist step's page", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
  });
  const render = (l: TethrChecklist) => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        <QueryClientProvider client={new QueryClient()}>
          <ChecklistCard checklist={l} companyId="c1" />
        </QueryClientProvider>,
      ),
    );
  };
  const opens = () => Array.from(host.querySelectorAll<HTMLAnchorElement>("a")).filter((a) => a.textContent?.includes("Open"));

  it("shows an Open button beside the step's text to paste, in a new tab", () => {
    render(list([step("a", { url: "https://ads.google.com/aw/campaigns", copy: "https://www.travelwithwandr.com/malaria" }), step("b")]));
    const [open] = opens();
    expect(opens()).toHaveLength(1);
    expect(open!.getAttribute("href")).toBe("https://ads.google.com/aw/campaigns");
    expect(open!.getAttribute("target")).toBe("_blank");
    expect(open!.getAttribute("rel")).toBe("noopener noreferrer");
    expect(open!.textContent).toContain("ads.google.com");
    expect(host.textContent).toContain("Copy");
  });

  it("offers nothing for a step without a page, a done step, or an address that isn't plain https", () => {
    render(
      list([
        step("a"),
        step("b", { url: "https://ads.google.com/", done: true, doneAt: "2026-11-17T10:05:00.000Z" }),
        step("c", { url: "javascript:alert(1)" }),
        step("d", { url: "http://ads.google.com/" }),
      ]),
    );
    expect(opens()).toHaveLength(0);
  });
});

// Phase 37 (Mark: "if I hit ask paid agents… it doesn't dismiss the card then I have to hit not now"):
// asking about a checklist closes it, the way a comment closes an approval card.
describe("asking about a checklist", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
    askAboutChecklist.mockClear();
    sendChatMessage.mockClear();
  });
  const render = (l: TethrChecklist) => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        <QueryClientProvider client={new QueryClient()}>
          <ChecklistCard checklist={l} companyId="c1" />
        </QueryClientProvider>,
      ),
    );
  };
  const button = (label: string) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === label)!;

  it("sends the question through the route that closes the card, and says so before you send", async () => {
    render(list([step("a"), step("b")]));
    act(() => button("Ask @paid-ads").click());
    expect(host.textContent).toContain("Closes this checklist");
    const box = host.querySelector("textarea")!;
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      set.call(box, "Can't you remove these yourself?");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(askAboutChecklist).toHaveBeenCalledWith("c1", "l1", "Can't you remove these yourself?");
    expect(sendChatMessage).not.toHaveBeenCalled();
    expect(host.querySelector("textarea")).toBeNull();
  });

  it("folds a checklist closed by a question into a line that says you asked", () => {
    render({ ...list([step("a"), step("b")]), status: "dismissed", askedAt: "2026-12-01T22:30:00.000Z" });
    expect(host.textContent).toContain("You asked @paid-ads");
    expect(host.textContent).not.toContain("Put away");
    expect(button("Ask @paid-ads")).toBeUndefined();
  });
});
