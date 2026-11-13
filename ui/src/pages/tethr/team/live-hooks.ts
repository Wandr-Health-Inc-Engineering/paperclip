import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { ActivityEvent, ActivityNodes, TeamActivity } from "@paperclipai/shared/tethr-activity";
import { demoFrame, demoScript } from "@/lib/tethr-live-demo";
import { lastHour, NEW_PLAYBACK, PLAYBACK, playNext, pulseFor, restingStates, shownEvents, statesAfter, takeIn, type LiveStates, type Playback } from "@/lib/tethr-live-events";
import type { MapLayout } from "@/lib/tethr-live-map";
import type { ActivePulse } from "./LiveMap";

// The live map's moving parts (phase 30b): its panel's width, the clock its
// elapsed times read, new events played one by one as pulses, the last hour
// replayed, and the preview's scripted frames. The rules themselves are pure
// (lib/tethr-live-events.ts); these hooks only keep time.

/** An element's width, kept current as it resizes. 0 until it's measured. */
export function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry!.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/** The person asked their device for less motion: states change in place, nothing travels. */
export function useReducedMotion(): boolean {
  const query = "(prefers-reduced-motion: reduce)";
  const [reduced, setReduced] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.(query).matches);
  useEffect(() => {
    const media = window.matchMedia?.(query);
    if (!media) return;
    const onChange = () => setReduced(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

/** The time, ticking once a second while something is being timed. */
export function useNow(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

/** A yes/no this device remembers (the key closed, a chat's map pinned). */
export function useDeviceFlag(key: string, initial = false): [boolean, (value: boolean) => void] {
  const [value, setValue] = useState(() => {
    try {
      const stored = window.localStorage.getItem(key);
      return stored === null ? initial : stored === "1";
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (next: boolean) => {
      setValue(next);
      try {
        window.localStorage.setItem(key, next ? "1" : "0");
      } catch {
        // Private windows can refuse storage: the choice lasts for this visit.
      }
    },
    [key],
  );
  return [value, set];
}

/** The latest value, readable from a timer without restarting it. */
function useLatest<T>(value: T): RefObject<T> {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

/** Pulses on their way: each is drawn for as long as it travels and ripples, then removed. */
function usePulses(): { pulses: ActivePulse[]; fire: (pulse: ActivePulse) => void; clear: () => void } {
  const [pulses, setPulses] = useState<ActivePulse[]>([]);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const after = useCallback((ms: number, change: (all: ActivePulse[]) => ActivePulse[]) => {
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      setPulses(change);
    }, ms);
    timers.current.add(timer);
  }, []);
  const fire = useCallback(
    (pulse: ActivePulse) => {
      setPulses((all) => [...all.filter((p) => p.key !== pulse.key), pulse]);
      after(PLAYBACK.travelMs, (all) => all.map((p) => (p.key === pulse.key ? { ...p, landed: true } : p)));
      after(PLAYBACK.travelMs + PLAYBACK.rippleMs + 120, (all) => all.filter((p) => p.key !== pulse.key));
    },
    [after],
  );
  const clear = useCallback(() => {
    for (const timer of timers.current) clearTimeout(timer);
    timers.current.clear();
    setPulses([]);
  }, []);
  useEffect(() => clear, [clear]);
  return { pulses, fire, clear };
}

/**
 * New events, played in order with a short gap, each as a pulse; the rows they
 * stand for join the feed as they play. What was already there on arrival, and
 * a backlog after being away, show at once. With reduced motion nothing
 * travels: every refresh simply shows.
 */
export function usePlayback(events: ActivityEvent[] | undefined, layout: MapLayout | null, reduced: boolean): { shown: ActivityEvent[]; pulses: ActivePulse[]; arriving: ReadonlySet<string> } {
  const [state, setState] = useState<Playback>(NEW_PLAYBACK);
  const { pulses, fire } = usePulses();
  const layoutNow = useLatest(layout);

  useEffect(() => {
    if (events) setState((current) => takeIn(current, events, Date.now()));
  }, [events]);

  // Keyed on the queue alone: a refresh with nothing new leaves the same queue, and the gap keeps counting.
  const queue = state.queue;
  useEffect(() => {
    if (!queue.length) return;
    if (reduced) {
      setState((current) => ({ ...current, queue: [] }));
      return;
    }
    const timer = setTimeout(() => {
      const event = queue[0]!;
      setState((current) => (current.queue[0]?.id === event.id ? playNext(current).state : current));
      const pulse = layoutNow.current ? pulseFor(event, layoutNow.current) : null;
      if (pulse) fire(pulse);
    }, PLAYBACK.gapMs);
    return () => clearTimeout(timer);
  }, [queue, reduced, fire, layoutNow]);

  const shown = useMemo(() => (events ? shownEvents(events, state) : []), [events, state]);
  // Work that has started but whose pulse hasn't landed: the node lights when it does.
  const arriving = useMemo(() => new Set([...queue.filter((e) => e.tone === "working").map((e) => e.to), ...pulses.filter((p) => p.tone === "working" && !p.landed).map((p) => p.to)]), [queue, pulses]);
  return { shown, pulses, arriving };
}

export const REPLAY = { gapMs: 380, holdMs: 1100, maxEvents: 90 } as const;

export interface Replay {
  /** The last hour's events as they are being replayed, newest first. */
  events: ActivityEvent[];
  states: LiveStates;
  pulses: ActivePulse[];
  /** How many of the hour's events have played, and how many there are. */
  played: number;
  total: number;
  /** When the event now playing happened. */
  at: string | null;
}

/**
 * Replay the last hour on the map at speed: everyone starts at rest and the
 * hour's events play one after another. `stop` (or its end) returns to live.
 */
export function useReplay(events: ActivityEvent[], nodes: ActivityNodes | null, layout: MapLayout | null, reduced: boolean): { replay: Replay | null; start: () => void; stop: () => void } {
  const [run, setRun] = useState<{ events: ActivityEvent[]; played: number } | null>(null);
  const { pulses, fire, clear } = usePulses();
  const layoutNow = useLatest(layout);
  const stop = useCallback(() => {
    setRun(null);
    clear();
  }, [clear]);
  const start = useCallback(() => {
    const hour = lastHour(events, Date.now()).slice(-REPLAY.maxEvents);
    if (hour.length) setRun({ events: hour, played: 0 });
  }, [events]);

  useEffect(() => {
    if (!run) return;
    const done = run.played >= run.events.length;
    const timer = setTimeout(
      () => {
        if (done) return stop();
        const event = run.events[run.played]!;
        setRun({ ...run, played: run.played + 1 });
        const pulse = !reduced && layoutNow.current ? pulseFor(event, layoutNow.current) : null;
        if (pulse) fire(pulse);
      },
      done ? REPLAY.holdMs : REPLAY.gapMs,
    );
    return () => clearTimeout(timer);
  }, [run, reduced, fire, stop, layoutNow]);

  const replay = useMemo((): Replay | null => {
    if (!run || !nodes) return null;
    const played = run.events.slice(0, run.played);
    return { events: [...played].reverse(), states: statesAfter(restingStates(nodes), played), pulses, played: run.played, total: run.events.length, at: played.at(-1)?.at ?? null };
  }, [run, nodes, pulses]);
  return { replay, start, stop };
}

const DEMO_FRAME_MS = 400;

/** The preview's frames: a scripted loop, worked out from how long it has run. Reads and writes nothing. */
export function useDemoActivity(enabled: boolean): TeamActivity | null {
  const script = useMemo(() => demoScript(), []);
  const startedAt = useRef(Date.now());
  const [frame, setFrame] = useState<TeamActivity | null>(() => (enabled ? demoFrame(script, 0, Date.now()) : null));
  useEffect(() => {
    if (!enabled) {
      setFrame(null);
      return;
    }
    startedAt.current = Date.now();
    const tick = () => setFrame(demoFrame(script, Date.now() - startedAt.current, Date.now()));
    tick();
    const timer = setInterval(tick, DEMO_FRAME_MS);
    return () => clearInterval(timer);
  }, [enabled, script]);
  return frame;
}
