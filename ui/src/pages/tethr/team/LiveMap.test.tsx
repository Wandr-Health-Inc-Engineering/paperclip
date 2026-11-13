// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActivityAgent, ActivityNodes } from "@paperclipai/shared/tethr-activity";
import { mapAlt, statesOf, teamModel } from "@/lib/tethr-live-events";
import { layoutMap } from "@/lib/tethr-live-map";
import { teamNodeView } from "./live-nodes";
import { LiveMap } from "./LiveMap";

// The live map as drawn: every node a button with its full name and state, the
// drawing itself with a text alternative, pulses and the lit path as SVG.

const NOW = Date.parse("2026-11-12T15:00:00.000Z");
const agent = (tag: string, over: Partial<ActivityAgent> = {}): ActivityAgent => ({
  tag,
  name: tag.slice(1),
  title: "",
  icon: "target",
  leadTag: null,
  paused: false,
  learner: false,
  state: "idle",
  since: null,
  waitsOn: null,
  why: null,
  schedule: "Mondays 9:00 am",
  nextRunAt: null,
  openTasks: 0,
  ownerId: "sam",
  lastReportAt: null,
  threadId: `thread-${tag}`,
  ...over,
});
const NODES: ActivityNodes = {
  people: [{ id: "sam", name: "Sam Rivera", initials: "SR", title: "Founder", waiting: 2 }],
  tethr: { running: false, since: null, context: { tokens: 60_000, limit: 150_000, fill: 0.4 }, runsOn: null },
  agents: [
    agent("@paid-ads", { state: "working", since: new Date(NOW - 180_000).toISOString() }),
    agent("@keywords", { leadTag: "@paid-ads" }),
    agent("@mailer", { state: "waiting", since: new Date(NOW - 60_000).toISOString(), waitsOn: { kind: "person", id: "sam" } }),
    agent("@numbers", { paused: true }),
  ],
  connections: [{ label: "Google Ads", owner: "@paid-ads", approvedMonthly: 900, planned: 760, spent: null, currency: "USD" }],
};
const layout = layoutMap(teamModel(NODES), { width: 808, height: 630 });

