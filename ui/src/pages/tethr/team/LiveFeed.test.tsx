// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActivityEvent } from "@paperclipai/shared/tethr-activity";

vi.mock("@/lib/router", () => ({
  Link: ({ to, children, ...rest }: { to: string; children: unknown }) => (
    <a href={to} {...rest}>
      {children as never}
    </a>
  ),
}));

const { LiveFeed } = await import("./LiveFeed");

// The live map's feed: three figures, then what just happened in plain words.

const event = (id: string, over: Partial<ActivityEvent> = {}): ActivityEvent => ({
  id,
  at: "2026-11-12T15:00:00.000Z",
  kind: "turn.started",
  from: "tethr",
  to: "agent:@paid-ads",
  tone: "working",
  text: "@paid-ads started WD-7",
  ...over,
});
const step = (id: string) => event(id, { kind: "step", from: "tethr", to: "station:files", runId: "r1", tone: "neutral", text: "tethr read notes.md" });

describe("the live map's feed", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  const render = (props: Partial<React.ComponentProps<typeof LiveFeed>> & { events: ActivityEvent[] }) => {
    if (!root) {
      host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
    }
    act(() => root!.render(<LiveFeed names={["tethr", "@paid-ads", "Sam Rivera"]} {...props} />));
  };
  const rows = () => [...host.querySelectorAll("ol > li")];

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
  });

  it("shows the three figures and the rows, newest first, with names in medium weight", () => {
    render({
      figures: { working: 2, needsYou: 1, held: 0 },
      events: [event("b", { kind: "card.made", from: "agent:@paid-ads", to: "person:sam", tone: "waiting", text: "@paid-ads asked Sam Rivera to approve spending in Google Ads" }), event("a")],
    });
    expect([...host.querySelectorAll("dl > div")].map((cell) => cell.textContent)).toEqual(["2Working", "1Needs you", "0Held"]);
    expect(rows().map((r) => r.querySelector("span.min-w-0")!.textContent)).toEqual(["@paid-ads asked Sam Rivera to approve spending in Google Ads", "@paid-ads started WD-7"]);
    expect([...rows()[0]!.querySelectorAll("span.font-medium")].map((s) => s.textContent)).toEqual(["@paid-ads", "Sam Rivera"]);
    // Each row carries its time and one status dot; the dot holds still.
    expect(rows()[0]!.querySelector("time")!.getAttribute("datetime")).toBe("2026-11-12T15:00:00.000Z");
    expect(rows()[0]!.querySelectorAll(".tethr-dot")).toHaveLength(1);
    expect(rows()[0]!.querySelector(".tethr-dot")!.className).toContain("tethr-dot-warn");
    expect(rows()[1]!.querySelector(".tethr-dot")!.className).toContain("animate-none");
  });

  it("is a live region that announces new rows politely", () => {
    render({ events: [event("a")] });
    const log = host.querySelector("ol")!;
    expect(log.getAttribute("role")).toBe("log");
    expect(log.getAttribute("aria-live")).toBe("polite");
    expect(host.querySelector("section")!.getAttribute("aria-label")).toBe("What just happened");
    // No figures asked for (a chat's own map): none shown.
    expect(host.querySelector("dl")).toBeNull();
    // A new event is a new row on top, and the old one stays where it was.
    const before = rows()[0];
    render({ events: [event("b", { text: "@paid-ads finished its turn" }), event("a")] });
    expect(rows()).toHaveLength(2);
    expect(rows()[1]).toBe(before);
    expect(rows()[0]!.className).toContain("tethr-live-row");
  });

  it("tells a run of the same step once, with how many more", () => {
    render({ events: [step("s3"), step("s2"), step("s1"), event("a")] });
    expect(rows()).toHaveLength(2);
    expect(rows()[0]!.textContent).toContain("tethr read notes.md");
    expect(rows()[0]!.textContent).toContain("and 2 more");
    expect(rows()[1]!.textContent).not.toContain("more");
  });

  it("shows sixteen rows at most", () => {
    render({ events: Array.from({ length: 30 }, (_v, i) => event(`e${i}`)) });
    expect(rows()).toHaveLength(16);
    render({ events: Array.from({ length: 30 }, (_v, i) => event(`e${i}`)), max: 5 });
    expect(rows()).toHaveLength(5);
  });

  it("lights a row's path on hover and focus, and lets go when the pointer leaves", () => {
    const onHover = vi.fn();
    const first = event("b", { text: "@paid-ads finished its turn" });
    render({ events: [first, event("a")], onHover });
    const line = rows()[0]!.firstElementChild as HTMLElement;
    act(() => {
      line.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(onHover).toHaveBeenLastCalledWith(first);
    act(() => line.focus());
    expect(onHover).toHaveBeenLastCalledWith(first);
    act(() => line.blur());
    expect(onHover).toHaveBeenLastCalledWith(null);
    // A row that leads nowhere can still be focused from the keyboard.
    expect(line.tagName).toBe("DIV");
    expect(line.getAttribute("tabindex")).toBe("0");
  });

  it("links a row to the thing it is about", () => {
    render({ events: [event("b", { cardId: "card-9" }), event("a")], hrefOf: (e) => (e.cardId ? `/queue/${e.cardId}` : null) });
    const [card, plain] = rows().map((r) => r.firstElementChild as HTMLElement);
    expect(card!.tagName).toBe("A");
    expect(card!.getAttribute("href")).toBe("/queue/card-9");
    expect(plain!.tagName).toBe("DIV");
  });

  it("says so when nothing has happened", () => {
    render({ events: [] });
    expect(host.querySelector("ol")).toBeNull();
    expect(host.textContent).toContain("Nothing has happened yet.");
    render({ events: [], empty: "Replaying the last hour…" });
    expect(host.textContent).toContain("Replaying the last hour…");
  });
});
