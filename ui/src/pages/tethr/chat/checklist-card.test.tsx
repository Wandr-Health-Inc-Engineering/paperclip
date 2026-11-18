// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TethrChecklist } from "@/api/tethr";

vi.mock("../../../lib/router", () => ({ Link: ({ children }: { children: unknown }) => children, useNavigate: () => vi.fn() }));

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
