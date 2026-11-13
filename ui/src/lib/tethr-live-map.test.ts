import { describe, expect, it } from "vitest";
import { ACTIVITY_KINDS, type ActivityAgent, type ActivityEvent, type ActivityNodes } from "@paperclipai/shared/tethr-activity";
import {
  arcAngles,
  arcPath,
  CHAT_SHAPE,
  circleTouches,
  LABEL_SHARED_LEADING,
  layoutMap,
  KEY_SIZE,
  legendFits,
  MAP_LIMITS,
  mapHeight,
  moreBox,
  nameWidth,
  nodeAt,
  overlaps,
  routeBetween,
  TEAM_SHAPE,
  type MapItem,
  type MapLayout,
  type MapModel,
  type PlacedNode,
  type Point,
  type Rect,
  type Route,
} from "./tethr-live-map";
import { demoFrame, demoScript } from "./tethr-live-demo";
import {
  agentAria,
  agentLine,
  allPaused,
  applyEvent,
  beforeArrival,
  budgetLine,
  chatMap,
  clockTime,
  connectionAria,
  dotOf,
  elapsedLong,
  elapsedShort,
  emphasize,
  eventHref,
  FEED_ROWS,
  feedRows,
  lastHour,
  liveArrangement,
  liveChips,
  liveFigures,
  mapAlt,
  namesOf,
  NEW_PLAYBACK,
  personAria,
  PLAYBACK,
  playNext,
  pulseFor,
  restingStates,
  ringAgents,
  rowTimes,
  shownEvents,
  statesAfter,
  statesOf,
  stripTicks,
  takeIn,
  teamModel,
  teamViewFor,
  tethrAria,
  tethrLine,
  toneDot,
} from "./tethr-live-events";

// The live team map, the pure half. First its layout: nothing overlaps, labels
// sit outward and never cross a spoke, and a crowded ring gives up its
// sub-lines before its names. Then its rules: what each node shows, which
// events travel as pulses, how new ones are played, the feed, the phone's
// stand-in, the chat's own map and the preview's script.

const PEOPLE: Array<[string, string]> = [
  ["Sam Rivera", "Founder"],
  ["Dana Lee", "Head of growth"],
  ["Alexandria Montgomery", "Chief technology officer"],
  ["Jo", "COO"],
  ["Priya Raman", "Sales"],
  ["Miguel Santos", "Product"],
];
const AGENTS: Array<[string, string]> = [
  ["Paid Ads", "Mondays 9:00 am"],
  ["Search", "weekdays 8:00 am"],
  ["Partner Outreach", "on request"],
  ["Weekly Numbers", "Fridays 4:00 pm"],
  ["Content", "daily 7:30 am"],
  ["Email", "on request"],
  ["Retention", "Tue, Thu 10:00 am"],
  ["Pricing Watch", "monthly, day 1, 9:00 am"],
  ["Reviews", "hourly at :15"],
  ["Sage", "weekdays 9:00 am"],
];
const PORTS: Array<[string, string | null]> = [
  ["Google Ads", "$760 of $900"],
  ["Gmail", null],
  ["Stripe", "$40 spent"],
  ["Meta Ads", "$1,200 of $2,000"],
  ["Slack", null],
  ["Google Calendar", null],
  ["PostHog", null],
  ["Canva", null],
];

const person = (i: number): MapItem => ({ id: `person:${i}`, name: PEOPLE[i]![0], sub: PEOPLE[i]![1] });
const agent = (i: number, subs = 0): MapItem => ({
  id: `agent:${i}`,
  name: AGENTS[i]![0],
  sub: AGENTS[i]![1],
  satellites: Array.from({ length: subs }, (_v, s) => ({ id: `agent:${i}.${s}`, name: `Sub ${s}` })),
});
const port = (i: number): MapItem => ({ id: `connection:${PORTS[i]![0]}`, name: PORTS[i]![0], sub: PORTS[i]![1] });

interface Counts {
  people: number;
  agents: number;
  ports?: number;
  /** Sub-agents under every second agent. */
  subs?: number;
}
function model({ people, agents, ports = 0, subs = 0 }: Counts): MapModel {
  return {
    centre: { id: "tethr", name: "tethr", sub: "42% of context" },
    upper: Array.from({ length: people }, (_v, i) => person(i)),
    lower: Array.from({ length: agents }, (_v, i) => agent(i, i % 2 === 0 ? subs : 0)),
    ports: Array.from({ length: ports }, (_v, i) => port(i)),
  };
}
const sized = (width: number) => ({ width, height: mapHeight(width) });

/** Does the segment cross the rectangle? (Liang-Barsky.) */
function segmentCrosses(x1: number, y1: number, x2: number, y2: number, r: Rect): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = x2 - x1;
  const dy = y2 - y1;
  for (const [p, q] of [
    [-dx, x1 - r.x],
    [dx, r.x + r.w - x1],
    [-dy, y1 - r.y],
    [dy, r.y + r.h - y1],
  ] as Array<[number, number]>) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return false;
  }
  return true;
}

/** What a node itself takes up: a circle, or for a port its pill. */
const bodyOf = (n: PlacedNode): Rect => n.box ?? { x: n.x - n.r, y: n.y - n.r, w: 2 * n.r, h: 2 * n.r };
/** Do two nodes touch? Circles by their radii; a pill by its box. */
function touching(a: PlacedNode, b: PlacedNode): boolean {
  if (a.box && b.box) return overlaps(a.box, b.box, 2);
  if (a.box) return circleTouches(b, a.box, 1);
  if (b.box) return circleTouches(a, b.box, 1);
  return Math.hypot(a.x - b.x, a.y - b.y) < a.r + b.r + 1;
}

/** Everything wrong with a layout, in words; empty when it is clean. */
function problems(layout: MapLayout): string[] {
  const found: string[] = [];
  const { nodes, spokes, size } = layout;
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) if (touching(nodes[i]!, nodes[j]!)) found.push(`${nodes[i]!.id} and ${nodes[j]!.id} overlap`);
  }
  const labelled = nodes.filter((n) => n.label);
  for (const n of nodes) {
    if ((n.kind === "upper" || n.kind === "lower") && !n.label) found.push(`${n.id} has no label`);
    if (n.kind === "port" && !n.box) found.push(`${n.id} has no pill`);
  }
  for (let i = 0; i < labelled.length; i++) {
    const a = labelled[i]!;
    const box = a.label!;
    if (box.x < 0 || box.y < 0 || box.x + box.w > size.width || box.y + box.h > size.height) found.push(`${a.id}'s label leaves the panel`);
    for (let j = i + 1; j < labelled.length; j++) {
      // Two labels may share a pixel of leading, never more.
      if (overlaps(box, labelled[j]!.label!, 0, LABEL_SHARED_LEADING)) found.push(`${a.id}'s and ${labelled[j]!.id}'s labels overlap`);
    }
    for (const n of nodes) {
      const covered = n.box ? overlaps(box, n.box) : circleTouches(n, box, 1);
      if (covered) found.push(`${a.id}'s label covers ${n.id}`);
    }
    for (const s of spokes) if (segmentCrosses(s.x1, s.y1, s.x2, s.y2, box)) found.push(`${a.id}'s label crosses ${s.id}'s spoke`);
    for (const m of layout.more) if (overlaps(box, moreBox(m))) found.push(`${a.id}'s label covers a +n mark`);
  }
  for (const n of nodes) {
    const body = bodyOf(n);
    if (body.x < 0 || body.y < 0 || body.x + body.w > size.width || body.y + body.h > size.height) found.push(`${n.id} leaves the panel`);
    for (const s of spokes) if (n.box && segmentCrosses(s.x1, s.y1, s.x2, s.y2, n.box)) found.push(`${n.id} sits on ${s.id}'s spoke`);
  }
  return found;
}

