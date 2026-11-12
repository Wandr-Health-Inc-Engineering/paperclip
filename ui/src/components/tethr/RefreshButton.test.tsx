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

  const render = (restartAnswerMs?: number) => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<RefreshButton restartAnswerMs={restartAnswerMs} />));
    return host.querySelector("button")!;
  };
  const answerRestart = () => window.dispatchEvent(new CustomEvent("tethr-app", { detail: { restarting: true } }));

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
    // The app answers that it's restarting, as the current launcher does.
    const postMessage = vi.fn(() => answerRestart());
    (window as unknown as { webkit: unknown }).webkit = { messageHandlers: { tethrApp: { postMessage } } };
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    const button = render();
    expect(button.getAttribute("aria-label")).toBe("Reload tethr (⌥-click restarts the server)");

    const optionClick = () => button.dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true }));
    await act(async () => optionClick());
    expect(postMessage).not.toHaveBeenCalled();
    await act(async () => optionClick());
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(postMessage).toHaveBeenCalledWith({ app: "restart" });
    expect(reload).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
    // It keeps spinning: the app's window takes over while tethr restarts.
    expect(button.disabled).toBe(true);
  });

  it("an app that doesn't answer (built before restarts) gets a plain-words note, and the icon works again", async () => {
    Object.defineProperty(navigator, "userAgent", { value: `${realAgent} TethrDesktop/1.0`, configurable: true });
    const postMessage = vi.fn();
    (window as unknown as { webkit: unknown }).webkit = { messageHandlers: { tethrApp: { postMessage } } };
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
    const button = render(20);
    await act(async () => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true }));
      await new Promise((r) => setTimeout(r, 60));
    });
    expect(postMessage).toHaveBeenCalledWith({ app: "restart" });
    expect(alert).toHaveBeenCalledWith(expect.stringContaining("Quit it and open it again"));
    expect(button.disabled).toBe(false);
  });
});
