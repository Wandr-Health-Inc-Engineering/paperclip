// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityAgent, ActivityEvent, ActivityNodes } from "@paperclipai/shared/tethr-activity";
import { PLAYBACK, teamModel } from "@/lib/tethr-live-events";
import { layoutMap } from "@/lib/tethr-live-map";
import { REPLAY, usePlayback, useReplay } from "./live-hooks";

// The live map's timing: new events play one at a time as pulses, a node's
// pulse lands before it lights, reduced motion plays nothing, and Replay runs
// the last hour and returns to live.

const agent = (tag: string): ActivityAgent => ({
  tag,
  name: tag.slice(1),
  title: "",
  icon: null,
  leadTag: null,
  paused: false,
  learner: false,
  state: "idle",
  since: null,
  waitsOn: null,
  why: null,
  schedule: null,
  nextRunAt: null,
  openTasks: 0,
  ownerId: "sam",
  lastReportAt: null,
  threadId: `thread-${tag}`,
});
const NODES: ActivityNodes = {
  people: [{ id: "sam", name: "Sam Rivera", initials: "SR", title: "Founder", waiting: 0 }],
  tethr: { running: false, since: null, context: null, runsOn: null },
  agents: [agent("@paid-ads"), agent("@mailer")],
  connections: [],
};
const layout = layoutMap(teamModel(NODES), { width: 808, height: 630 });
const START = Date.parse("2026-11-12T15:00:00.000Z");
const event = (id: string, secondsAgo: number, over: Partial<ActivityEvent> = {}): ActivityEvent => ({
  id,
  at: new Date(START - secondsAgo * 1000).toISOString(),
  kind: "turn.started",
  from: "tethr",
  to: "agent:@paid-ads",
  tone: "working",
  text: "@paid-ads started WD-7",
  ...over,
});

describe("the live map's timing", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  let live!: ReturnType<typeof usePlayback>;
  let replay!: ReturnType<typeof useReplay>;

  function Probe({ events, reduced }: { events: ActivityEvent[]; reduced: boolean }) {
    live = usePlayback(events, layout, reduced);
    replay = useReplay(events, NODES, layout, reduced);
    return null;
  }
  const render = (events: ActivityEvent[], reduced = false) => {
    if (!root) {
      host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
    }
    act(() => root!.render(<Probe events={events} reduced={reduced} />));
  };
  const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  const shown = () => live.shown.map((e) => e.id);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
    vi.useRealTimers();
  });

  it("shows what was already there at once, with no pulse", () => {
    render([event("a", 30)]);
    expect(shown()).toEqual(["a"]);
    expect(live.pulses).toEqual([]);
    pass(5000);
    expect(live.pulses).toEqual([]);
  });

  it("plays new events one at a time: a gap, a pulse, then the node lights", () => {
    const first = [event("a", 30)];
    render(first);
    pass(3000);
    const next = [event("c", 0, { to: "agent:@mailer", text: "@mailer started WD-8" }), event("b", 1), ...first];
    render(next);
    // Both wait their turn: not in the feed yet, and their nodes not lit yet.
    expect(shown()).toEqual(["a"]);
    expect([...live.arriving].sort()).toEqual(["agent:@mailer", "agent:@paid-ads"]);
    pass(PLAYBACK.gapMs);
    expect(shown()).toEqual(["b", "a"]);
    expect(live.pulses.map((p) => [p.key, p.from, p.to, !!p.landed])).toEqual([["b", "tethr", "agent:@paid-ads", false]]);
    pass(PLAYBACK.gapMs);
    expect(shown()).toEqual(["c", "b", "a"]);
    expect(live.pulses.map((p) => p.key)).toEqual(["b", "c"]);
    // The first pulse lands: its node may light. The second is still on its way.
    pass(PLAYBACK.travelMs - PLAYBACK.gapMs);
    expect(live.pulses.find((p) => p.key === "b")!.landed).toBe(true);
    expect([...live.arriving]).toEqual(["agent:@mailer"]);
    // A refresh with nothing new changes nothing and interrupts nothing.
    render([...next]);
    pass(PLAYBACK.travelMs + PLAYBACK.rippleMs + 200);
    expect(live.pulses).toEqual([]);
    expect([...live.arriving]).toEqual([]);
    expect(shown()).toEqual(["c", "b", "a"]);
  });

  it("travels nowhere with reduced motion: every refresh simply shows", () => {
    render([event("a", 30)], true);
    pass(3000);
    render([event("b", 0), event("a", 30)], true);
    expect(shown()).toEqual(["b", "a"]);
    expect(live.pulses).toEqual([]);
    expect([...live.arriving]).toEqual([]);
    pass(5000);
    expect(live.pulses).toEqual([]);
  });

  it("replays the last hour from rest, one event at a time, then returns to live", () => {
    const hour = [
      event("ended", 60, { kind: "turn.ended", from: "agent:@paid-ads", to: "agent:@paid-ads", tone: "ok", text: "@paid-ads finished its turn" }),
      event("started", 600),
      event("old", 2 * 60 * 60),
    ];
    render(hour);
    expect(replay.replay).toBeNull();
    act(() => replay.start());
    expect(replay.replay).toMatchObject({ played: 0, total: 2, events: [], at: null });
    expect(replay.replay!.states["agent:@paid-ads"]!.state).toBe("idle");
    pass(REPLAY.gapMs);
    expect(replay.replay).toMatchObject({ played: 1, at: hour[1]!.at });
    expect(replay.replay!.events.map((e) => e.id)).toEqual(["started"]);
    expect(replay.replay!.states["agent:@paid-ads"]!.state).toBe("working");
    expect(replay.replay!.pulses.map((p) => p.to)).toEqual(["agent:@paid-ads"]);
    pass(REPLAY.gapMs);
    expect(replay.replay!.events.map((e) => e.id)).toEqual(["ended", "started"]);
    expect(replay.replay!.states["agent:@paid-ads"]!.state).toBe("idle");
    // The hour is over: a moment, then live again.
    pass(REPLAY.gapMs + REPLAY.holdMs);
    expect(replay.replay).toBeNull();
    // Stopping it by hand does the same at once.
    act(() => replay.start());
    pass(REPLAY.gapMs);
    act(() => replay.stop());
    expect(replay.replay).toBeNull();
  });
});