/** The empty band on each side of everything drawn. */
function margins(layout: MapLayout): { left: number; right: number; top: number; bottom: number } {
  const boxes = [...layout.nodes.flatMap((n) => [bodyOf(n), ...(n.label ? [n.label] : [])]), ...layout.more.map(moreBox)];
  return {
    left: Math.min(...boxes.map((b) => b.x)),
    right: layout.size.width - Math.max(...boxes.map((b) => b.x + b.w)),
    top: Math.min(...boxes.map((b) => b.y)),
    bottom: layout.size.height - Math.max(...boxes.map((b) => b.y + b.h)),
  };
}

/** A point on a route's path, t from 0 to 1. */
function pointOnRoute(route: Route, t: number): Point {
  const n = route.d.match(/-?\d+(\.\d+)?/g)!.map(Number);
  if (route.shape === "spoke") return { x: n[0]! + (n[2]! - n[0]!) * t, y: n[1]! + (n[3]! - n[1]!) * t };
  const u = 1 - t;
  return { x: u * u * n[0]! + 2 * u * t * n[2]! + t * t * n[4]!, y: u * u * n[1]! + 2 * u * t * n[3]! + t * t * n[5]! };
}

const WIDTHS = [640, 700, 808, 960];

describe("live map layout: the size range", () => {
  it("has no overlap for 1 to 6 people and 1 to 10 agents, at every width", () => {
    for (const width of WIDTHS) {
      for (let people = 1; people <= 6; people++) {
        for (let agents = 1; agents <= 10; agents++) {
          const found = problems(layoutMap(model({ people, agents }), sized(width)));
          expect(found, `${people} people, ${agents} agents at ${width}px`).toEqual([]);
        }
      }
    }
  });

  it("has no overlap at 1, 3, 6 and 10 agents with sub-agents and ports", () => {
    for (const width of WIDTHS) {
      for (const agents of [1, 3, 6, 10]) {
        for (const subs of [0, 2, 4, 7]) {
          for (const ports of [0, 1, 3, 6, 8]) {
            const found = problems(layoutMap(model({ people: 3, agents, subs, ports }), sized(width)));
            expect(found, `${agents} agents, ${subs} subs, ${ports} ports at ${width}px`).toEqual([]);
          }
        }
      }
    }
  });

  it("holds with nobody on an arc, and with one of everything", () => {
    expect(problems(layoutMap(model({ people: 0, agents: 0 }), sized(808)))).toEqual([]);
    expect(problems(layoutMap(model({ people: 1, agents: 0 }), sized(808)))).toEqual([]);
    expect(problems(layoutMap(model({ people: 0, agents: 4, ports: 2 }), sized(808)))).toEqual([]);
  });
});