describe("the live map", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  const render = (props: Partial<React.ComponentProps<typeof LiveMap>> = {}) => {
    if (!root) {
      host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
    }
    act(() =>
      root!.render(
        <LiveMap layout={layout} view={teamNodeView(NODES, statesOf(NODES), NOW, true)} pulses={[]} highlight={null} selected={null} onSelect={() => {}} contextFill={0.4} alt={mapAlt(NODES)} {...props} />,
      ),
    );
  };
  const button = (name: string) => [...host.querySelectorAll<HTMLButtonElement>("button.tethr-live-node")].find((b) => b.getAttribute("aria-label")!.startsWith(name))!;

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
  });

  it("makes every node a button with its full name and state, and gives the drawing a text alternative", () => {
    render();
    const labels = [...host.querySelectorAll("button.tethr-live-node")].map((b) => b.getAttribute("aria-label"));
    expect(labels).toEqual([
      "tethr, idle, its chat 40% full",
      "Sam Rivera, Founder, 2 things waiting on them",
      "@paid-ads, working for 3 minutes, waiting on nobody",
      "@mailer, waiting for 1 minute, waiting on Sam Rivera",
      "@numbers, paused, waiting on nobody",
      // A sub-agent has no label on the map: its name leads what is read aloud.
      "keywords, @keywords, idle, waiting on nobody",
      "Google Ads, run by @paid-ads, $760 of $900 this month",
    ]);
    const svg = host.querySelector("svg")!;
    expect(svg.getAttribute("role")).toBe("img");
    expect(svg.getAttribute("aria-label")).toBe("The team as a map: tethr at the centre, 1 person, 4 agents, 1 connection. 1 working, 2 waiting on a person, 0 held.");
    // The words under each node are for the eye; the buttons carry them for a screen reader.
    expect([...host.querySelectorAll(".tethr-live-label")].every((l) => l.getAttribute("aria-hidden") === "true")).toBe(true);
    expect([...host.querySelectorAll(".tethr-live-name")].map((n) => n.textContent)).toEqual(["tethr", "Sam Rivera", "paid-ads", "mailer", "numbers"]);
  });

  it("draws a connection as a pill with its name inside and its figures under it", () => {
    render();
    const port = button("Google Ads");
    expect(port.getAttribute("data-kind")).toBe("port");
    expect(port.querySelector(".tethr-live-port-name")!.textContent).toBe("Google Ads");
    expect(port.querySelector("svg")).not.toBeNull();
    const box = layout.nodes.find((n) => n.id === "connection:Google Ads")!.box!;
    expect([port.style.left, port.style.top, port.style.width, port.style.height]).toEqual([`${box.x}px`, `${box.y}px`, `${box.w}px`, "24px"]);
    // The figures are the only words outside the pill, under it.
    const figures = [...host.querySelectorAll<HTMLElement>(".tethr-live-label")].find((l) => l.textContent === "$760 of $900")!;
    expect(figures.querySelector(".tethr-live-name")).toBeNull();
    expect(parseFloat(figures.style.top)).toBeGreaterThan(box.y + box.h);
  });

  it("draws a sub-agent as a small node of its own: its icon, its dot, its ring when it works, its name on hover and focus", () => {
    const working = { ...NODES, agents: NODES.agents.map((a) => (a.tag === "@keywords" ? { ...a, state: "working" as const, since: new Date(NOW - 5_000).toISOString() } : a)) };
    const onSelect = vi.fn();
    act(() => {
      host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
      root.render(<LiveMap layout={layout} view={teamNodeView(working, statesOf(working), NOW, true)} pulses={[]} highlight={null} selected={null} onSelect={onSelect} contextFill={null} alt="" />);
    });
    const sub = button("keywords");
    expect(sub.getAttribute("data-kind")).toBe("sub");
    expect(sub.querySelector("svg")).not.toBeNull();
    expect(sub.querySelector(".tethr-live-tip")!.textContent).toBe("keywords");
    expect(sub.querySelector(".tethr-dot")!.className).toContain("tethr-dot-live");
    // Both the lead and its sub-agent are working: a ring and an arc each.
    expect(host.querySelectorAll(".tethr-live-arc")).toHaveLength(2);
    // Selectable like any node.
    act(() => sub.click());
    expect(onSelect).toHaveBeenLastCalledWith("agent:@keywords");
    // No gauge is drawn for a chat with no session yet.
    expect(host.querySelector(".tethr-live-centre-fill")).toBeNull();
  });

  it("shows each state: a working ring, the dots, the count beside a person, a dimmed paused agent", () => {
    render();
    // One node is working: one brighter ring and one turning arc.
    expect(host.querySelectorAll(".tethr-live-ring")).toHaveLength(1);
    expect(host.querySelectorAll(".tethr-live-arc")).toHaveLength(1);
    const dotOf = (name: string) => button(name).querySelector(".tethr-dot")?.className ?? "";
    expect(dotOf("@paid-ads")).toContain("tethr-dot-live");
    expect(dotOf("@mailer")).toContain("tethr-dot-warn");
    expect(dotOf("Sam Rivera")).toContain("tethr-dot-warn");
    expect(dotOf("@numbers")).toContain("tethr-dot-paused");
    expect(button("keywords").querySelector(".tethr-dot")).toBeNull();
    expect(button("Sam Rivera").querySelector(".tethr-live-count")!.textContent).toBe("2");
    expect(button("@numbers").getAttribute("data-dim")).toBe("true");
    // Its quiet line: how long it has worked, whom it needs, when it runs.
    expect([...host.querySelectorAll(".tethr-live-sub")].map((s) => s.textContent)).toEqual(["40% of context", "Founder", "3m 00s", "needs Sam", "paused", "$760 of $900"]);
    // How full the chat is, as an arc on the centre's ring.
    expect(host.querySelector(".tethr-live-centre-fill")!.getAttribute("stroke-dasharray")).toBe("40 100");
  });

  it("selects a node on click, and clears it on a second click", () => {
    const onSelect = vi.fn();
    render({ onSelect });
    act(() => button("@paid-ads").click());
    expect(onSelect).toHaveBeenLastCalledWith("agent:@paid-ads");
    render({ onSelect, selected: "agent:@paid-ads" });
    expect(button("@paid-ads").getAttribute("aria-pressed")).toBe("true");
    expect(button("@mailer").getAttribute("aria-pressed")).toBe("false");
    act(() => button("@paid-ads").click());
    expect(onSelect).toHaveBeenLastCalledWith(null);
  });

  it("draws a pulse along its route, and lights a feed row's two nodes and the path between them", () => {
    render({ pulses: [{ key: "p1", from: "tethr", to: "agent:@paid-ads", tone: "working" }] });
    const pulse = host.querySelector(".tethr-live-pulse")!;
    expect(pulse.querySelectorAll("path")).toHaveLength(3);
    expect(pulse.querySelector(".tethr-live-pulse-head")!.getAttribute("d")).toMatch(/^M [\d.]+ [\d.]+ L [\d.]+ [\d.]+$/);
    expect(pulse.querySelector(".tethr-live-pulse-ripple")).not.toBeNull();
    render({ highlight: { from: "agent:@paid-ads", to: "connection:Google Ads" } });
    expect(host.querySelector(".tethr-live-pulse")).toBeNull();
    expect(host.querySelector(".tethr-live-route")!.getAttribute("d")).toMatch(/ Q /);
    expect(button("@paid-ads").getAttribute("data-lit")).toBe("true");
    expect(button("Google Ads").getAttribute("data-lit")).toBe("true");
    expect(button("@mailer").getAttribute("data-lit")).toBeNull();
    // A pulse to something that isn't on the map draws nothing.
    render({ pulses: [{ key: "p2", from: "tethr", to: "station:files", tone: "neutral" }] });
    expect(host.querySelector(".tethr-live-pulse")).toBeNull();
  });
});
