// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/router", () => ({ Link: ({ children }: { children: unknown }) => children, useNavigate: () => vi.fn() }));

const { TeamLive } = await import("./LiveView");

// The Team page's Live view, on its preview (made-up people and agents; it reads
// and writes nothing): a node's details, and where the keyboard goes when they close.

describe("the live view's details", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  beforeEach(() => {
    // Wide enough for the feed beside the map; jsdom has no layout of its own.
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1200 });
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
    await act(async () => {
      root!.render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <TeamLive companyId="c1" preview onSettings={() => {}} onEditPerson={() => {}} />
        </QueryClientProvider>,
      );
    });
  };
  const node = (name: string) => [...host.querySelectorAll<HTMLButtonElement>("button.tethr-live-node")].find((b) => b.getAttribute("aria-label")!.startsWith(name))!;

  it("hands the keyboard back to the node when its details close, by Close or by Esc", async () => {
    await render();
    const paidAds = node("@paid-ads,");
    paidAds.focus();
    await act(async () => paidAds.click());
    const details = host.querySelector(".tethr-live-details")!;
    expect(details.textContent).toContain("Paid Ads");
    const close = details.querySelector<HTMLButtonElement>('button[aria-label="Close the details"]')!;
    close.focus();
    await act(async () => close.click());
    expect(host.querySelector(".tethr-live-details")).toBeNull();
    expect(document.activeElement).toBe(paidAds);

    await act(async () => paidAds.click());
    host.querySelector<HTMLButtonElement>('.tethr-live-details button[aria-label="Close the details"]')!.focus();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(host.querySelector(".tethr-live-details")).toBeNull();
    expect(document.activeElement).toBe(paidAds);
  });
});