describe("live map layout: where things sit", () => {
  const layout = layoutMap(model({ people: 3, agents: 5, ports: 2, subs: 2 }), sized(808));
  const byKind = (kind: PlacedNode["kind"]) => layout.nodes.filter((n) => n.kind === kind);

  it("puts tethr at the centre, people on the upper arc and agents on the lower, on one ring", () => {
    const centre = byKind("centre")[0]!;
    expect([centre.x, centre.y]).toEqual([layout.centre.x, layout.centre.y]);
    for (const n of byKind("upper")) {
      expect(n.y).toBeLessThan(layout.centre.y);
      expect(Math.hypot(n.x - centre.x, n.y - centre.y)).toBeCloseTo(layout.ringR, 0);
    }
    for (const n of byKind("lower")) {
      expect(n.y).toBeGreaterThan(layout.centre.y);
      expect(Math.hypot(n.x - centre.x, n.y - centre.y)).toBeCloseTo(layout.ringR, 0);
    }
  });

  it("spaces each arc evenly and mirrors it about the vertical axis", () => {
    for (const kind of ["upper", "lower"] as const) {
      const xs = byKind(kind).map((n) => n.x);
      const ys = byKind(kind).map((n) => n.y);
      xs.forEach((x, i) => expect(x + xs[xs.length - 1 - i]!).toBeCloseTo(2 * layout.centre.x, 0));
      ys.forEach((y, i) => expect(y).toBeCloseTo(ys[ys.length - 1 - i]!, 0));
      // Left to right, in the model's order.
      expect([...xs].sort((a, b) => a - b)).toEqual(xs);
    }
    expect(arcAngles(1, TEAM_SHAPE.upper)).toEqual([-90]);
    expect(arcAngles(3, TEAM_SHAPE.upper)).toEqual([-124, -90, -56]);
    expect(arcAngles(3, TEAM_SHAPE.lower)).toEqual([124, 90, 56]);
    expect(arcAngles(0, TEAM_SHAPE.lower)).toEqual([]);
  });

  it("starts each spoke outside the centre's ring and stops short of its node", () => {
    expect(layout.spokes).toHaveLength(8);
    for (const s of layout.spokes) {
      const node = nodeAt(layout, s.id)!;
      expect(Math.hypot(s.x1 - layout.centre.x, s.y1 - layout.centre.y)).toBeGreaterThan(layout.centreR + 4);
      expect(Math.hypot(s.x2 - node.x, s.y2 - node.y)).toBeGreaterThan(node.r);
      expect(Math.hypot(s.x2 - node.x, s.y2 - node.y)).toBeLessThan(node.r + 10);
    }
  });

  it("anchors each label on the side its node is on", () => {
    const aligned = Object.fromEntries(layout.nodes.filter((n) => n.label && (n.kind === "upper" || n.kind === "lower")).map((n) => [n.id, n.label!.align]));
    expect(aligned).toEqual({ "person:0": "end", "person:1": "middle", "person:2": "start", "agent:0": "end", "agent:1": "end", "agent:2": "middle", "agent:3": "start", "agent:4": "start" });
    for (const n of byKind("upper")) expect(n.label!.y + n.label!.h).toBeLessThanOrEqual(n.y - n.r);
    for (const n of byKind("lower")) expect(n.label!.y).toBeGreaterThanOrEqual(n.y + n.r);
    // tethr's own label sits beside the centre, between the spokes.
    const centre = byKind("centre")[0]!;
    expect(centre.label!.x).toBeGreaterThan(centre.x + centre.r);
    expect(centre.label!.align).toBe("start");
  });

  it("draws a lead's sub-agents on its far side, four at most, and counts the rest", () => {
    const crowded = layoutMap(model({ people: 2, agents: 3, subs: 7 }), sized(808));
    const lead = nodeAt(crowded, "agent:0")!;
    const dots = crowded.nodes.filter((n) => n.parent === "agent:0");
    expect(dots).toHaveLength(MAP_LIMITS.satellites);
    for (const dot of dots) {
      expect(Math.hypot(dot.x - crowded.centre.x, dot.y - crowded.centre.y)).toBeGreaterThan(crowded.ringR);
      // A node like any other, at a smaller size: big enough for an icon and a dot.
      expect(dot.r).toBeLessThan(lead.r);
      expect(dot.r).toBeGreaterThanOrEqual(7);
      expect(dot.name).toMatch(/^Sub \d$/);
    }
    // Four of them are a little smaller than two or three, so each keeps its own ring clear of the next.
    expect(dots[0]!.r).toBe(7);
    expect(layout.nodes.find((n) => n.parent === "agent:0")!.r).toBe(9);
    expect(crowded.more.find((m) => m.parent === "agent:0")!.count).toBe(3);
    // A sub-agent that isn't drawn is stood for by its lead.
    expect(nodeAt(crowded, "agent:0.6")!.id).toBe("agent:0");
    expect(nodeAt(crowded, "agent:0.1")!.id).toBe("agent:0.1");
    expect(nodeAt(crowded, "agent:99")).toBeNull();
    // An agent with none has none.
    expect(crowded.nodes.filter((n) => n.parent === "agent:1")).toEqual([]);
  });

  it("docks the connections on a second ring at the left and right, as pills with their figures under them", () => {
    const ports = byKind("port");
    expect(ports.map((p) => Math.sign(p.x - layout.centre.x))).toEqual([-1, 1]);
    for (const p of ports) expect(Math.abs(p.x - layout.centre.x)).toBeCloseTo(layout.outerR!, 0);
    expect(layout.outerR).toBeGreaterThanOrEqual(layout.ringR + 56);
    expect(layout.portArcs).toHaveLength(2);
    const [left, right] = ports;
    // A pill grows away from the centre, wide enough for its icon and its name.
    expect(left!.box!.x + left!.box!.w).toBe(left!.x);
    expect(right!.box!.x).toBe(right!.x);
    expect(left!.box!.h).toBe(24);
    expect(left!.box!.w).toBeGreaterThan(80);
    // Its figures sit under it, on the same edge; a connection without any has none.
    expect(left!.label).toMatchObject({ align: "end", lines: 1 });
    expect(left!.label!.x + left!.label!.w).toBe(left!.x);
    expect(left!.label!.y).toBeGreaterThan(left!.box!.y + left!.box!.h);
    expect(right!.label).toBeNull();
    expect(layoutMap(model({ people: 2, agents: 4 }), sized(808)).outerR).toBeNull();
  });

  it("lines the ports up: on the left they all end at the same x, on the right they all start at the same x", () => {
    for (const width of WIDTHS) {
      const many = layoutMap(model({ people: 2, agents: 4, ports: 6 }), sized(width));
      const drawn = many.nodes.filter((n) => n.kind === "port");
      const left = drawn.filter((p) => p.x < many.centre.x);
      const right = drawn.filter((p) => p.x > many.centre.x);
      expect([left.length, right.length]).toEqual([3, 3]);
      expect(new Set(left.map((p) => p.box!.x + p.box!.w)).size).toBe(1);
      expect(new Set(right.map((p) => p.box!.x)).size).toBe(1);
      // One under another, the middle of each side on the centre's own line.
      expect(left.map((p) => Math.sign(p.y - many.centre.y))).toEqual([0, -1, 1]);
      const ys = left.map((p) => p.y).sort((a, b) => a - b);
      expect(ys[1]! - ys[0]!).toBeGreaterThanOrEqual(48);
    }
    const tooMany = layoutMap(model({ people: 2, agents: 4, ports: 8 }), sized(808));
    const drawn = tooMany.nodes.filter((n) => n.kind === "port");
    expect(drawn).toHaveLength(6);
    expect(drawn.at(-1)).toMatchObject({ id: "ports:more", name: "+3 more" });
  });

  it("centres the whole composition in its panel, with the same margin on every side", () => {
    for (const width of WIDTHS) {
      for (const counts of [
        { people: 1, agents: 1 },
        { people: 3, agents: 5, ports: 3, subs: 2 },
        { people: 3, agents: 5, ports: 1 },
        { people: 6, agents: 10, ports: 6, subs: 4 },
        { people: 2, agents: 3, ports: 2 },
      ]) {
        const m = margins(layoutMap(model(counts), sized(width)));
        const label = `${JSON.stringify(counts)} at ${width}px`;
        expect(Math.abs(m.left - m.right), label).toBeLessThanOrEqual(1);
        expect(Math.abs(m.top - m.bottom), label).toBeLessThanOrEqual(1);
        // The margin grows with the panel, between 40 and 60 pixels above and below.
        expect(m.top, label).toBeGreaterThanOrEqual(39.5);
        expect(m.top, label).toBeLessThanOrEqual(60.5);
        expect(m.left, label).toBeGreaterThanOrEqual(6);
      }
    }
    // Ports on one side only: the composition moves over, so the margins still match.
    const lopsided = layoutMap(model({ people: 3, agents: 5, ports: 1 }), sized(808));
    expect(lopsided.centre.x).toBeGreaterThan(404);
    // The panel is as tall as the composition needs: a crowded team's is taller.
    expect(layoutMap(model({ people: 3, agents: 10, subs: 4 }), sized(808)).size.height).toBeGreaterThan(layoutMap(model({ people: 3, agents: 3 }), sized(808)).size.height);
  });
});

describe("live map layout: when the ring is crowded", () => {
  const lines = (layout: MapLayout, kind: PlacedNode["kind"]) => layout.nodes.filter((n) => n.kind === kind && n.label).map((n) => n.label!.lines);
  const squeezed = (layout: MapLayout, kind: PlacedNode["kind"]) => layout.nodes.filter((n) => n.kind === kind && n.label?.squeezed).length;

  it("shows both lines while there is room", () => {
    const roomy = layoutMap(model({ people: 2, agents: 3 }), sized(808));
    expect(lines(roomy, "upper")).toEqual([2, 2]);
    expect(lines(roomy, "lower")).toEqual([2, 2, 2]);
    expect(squeezed(roomy, "lower")).toBe(0);
  });

  it("drops the sub-line first, then shortens names", () => {
    for (const width of WIDTHS) {
      for (let agents = 1; agents <= 10; agents++) {
        const layout = layoutMap(model({ people: 6, agents, subs: 2 }), sized(width));
        for (const kind of ["upper", "lower"] as const) {
          // A name is only ever shortened once the whole arc is down to names.
          if (squeezed(layout, kind) > 0) expect(new Set(lines(layout, kind)), `${agents} agents at ${width}px`).toEqual(new Set([1]));
        }
      }
    }
    const crowded = layoutMap(model({ people: 3, agents: 10 }), sized(640));
    expect(new Set(lines(crowded, "lower"))).toEqual(new Set([1]));
    // People still have room for their titles: each arc decides for itself.
    expect(lines(crowded, "upper")).toEqual([2, 2, 2]);
  });

  it("gives a name the room it is drawn in: wide letters more, narrow ones less", () => {
    expect(nameWidth("Memory")).toBeGreaterThan(nameWidth("Skills"));
    expect(nameWidth("Memory")).toBeGreaterThanOrEqual(48);
    expect(nameWidth("Jo")).toBeLessThan(20);
    expect(nameWidth("Google Ads")).toBeGreaterThanOrEqual(64);
  });

  it("makes nodes smaller as an arc fills, never under 24px across", () => {
    const radius = (agents: number) => nodeAt(layoutMap(model({ people: 1, agents }), sized(808)), "agent:0")!.r;
    expect(radius(1)).toBe(22);
    expect(radius(10)).toBeLessThan(radius(4));
    expect(nodeAt(layoutMap(model({ people: 1, agents: 10 }), sized(640)), "agent:0")!.r).toBeGreaterThanOrEqual(12);
  });
});

