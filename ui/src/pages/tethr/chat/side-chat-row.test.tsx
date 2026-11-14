// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TethrSideChat } from "@/api/tethr";
import { SideChatRow } from "./side-chat-row";

const chat = (over: Partial<TethrSideChat> = {}): TethrSideChat => ({ threadId: "t1", title: "Compare suppliers", createdAt: "2026-11-13T10:00:00Z", runCount: 2, lastAt: "2026-11-13T10:00:00Z", mine: true, shared: false, ...over });

describe("a side chat in the drawer", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
  });
  const row = (c: TethrSideChat, handlers: { onShare?: (s: boolean) => void; onRemove?: () => void; onOpen?: () => void } = {}) => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<SideChatRow chat={c} active={false} onOpen={handlers.onOpen ?? (() => {})} onShare={handlers.onShare ?? (() => {})} onRemove={handlers.onRemove ?? (() => {})} />));
  };
  const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const press = (el: HTMLElement | null) => act(() => el!.click());

  it("lets its owner share it with the team and take it off the list", () => {
    const onShare = vi.fn();
    const onRemove = vi.fn();
    row(chat(), { onShare, onRemove });
    const share = button("Share Compare suppliers with the team")!;
    expect(share.getAttribute("aria-pressed")).toBe("false");
    press(share);
    expect(onShare).toHaveBeenCalledWith(true);
    press(button("Remove Compare suppliers"));
    expect(onRemove).toHaveBeenCalled();
  });

  it("shows a shared chat as shared, and unshares it on a second press", () => {
    const onShare = vi.fn();
    row(chat({ shared: true }), { onShare });
    expect(host.textContent).toContain("Shared with the team");
    const share = button("Stop sharing Compare suppliers with the team")!;
    expect(share.getAttribute("aria-pressed")).toBe("true");
    press(share);
    expect(onShare).toHaveBeenCalledWith(false);
  });

  it("says whose a chat shared with you is, and offers no way to change it", () => {
    const onOpen = vi.fn();
    row(chat({ mine: false, shared: true, owner: { memberId: "m1", name: "Alec Rivera" } }), { onOpen });
    expect(host.textContent).toContain("Alec Rivera's, shared with the team");
    expect(host.querySelectorAll("button")).toHaveLength(1);
    press(host.querySelector("button"));
    expect(onOpen).toHaveBeenCalled();
  });

  it("marks tethr's own chats, which nobody removes from here", () => {
    row(chat({ title: "Operations", mine: false, system: true }));
    expect(host.textContent).toContain("tethr's own");
    expect(button("Remove Operations")).toBeNull();
  });
});
