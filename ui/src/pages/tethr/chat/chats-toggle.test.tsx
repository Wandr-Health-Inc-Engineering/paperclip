// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatsToggle } from "./chats-toggle";

// Phase 35 (Mark: "the notification bubble for the sidechats sucks"): the chats
// button carries no count.

describe("the chats button", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
  });

  it("opens and closes the drawer, with no count bubble on it", () => {
    const onToggle = vi.fn();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<ChatsToggle open={false} onToggle={onToggle} />));
    const button = host.querySelector("button")!;
    expect(button.getAttribute("aria-label")).toBe("Show chats");
    expect(button.textContent).toBe("");
    expect(button.querySelectorAll("span")).toHaveLength(0);
    act(() => button.click());
    expect(onToggle).toHaveBeenCalledTimes(1);
    act(() => root!.render(<ChatsToggle open onToggle={onToggle} />));
    expect(host.querySelector("button")!.getAttribute("aria-label")).toBe("Hide chats");
  });
});