describe("live map layout: routes", () => {
  const layout = layoutMap(model({ people: 3, agents: 5, ports: 2, subs: 2 }), sized(808));

  it("runs straight along the spoke between the centre and a node", () => {
    const out = routeBetween(layout, "tethr", "agent:2")!;
    expect(out.shape).toBe("spoke");
    expect(out.d).toMatch(/^M [\d.]+ [\d.]+ L [\d.]+ [\d.]+$/);
    const start = pointOnRoute(out, 0);
    const end = pointOnRoute(out, 1);
    expect(Math.hypot(start.x - layout.centre.x, start.y - layout.centre.y)).toBeCloseTo(layout.centreR + 4, 0);
    const node = nodeAt(layout, "agent:2")!;
    expect(Math.hypot(end.x - node.x, end.y - node.y)).toBeCloseTo(node.r + 4, 0);
    // Back is the same line, the other way.
    const back = routeBetween(layout, "agent:2", "tethr")!;
    expect(pointOnRoute(back, 0)).toEqual(end);
  });

  it("curves gently between two things on the rings, and around the centre", () => {
    const toPort = routeBetween(layout, "agent:0", "connection:Google Ads")!;
    expect(toPort.shape).toBe("curve");
    expect(toPort.d).toMatch(/^M [\d.]+ [\d.]+ Q [\d.]+ [\d.]+ [\d.]+ [\d.]+$/);
    // An agent at the bottom to a person at the top would run through tethr: it bows around it.
    const across = routeBetween(layout, "agent:2", "person:1")!;
    for (let t = 0; t <= 1; t += 0.05) {
      const p = pointOnRoute(across, t);
      expect(Math.hypot(p.x - layout.centre.x, p.y - layout.centre.y)).toBeGreaterThan(layout.centreR + 8);
    }
  });

  it("joins a sub-agent to its lead with a short straight line, and stands a hidden one in by its lead", () => {
    expect(routeBetween(layout, "agent:0", "agent:0.1")!.shape).toBe("spoke");
    const crowded = layoutMap(model({ people: 1, agents: 2, subs: 6 }), sized(808));
    expect(routeBetween(crowded, "tethr", "agent:0.5")!.to.id).toBe("agent:0");
    // The same node at both ends, or a node that isn't on the map: no route.
    expect(routeBetween(crowded, "agent:0", "agent:0.5")).toBeNull();
    expect(routeBetween(layout, "tethr", "station:files")).toBeNull();
    expect(routeBetween(layout, "tethr", "tethr")).toBeNull();
  });

  it("draws an arc of a ring", () => {
    expect(arcPath({ x: 100, y: 100 }, 50, -90, 0)).toBe("M 100 50 A 50 50 0 0 1 150 100");
    expect(arcPath({ x: 100, y: 100 }, 50, 0, 270)).toContain("A 50 50 0 1 1");
  });
});

describe("live map layout: the card, the phone and the chat's shape", () => {
  it("says when the key fits in the lower-left corner without covering anything", () => {
    expect(legendFits(layoutMap(model({ people: 2, agents: 2 }), sized(808)))).toBe(true);
    expect(legendFits(layoutMap(model({ people: 3, agents: 5, ports: 3 }), sized(808)))).toBe(true);
    expect(legendFits(layoutMap(model({ people: 2, agents: 3 }), sized(808)), { width: 400, height: 300 })).toBe(false);
    expect(KEY_SIZE).toEqual({ width: 224, height: 66 });
  });

  it("has no map under 640px, and a height that follows the width", () => {
    expect(MAP_LIMITS.minWidth).toBe(640);
    expect(mapHeight(640)).toBe(499);
    expect(mapHeight(808)).toBe(630);
    expect(mapHeight(1400)).toBe(660);
    expect(mapHeight(300)).toBe(450);
  });

  it("lays the chat's stations around the ring with the connections along the bottom", () => {
    const stations = ["You", "Memory", "Files", "The web", "The team", "Skills", "Approvals"].map((name) => ({ id: `station:${name}`, name, sub: null }));
    for (const connections of [0, 1, 3, 6]) {
      for (const size of [
        { width: 520, height: 400 },
        { width: 600, height: 440 },
        { width: 420, height: 380 },
      ]) {
        const chat: MapModel = { centre: { id: "tethr", name: "tethr", sub: null }, upper: stations, lower: PORTS.slice(0, connections).map((_p, i) => port(i)), ports: [] };
        const layout = layoutMap(chat, size, CHAT_SHAPE);
        expect(problems(layout), `${connections} connections at ${size.width}px`).toEqual([]);
        // No label on the centre in a chat: its header names whose chat it is.
        expect(nodeAt(layout, "tethr")!.label).toBeNull();
        expect(nodeAt(layout, "station:You")!.x).toBeLessThan(layout.centre.x);
      }
    }
  });
});

// ---- the rules: states, pulses, playback, the feed, the preview --------------------------

const NOW = Date.parse("2026-11-12T15:00:00.000Z");
const ago = (seconds: number) => new Date(NOW - seconds * 1000).toISOString();

const anAgent = (tag: string, over: Partial<ActivityAgent> = {}): ActivityAgent => ({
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
  ...over,
});

const NODES: ActivityNodes = {
  people: [
    { id: "sam", name: "Sam Rivera", initials: "SR", title: "Founder", waiting: 2 },
    { id: "dana", name: "Dana Lee", initials: "DL", title: "Head of growth", waiting: 0 },
  ],
  tethr: { running: true, since: ago(40), context: { tokens: 60_000, limit: 150_000, fill: 0.4 }, runsOn: null },
  agents: [
    anAgent("@paid-ads", { name: "Paid Ads", state: "working", since: ago(192), schedule: "Mondays 9:00 am" }),
    anAgent("@keywords", { leadTag: "@paid-ads" }),
    anAgent("@sage", { learner: true, name: "Sage" }),
    anAgent("@mailer", { state: "waiting", since: ago(720), waitsOn: { kind: "person", id: "sam" } }),
    anAgent("@search", { state: "held", why: "Waiting on Search Console", waitsOn: { kind: "connection", label: "Search Console" } }),
    anAgent("@numbers", { paused: true, schedule: "Fridays 4:00 pm" }),
  ],
  connections: [
    { label: "Google Ads", owner: "@paid-ads", approvedMonthly: 900, planned: 760, spent: null, currency: "USD" },
    { label: "Gmail", owner: null, approvedMonthly: null, planned: null, spent: null, currency: "USD" },
  ],
};

