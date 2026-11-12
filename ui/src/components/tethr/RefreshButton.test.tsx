// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RefreshButton } from "./RefreshButton";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Mark, 2026-11-11: "a refresh button… that refreshes the server, icons, etc".
describe("the refresh icon beside the version", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  const reload = vi.fn();
  const realLocation = window.location;
  const realAgent = navigator.userAgent;

  const render = () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<RefreshButton />));
    return host.querySelector("button")!;
  };

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    Object.defineProperty(window, "location", { value: realLocation, configurable: true });
    Object.defineProperty(navigator, "userAgent", { value: realAgent, configurable: true });
    delete (window as unknown as { webkit?: unknown }).webkit;
    vi.restoreAllMocks();
    reload.mockReset();
  });

  it("reloads tethr on a click", async () => {
    Object.defineProperty(window, "location", { value: { ...realLocation, reload }, configurable: true });
    const button = render();
    expect(button.getAttribute("aria-label")).toBe("Reload tethr");
    await act(async () => button.click());
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("in the desktop app, Option-click restarts the server after a confirm; a plain click still reloads", async () => {
    Object.defineProperty(window, "location", { value: { ...realLocation, reload }, configurable: true });
    Object.defineProperty(navigator, "userAgent", { value: `${realAgent} TethrDesktop/1.0`, configurable: true });
    const postMessage = vi.fn();
    (window as unknown as { webkit: unknown }).webkit = { messageHandlers: { tethrApp: { postMessage } } };
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    const button = render();
    expect(button.getAttribute("aria-label")).toBe("Reload tethr (⌥-click restarts the server)");

    const optionClick = () => button.dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true }));
    await act(async () => optionClick());
    expect(postMessage).not.toHaveBeenCalled();
    await act(async () => optionClick());
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(postMessage).toHaveBeenCalledWith({ app: "restart" });
    expect(reload).not.toHaveBeenCalled();
  });
});