const event = (over: Partial<ActivityEvent> & Pick<ActivityEvent, "id">): ActivityEvent => ({ at: ago(10), kind: "turn.started", from: "tethr", to: "agent:@paid-ads", tone: "working", text: "@paid-ads started WD-7", ...over });

describe("live map rules: what each node shows", () => {
  it("gives each state its dot, and none to an idle node", () => {
    const states = statesOf(NODES);
    expect(dotOf(states.tethr)).toBe("live");
    expect(dotOf(states["person:sam"])).toBe("warn");
    expect(states["person:sam"]!.count).toBe(2);
    expect(dotOf(states["person:dana"])).toBeNull();
    expect(dotOf(states["agent:@paid-ads"])).toBe("live");
    expect(dotOf(states["agent:@mailer"])).toBe("warn");
    expect(dotOf(states["agent:@search"])).toBe("bad");
    expect(dotOf(states["agent:@numbers"])).toBe("paused");
    expect(dotOf(states["agent:@keywords"])).toBeNull();
    expect(dotOf(states["connection:Gmail"])).toBeNull();
    expect(dotOf(undefined)).toBeNull();
    expect(["neutral", "working", "waiting", "bad", "ok"].map((t) => toneDot(t as never))).toEqual(["idle", "live", "warn", "bad", "ok"]);
  });

  it("lights a node when its pulse lands, not before", () => {
    const states = statesOf(NODES);
    expect(beforeArrival(states, new Set())).toBe(states);
    const waitingFor = beforeArrival(states, new Set(["agent:@paid-ads", "agent:@mailer", "station:files"]));
    expect(waitingFor["agent:@paid-ads"]).toMatchObject({ state: "idle", since: null });
    // Only work that is starting is held back; someone waiting on a person stays as they are.
    expect(waitingFor["agent:@mailer"]).toEqual(states["agent:@mailer"]);
    expect(waitingFor.tethr).toEqual(states.tethr);
  });

  it("says how long, whom it needs, why it's held, else when it runs", () => {
    const line = (tag: string) => agentLine(NODES.agents.find((a) => a.tag === tag)!, NODES, NOW);
    expect(line("@paid-ads")).toBe("3m 12s");
    expect(line("@mailer")).toBe("needs Sam");
    expect(line("@search")).toBe("needs Search Console");
    expect(agentLine({ ...NODES.agents[0]!, state: "held", why: "Its last turn failed", waitsOn: null }, NODES, NOW)).toBe("held");
    expect(line("@numbers")).toBe("paused");
    expect(line("@keywords")).toBe("on request");
    expect(tethrLine(NODES, NOW)).toBe("40s");
    expect(tethrLine({ ...NODES, tethr: { ...NODES.tethr, running: false } }, NOW)).toBe("40% of context");
    expect(tethrLine({ ...NODES, tethr: { running: false, since: null, context: null, runsOn: null } }, NOW)).toBe("runs the team");
    expect([elapsedShort(ago(5), NOW), elapsedShort(ago(65), NOW), elapsedShort(ago(3900), NOW), elapsedShort(null, NOW)]).toEqual(["5s", "1m 05s", "1h 05m", ""]);
    expect([elapsedLong(ago(1), NOW), elapsedLong(ago(200), NOW), elapsedLong(ago(7300), NOW)]).toEqual(["1 second", "3 minutes", "2 hours"]);
  });

  it("writes a connection's figures as planned of approved", () => {
    const [ads, gmail] = NODES.connections;
    expect(budgetLine(ads!)).toBe("$760 of $900");
    expect(budgetLine(gmail!)).toBeNull();
    expect(budgetLine({ ...ads!, planned: null, spent: 40 })).toBe("$40 of $900");
    expect(budgetLine({ ...ads!, approvedMonthly: null })).toBe("$760 planned");
    expect(budgetLine({ ...ads!, planned: null, spent: 1240, approvedMonthly: null })).toBe("$1,240 spent");
    expect(budgetLine({ ...ads!, planned: null })).toBe("up to $900");
    expect(budgetLine({ ...ads!, currency: "EUR" })).toBe("760 EUR of 900 EUR");
  });

  it("builds the map: people above, agents below (the learner last), sub-agents around their lead, connections as ports", () => {
    const model = teamModel(NODES);
    expect(model.upper.map((n) => [n.id, n.name, n.sub])).toEqual([
      ["person:sam", "Sam Rivera", "Founder"],
      ["person:dana", "Dana Lee", "Head of growth"],
    ]);
    expect(model.lower.map((n) => n.id)).toEqual(["agent:@paid-ads", "agent:@mailer", "agent:@search", "agent:@numbers", "agent:@sage"]);
    expect(model.lower[0]!.satellites).toEqual([{ id: "agent:@keywords", name: "keywords" }]);
    expect(model.lower[0]!.sub).toBe("Mondays 9:00 am");
    expect(model.ports.map((p) => [p.id, p.sub])).toEqual([
      ["connection:Google Ads", "$760 of $900"],
      ["connection:Gmail", null],
    ]);
    expect(ringAgents(NODES.agents).map((a) => a.tag)).not.toContain("@keywords");
    // The whole thing lays out cleanly.
    expect(problems(layoutMap(model, sized(808)))).toEqual([]);
  });

  it("counts working, needing a person and held, leaving paused agents out", () => {
    expect(liveFigures(NODES)).toEqual({ working: 2, needsYou: 2, held: 1 });
    // From the states the map is drawing: in a replay, the replay's.
    expect(liveFigures(NODES, restingStates(NODES))).toEqual({ working: 0, needsYou: 0, held: 0 });
    expect(allPaused(NODES)).toBe(false);
    expect(allPaused({ ...NODES, agents: NODES.agents.map((a) => ({ ...a, paused: true })) })).toBe(true);
    expect(allPaused({ ...NODES, agents: [] })).toBe(false);
  });
});

describe("live map rules: events as pulses", () => {
  const layout = layoutMap(teamModel(NODES), sized(808));

  it("sends a pulse out when work starts and back when a report lands", () => {
    expect(pulseFor(event({ id: "a" }), layout)).toEqual({ key: "a", from: "tethr", to: "agent:@paid-ads", tone: "working" });
    expect(pulseFor(event({ id: "b", kind: "report", from: "agent:@paid-ads", to: "tethr", tone: "ok" }), layout)).toMatchObject({ from: "agent:@paid-ads", to: "tethr" });
    expect(pulseFor(event({ id: "c", kind: "card.made", from: "agent:@mailer", to: "person:sam", tone: "waiting" }), layout)).toMatchObject({ to: "person:sam", tone: "waiting" });
    expect(pulseFor(event({ id: "d", kind: "change", from: "agent:@paid-ads", to: "connection:Google Ads", tone: "ok" }), layout)).toMatchObject({ to: "connection:Google Ads" });
    // A sub-agent is on the map as its lead's satellite.
    expect(pulseFor(event({ id: "e", from: "agent:@paid-ads", to: "agent:@keywords" }), layout)).toMatchObject({ to: "agent:@keywords" });
  });

  it("has no motion for a hold, for something that stays in place, or for what isn't on the map", () => {
    expect(pulseFor(event({ id: "a", kind: "hold", from: "agent:@search", to: "agent:@search", tone: "bad" }), layout)).toBeNull();
    expect(pulseFor(event({ id: "b", kind: "hold", from: "agent:@search", to: "tethr", tone: "bad" }), layout)).toBeNull();
    expect(pulseFor(event({ id: "c", kind: "turn.ended", from: "tethr", to: "tethr", tone: "ok" }), layout)).toBeNull();
    expect(pulseFor(event({ id: "d", kind: "step", from: "tethr", to: "station:files", tone: "neutral" }), layout)).toBeNull();
    expect(pulseFor(event({ id: "e", kind: "step", from: "agent:@gone", to: "connection:Gmail", tone: "neutral" }), layout)).toBeNull();
  });
});

describe("live map rules: playing new events in order", () => {
  const e = (id: string, seconds: number) => event({ id, at: ago(seconds) });

  it("shows what is already there at once, then plays what is new, oldest first", () => {
    const first = takeIn(NEW_PLAYBACK, [e("b", 20), e("a", 30)], NOW);
    expect(first.queue).toEqual([]);
    expect(playNext(first).event).toBeNull();
    const second = takeIn(first, [e("d", 2), e("c", 5), e("b", 20), e("a", 30)], NOW + 3000);
    expect(second.queue.map((x) => x.id)).toEqual(["c", "d"]);
    // What waits isn't on show yet.
    expect(shownEvents([e("d", 2), e("c", 5), e("b", 20), e("a", 30)], second).map((x) => x.id)).toEqual(["b", "a"]);
    const played = playNext(second);
    expect(played.event!.id).toBe("c");
    expect(played.state.queue.map((x) => x.id)).toEqual(["d"]);
    // Another refresh while one still waits: it keeps its place, and nothing is queued twice.
    const third = takeIn(played.state, [e("f", 0), e("d", 2), e("c", 5), e("b", 20)], NOW + 6000);
    expect(third.queue.map((x) => x.id)).toEqual(["d", "f"]);
    expect(shownEvents([e("a", 1)], NEW_PLAYBACK).map((x) => x.id)).toEqual(["a"]);
  });

  it("doesn't replay a backlog: after being away, or with too much waiting, it shows the state at once", () => {
    const first = takeIn(NEW_PLAYBACK, [e("a", 30)], NOW);
    const away = takeIn(first, [e("c", 1), e("b", 2), e("a", 30)], NOW + PLAYBACK.staleMs + 1);
    expect(away.queue).toEqual([]);
    expect(away.known.has("c")).toBe(true);
    const flood = Array.from({ length: PLAYBACK.maxQueue + 1 }, (_v, i) => e(`n${i}`, i));
    expect(takeIn(first, [...flood, e("a", 30)], NOW + 3000).queue).toEqual([]);
    expect(takeIn(first, [...flood.slice(0, PLAYBACK.maxQueue), e("a", 30)], NOW + 3000).queue).toHaveLength(PLAYBACK.maxQueue);
    // Nothing is replayed afterwards either.
    expect(takeIn(away, [e("c", 1), e("b", 2), e("a", 30)], NOW + PLAYBACK.staleMs + 3000).queue).toEqual([]);
  });

  it("travels in under a second, with a short gap between events", () => {
    expect(PLAYBACK.travelMs).toBeLessThan(1000);
    expect(PLAYBACK.gapMs).toBeGreaterThanOrEqual(300);
  });
});

describe("live map rules: states from events", () => {
  const rest = restingStates(NODES);
  const after = (...events: Array<Partial<ActivityEvent>>) => statesAfter(rest, events.map((over, i) => event({ id: `e${i}`, ...over })));

  it("starts everyone idle, with paused agents still paused", () => {
    expect(rest["agent:@paid-ads"]).toMatchObject({ state: "idle", since: null, count: 0, paused: false });
    expect(rest["agent:@numbers"]!.paused).toBe(true);
    expect(rest.tethr!.state).toBe("idle");
  });

  it("works from a start to an end, and is held by a failure", () => {
    expect(after({})["agent:@paid-ads"]).toMatchObject({ state: "working", since: ago(10) });
    expect(after({}, { kind: "turn.ended", from: "agent:@paid-ads", to: "agent:@paid-ads", tone: "ok" })["agent:@paid-ads"]!.state).toBe("idle");
    expect(after({}, { kind: "turn.ended", from: "agent:@paid-ads", to: "agent:@paid-ads", tone: "bad" })["agent:@paid-ads"]!.state).toBe("held");
    expect(after({ kind: "hold", from: "agent:@search", to: "agent:@search", tone: "bad" })["agent:@search"]!.state).toBe("held");
  });

  it("leaves an agent waiting on a person until they answer", () => {
    const ask = { kind: "card.made" as const, from: "agent:@paid-ads", to: "person:dana", tone: "waiting" as const };
    const end = { kind: "turn.ended" as const, from: "agent:@paid-ads", to: "agent:@paid-ads", tone: "ok" as const };
    const answer = { kind: "card.decided" as const, from: "person:dana", to: "agent:@paid-ads", tone: "ok" as const };
    const asked = after({}, ask);
    // Still working while its turn runs; the person is already waited on.
    expect(asked["agent:@paid-ads"]!.state).toBe("working");
    expect(asked["person:dana"]).toMatchObject({ state: "waiting", count: 1 });
    const waiting = after({}, ask, end);
    expect(waiting["agent:@paid-ads"]!.state).toBe("waiting");
    const done = after({}, ask, end, answer);
    expect(done["agent:@paid-ads"]).toMatchObject({ state: "idle", count: 0 });
    expect(done["person:dana"]).toMatchObject({ state: "idle", count: 0 });
    // Two asks: one answer leaves one.
    expect(after(ask, { ...ask, kind: "question.asked" }, answer)["person:dana"]).toMatchObject({ state: "waiting", count: 1 });
    // A missing connection holds the agent until it's sorted.
    const held = after({ kind: "question.asked", from: "agent:@search", to: "person:sam", tone: "bad" });
    expect(held["agent:@search"]!.state).toBe("held");
    expect(after({ kind: "question.asked", from: "agent:@search", to: "person:sam", tone: "bad" }, { kind: "question.answered", from: "person:sam", to: "agent:@search", tone: "ok" })["agent:@search"]!.state).toBe("idle");
  });

  it("changes nothing for a step, a change or a report", () => {
    expect(after({ kind: "step" }, { kind: "change" }, { kind: "report", from: "agent:@paid-ads", to: "tethr" }, { kind: "joined" })).toEqual(rest);
    expect(applyEvent(rest, event({ id: "x", kind: "step" }))).toEqual(rest);
  });
});

describe("live map rules: the feed", () => {
  it("shows the newest sixteen rows, a run of the same step as one", () => {
    const step = (id: string, to = "station:files") => event({ id, kind: "step", from: "tethr", to, runId: "r1", tone: "neutral", text: "tethr read a file" });
    const rows = feedRows([step("s4"), step("s3"), step("s2"), event({ id: "t" }), step("s1"), step("w", "station:web")]);
    expect(rows.map((r) => [r.event.id, r.count])).toEqual([
      ["s4", 3],
      ["t", 1],
      ["s1", 1],
      ["w", 1],
    ]);
    // A step of another turn starts a new row.
    expect(feedRows([step("a"), { ...step("b"), runId: "r2" }]).map((r) => r.count)).toEqual([1, 1]);
    expect(feedRows(Array.from({ length: 40 }, (_v, i) => event({ id: `e${i}` })))).toHaveLength(FEED_ROWS);
    expect(FEED_ROWS).toBe(16);
  });

  it("sets names in medium weight, whole words only", () => {
    const names = namesOf(NODES);
    expect(names).toEqual(expect.arrayContaining(["tethr", "@paid-ads", "Paid Ads", "Sam Rivera"]));
    expect(emphasize("@paid-ads asked Sam Rivera to approve spending in Google Ads", names)).toEqual([
      { text: "@paid-ads", strong: true },
      { text: " asked ", strong: false },
      { text: "Sam Rivera", strong: true },
      { text: " to approve spending in Google Ads", strong: false },
    ]);
    expect(emphasize("Sam Rivera approved tethr's request", names).filter((p) => p.strong).map((p) => p.text)).toEqual(["Sam Rivera", "tethr"]);
    // Not inside another word, and a name with a symbol in it is taken as written.
    expect(emphasize("untethred sages", ["tethr", "sage"]).some((p) => p.strong)).toBe(false);
    expect(emphasize("C++ (dev) did it", ["C++ (dev)"])[0]).toEqual({ text: "C++ (dev)", strong: true });
    expect(emphasize("nothing here", [])).toEqual([{ text: "nothing here", strong: false }]);
  });

  it("opens the thing a row is about", () => {
    const company = "company-1";
    expect(eventHref(event({ id: "a", kind: "card.made", cardId: "card-9", threadId: company, runId: "r1" }), company, NODES)).toBe("/queue/card-9");
    // A decided card isn't on Needs you any more: its chat.
    expect(eventHref(event({ id: "a", kind: "card.decided", cardId: "card-9", threadId: company }), company, NODES)).toBe("/chat");
    expect(eventHref(event({ id: "b", threadId: company, runId: "r1" }), company, NODES)).toBe("/chat?focus=r1");
    expect(eventHref(event({ id: "c", threadId: "thread-@paid-ads", runId: "r2" }), company, NODES)).toBe("/chat?chat=thread-%40paid-ads&focus=r2");
    expect(eventHref(event({ id: "d", kind: "change", from: "person:sam", to: "agent:@mailer" }), company, NODES)).toBe("/chat?chat=thread-@mailer");
    expect(eventHref(event({ id: "e", kind: "change", from: "person:sam", to: "connection:Gmail" }), company, NODES)).toBeNull();
  });

  it("shows a time once for rows in the same minute", () => {
    const at = (iso: string) => ({ event: event({ id: iso, at: iso }), count: 1 });
    const rows = [at("2026-11-12T15:41:50.000Z"), at("2026-11-12T15:41:20.000Z"), at("2026-11-12T15:41:02.000Z"), at("2026-11-12T15:40:59.000Z"), at("2026-11-12T15:40:10.000Z"), at("2026-11-12T15:41:00.000Z")];
    // The first of each run carries the time; a later row in an earlier minute, then the same minute again, each start a run.
    expect(rowTimes(rows, "UTC")).toEqual(["3:41 pm", "", "", "3:40 pm", "", "3:41 pm"]);
    expect(rowTimes([], "UTC")).toEqual([]);
  });

  it("writes a time as a short clock", () => {
    expect(clockTime("2026-11-12T15:41:00.000Z", "UTC")).toBe("3:41 pm");
    expect(clockTime("2026-11-12T09:05:00.000Z", "UTC")).toBe("9:05 am");
    expect(clockTime("not a date")).toBe("");
  });

  it("ticks the last hour, oldest first", () => {
    const events = [event({ id: "now", at: ago(0) }), event({ id: "half", at: ago(1800), tone: "bad" }), event({ id: "old", at: ago(3700) }), event({ id: "ahead", at: new Date(NOW + 5000).toISOString() })];
    expect(stripTicks(events, NOW)).toEqual([
      { id: "half", at: 0.5, tone: "bad" },
      { id: "now", at: 1, tone: "working" },
    ]);
    expect(lastHour(events, NOW).map((x) => x.id)).toEqual(["half", "now"]);
  });
});

describe("live map rules: the phone, the view switch and the words for the map", () => {
  it("has no map on a phone, and stacks the feed under it when narrow", () => {
    expect([320, 639, 640, 999, 1000, 1400].map(liveArrangement)).toEqual(["phone", "phone", "stacked", "stacked", "wide", "wide"]);
  });

  it("shows a chip for tethr, each person and every agent, with its dot", () => {
    expect(liveChips(NODES).map((c) => [c.name, c.tone, c.count])).toEqual([
      ["tethr", "live", 0],
      ["Sam Rivera", "warn", 2],
      ["Dana Lee", null, 0],
      ["Paid Ads", "live", 0],
      ["keywords", null, 0],
      ["Sage", null, 0],
      ["mailer", "warn", 1],
      ["search", "bad", 0],
      ["numbers", "paused", 0],
    ]);
  });

  it("opens on Live on a wide screen, and on what this device chose last", () => {
    expect(teamViewFor(null, 1280)).toBe("live");
    expect(teamViewFor(null, 390)).toBe("chart");
    expect(teamViewFor("chart", 1280)).toBe("chart");
    expect(teamViewFor("live", 390)).toBe("live");
    expect(teamViewFor("galaxy", 1280)).toBe("live");
  });

  it("names every node in full for a screen reader", () => {
    const say = (tag: string) => agentAria(NODES.agents.find((a) => a.tag === tag)!, NODES, NOW);
    expect(say("@paid-ads")).toBe("@paid-ads, working for 3 minutes, waiting on nobody");
    expect(say("@mailer")).toBe("@mailer, waiting for 12 minutes, waiting on Sam Rivera");
    expect(say("@search")).toBe("@search, held: waiting on Search Console, waiting on Search Console");
    expect(say("@numbers")).toBe("@numbers, paused, waiting on nobody");
    expect(say("@keywords")).toBe("@keywords, idle, waiting on nobody");
    expect(personAria(NODES.people[0]!)).toBe("Sam Rivera, Founder, 2 things waiting on them");
    expect(personAria(NODES.people[1]!)).toBe("Dana Lee, Head of growth, nothing waiting on them");
    expect(tethrAria(NODES, NOW)).toBe("tethr, working for 40 seconds, its chat 40% full");
    expect(connectionAria(NODES.connections[0]!)).toBe("Google Ads, run by @paid-ads, $760 of $900 this month");
    expect(connectionAria(NODES.connections[1]!)).toBe("Gmail");
    expect(mapAlt(NODES)).toBe("The team as a map: tethr at the centre, 2 people, 6 agents, 2 connections. 2 working, 2 waiting on a person, 1 held.");
  });
});

describe("live map rules: the same map for one chat", () => {
  const steps = [
    { tool: "Read", decision: "Reading notes.md", status: "ok", at: ago(30), toolUseId: "t1" },
    { tool: "mcp__claude_ai_Gmail__search_threads", actorTag: "Gmail", decision: "Gmail: search threads SECRET", status: "ok", at: ago(20), toolUseId: "t2" },
    { tool: "mcp__claude_ai_Gmail__send_message", actorTag: "Gmail", decision: "Email to jane@x.com", status: "blocked", at: ago(10), toolUseId: "t3" },
    { tool: "WebFetch", decision: "Opening example.com/secret/path", status: "running", at: ago(2), toolUseId: "t4" },
  ];
  const chat = chatMap(steps, { id: "tethr", name: "tethr" }, true, ago(40));

  it("puts the stations a chat can touch around the ring and the connections it used below", () => {
    expect(chat.model.upper.map((n) => n.name)).toEqual(["Memory", "Files", "The web", "You", "The team", "Skills", "Approvals"]);
    expect(chat.model.lower.map((n) => [n.id, n.name])).toEqual([["connection:Gmail", "Gmail"]]);
    expect(chat.model.ports).toEqual([]);
    const more = chatMap([...steps, { tool: "mcp__tethr__goals_list", status: "ok", at: ago(1) }, { tool: "ToolSearch", status: "ok", at: ago(1) }], { id: "tethr", name: "tethr" }, true, null);
    expect(more.model.upper.map((n) => n.name)).toEqual(["Goals", "Memory", "Files", "The web", "You", "The team", "Skills", "Approvals", "Tools"]);
    expect(chatMap([], { id: "agent:@scout", name: "@scout" }, false, null).model.lower).toEqual([]);
  });

  it("sends each step out and back, and marks where it was stopped", () => {
    expect(chat.events.map((e) => [e.id, e.from, e.to, e.tone])).toEqual([
      ["step:t4:out", "tethr", "station:web", "working"],
      ["step:t3:out", "tethr", "station:approvals", "bad"],
      ["step:t2:back", "connection:Gmail", "tethr", "ok"],
      ["step:t2:out", "tethr", "connection:Gmail", "working"],
      ["step:t1:back", "station:files", "tethr", "ok"],
      ["step:t1:out", "tethr", "station:files", "working"],
    ]);
    expect(chat.states.tethr).toMatchObject({ state: "working", since: ago(40) });
    expect(chat.states["station:web"]!.state).toBe("working");
    expect(chat.states["station:approvals"]!.state).toBe("held");
    expect(chat.states["station:files"]!.state).toBe("idle");
    // The feed: one row per step, toned by how it ended. A station counts how often it was touched.
    expect(chat.rows.map((e) => [e.text, e.tone])).toEqual([
      ["tethr opened example.com", "working"],
      ["tethr was stopped at the approval gate: Gmail", "bad"],
      ["tethr used Gmail: search threads", "neutral"],
      ["tethr read notes.md", "neutral"],
    ]);
    expect(chat.states["station:files"]!.count).toBe(1);
    expect(chat.states["station:memory"]).toBeUndefined();
    // Names only here too.
    expect(JSON.stringify(chat)).not.toMatch(/SECRET|jane|secret\/path/);
  });
});

describe("live map rules: the preview", () => {
  const script = demoScript();
  const nodeIds = (nodes: ActivityNodes) => new Set(["tethr", ...nodes.people.map((p) => `person:${p.id}`), ...nodes.agents.map((a) => `agent:${a.tag}`), ...nodes.connections.map((c) => `connection:${c.label}`)]);

  it("is a script of valid events between nodes that exist, in order", () => {
    const ids = nodeIds(script.nodes);
    expect(script.beats.length).toBeGreaterThan(15);
    for (const beat of script.beats) {
      expect(ACTIVITY_KINDS).toContain(beat.kind);
      expect(ids.has(beat.from), beat.text).toBe(true);
      expect(ids.has(beat.to), beat.text).toBe(true);
      expect(["neutral", "working", "waiting", "bad", "ok"]).toContain(beat.tone);
      expect(beat.text.length).toBeGreaterThan(10);
      expect(beat.at).toBeLessThan(script.loopMs);
    }
    const times = script.beats.map((b) => b.at);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    // Never two at once, so the map plays them one by one.
    expect(Math.min(...times.slice(1).map((t, i) => t - times[i]!))).toBeGreaterThanOrEqual(1000);
  });

  it("gives a frame like the server's: events newest first with unique ids, and states that follow them", () => {
    const frame = demoFrame(script, 30_000, NOW);
    expect(frame.now).toBe(new Date(NOW).toISOString());
    const times = frame.events.map((e) => Date.parse(e.at));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(new Set(frame.events.map((e) => e.id)).size).toBe(frame.events.length);
    expect(times.every((t) => t <= NOW)).toBe(true);
    // At 30 seconds: the approval has come back, @paid-ads works on its follow-up, @outreach is on its task.
    const state = (tag: string) => frame.nodes.agents.find((a) => a.tag === tag)!.state;
    expect([state("@paid-ads"), state("@outreach"), state("@keywords"), state("@search")]).toEqual(["working", "working", "idle", "idle"]);
    expect(frame.nodes.people.map((p) => p.waiting)).toEqual([0, 0, 0]);
    // The map lays out cleanly, and the frame's events all travel between nodes on it.
    expect(problems(layoutMap(teamModel(frame.nodes), sized(808)))).toEqual([]);
  });

  it("shows waiting on a person, a hold and a paused agent along the way", () => {
    const at = (ms: number) => demoFrame(script, ms, NOW).nodes;
    const waiting = at(21_000);
    expect(waiting.agents.find((a) => a.tag === "@paid-ads")).toMatchObject({ state: "waiting", waitsOn: { kind: "person", id: "noor" } });
    expect(waiting.people.find((p) => p.id === "noor")!.waiting).toBe(1);
    const held = at(39_000);
    expect(held.agents.find((a) => a.tag === "@search")).toMatchObject({ state: "held", why: "Waiting on Search Console" });
    expect(at(1_000).agents.every((a) => a.state === "idle")).toBe(true);
    expect(at(1_000).agents.find((a) => a.tag === "@numbers")!.paused).toBe(true);
    expect(at(2_000).tethr.running).toBe(true);
    expect(at(7_000).tethr.running).toBe(false);
    // The ad account's planned spend follows the changes.
    expect([at(1_000), at(15_000), at(32_000)].map((n) => n.connections[0]!.planned)).toEqual([912, 760, 880]);
  });

  it("loops: the next round starts fresh and earlier rounds stay in the feed", () => {
    const second = demoFrame(script, script.loopMs + 2_000, NOW);
    expect(second.nodes.agents.every((a) => a.state === "idle")).toBe(true);
    expect(second.nodes.tethr.running).toBe(true);
    expect(second.events[0]!.text).toBe("tethr started on a message from Ada Park");
    expect(second.events.some((e) => e.id.startsWith("demo:0:"))).toBe(true);
    // The last hour has ticks from before the preview began.
    expect(stripTicks(demoFrame(script, 0, NOW).events, NOW).length).toBeGreaterThan(10);
    expect(demoFrame(script, -5, NOW).events.every((e) => e.id.startsWith("demo:earlier:"))).toBe(true);
  });
});
