// The live team map's layout (phase 30b). Pure: a model (who is on the map)
// and a panel size in, positions out, in pixels of that panel. tethr sits at
// the centre; people on the upper arc of one orbit ring and agents on its lower
// arc, each on a spoke; a lead's sub-agents as small satellites on its far
// side; the connections agents can change as ports on a second, fainter ring at
// the left and right. Labels sit outward from their node, anchored by side, so
// none crosses a spoke; when the ring is crowded the sub-line drops first, then
// names shorten.
//
// The chat's own map uses the same code with a different shape: the stations a
// turn touches around the ring, the connections it used on the lower arc.

export interface Size {
  width: number;
  height: number;
}
export interface Point {
  x: number;
  y: number;
}
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One thing on the map: a person, an agent, a station, a connection. */
export interface MapItem {
  id: string;
  name: string;
  /** Its quiet second line (a person's title, an agent's schedule). */
  sub: string | null;
  /** A lead's sub-agents. */
  satellites?: Array<{ id: string; name: string }>;
}

export interface MapModel {
  centre: MapItem;
  /** The upper arc, left to right. */
  upper: MapItem[];
  /** The lower arc, left to right. */
  lower: MapItem[];
  /** The side ports. */
  ports: MapItem[];
}

/** Where the arcs run, in degrees (0 is right, 90 is down), and how the centre is labelled. */
export interface MapShape {
  upper: readonly [from: number, to: number];
  lower: readonly [from: number, to: number];
  /** Room kept beyond the orbit for nodes and their labels, in pixels: at each side, above and below. */
  clear: { side: number; above: number; below: number };
  /** How far down the panel the centre sits, 0 to 1. */
  centreAt: number;
  centreLabel: boolean;
}

/**
 * People above, agents below; the sides are kept for the ports. The centre sits
 * a little above the middle: the lower arc carries sub-agents and labels that
 * may stack a few rows deep, and the key sits under it.
 */
export const TEAM_SHAPE: MapShape = { upper: [-144, -36], lower: [144, 36], clear: { side: 132, above: 70, below: 110 }, centreAt: 0.445, centreLabel: true };
/** Stations around most of the ring, the connections a turn used along the bottom; short names, one line each. */
export const CHAT_SHAPE: MapShape = { upper: [-200, 20], lower: [136, 44], clear: { side: 104, above: 48, below: 52 }, centreAt: 0.5, centreLabel: false };

export const MAP_LIMITS = {
  /** Sub-agents drawn around a lead; the rest show as "+n". */
  satellites: 4,
  /** Ports drawn on each side; the rest show as one "+n more". */
  portsPerSide: 3,
  /** Under this width there is no map: figures, chips and the feed instead. */
  minWidth: 640,
} as const;

const CENTRE_R = 34;
const NODE_R = { min: 12, max: 22 } as const;
const PORT_R = 12;
const SATELLITE_R = { min: 4, max: 5.5 } as const;
const MAX_STEP = 34;
const PORT_STEP = 13;
const EDGE = 6;
/** Between the orbit and the ports' ring: as much as the panel's width leaves, within these. */
const PORT_GAP = { min: 56, max: 92 } as const;
/** From a port's centre outward: its own half, a gap, its label, the panel's edge. */
const PORT_LABEL = { offset: 21, width: 96 } as const;
const PORT_REACH = PORT_LABEL.offset + PORT_LABEL.width + EDGE;

const LABEL = { maxW: 116, minW: 44, h1: 15, h2: 28, row: 17, pad: 8, gap: 4 } as const;
/** A label's box is its line box: two labels may share a pixel of leading, never more. */
export const LABEL_SHARED_LEADING = -1;
const ROWS = [0, 1, 2, 3];
/** A sub-line is set in a 10px monospace: every character is as wide as the next. */
const SUB_CHAR = 6.1;

export type LabelAlign = "start" | "middle" | "end";

export interface LabelBox extends Rect {
  align: LabelAlign;
  lines: 1 | 2;
  /** How many rows out from its node it sits (0: right against it). */
  row: number;
  /** It got less room than it asked for, so its name may end in an ellipsis. */
  squeezed: boolean;
  /** A label that sits a row or more out is joined to its node by a faint line. */
  leader: Spoke | null;
}

export type PlacedKind = "centre" | "upper" | "lower" | "satellite" | "port";

export interface PlacedNode {
  id: string;
  kind: PlacedKind;
  x: number;
  y: number;
  r: number;
  /** Degrees from the centre (a satellite's is its lead's). */
  angle: number;
  name: string;
  sub: string | null;
  label: LabelBox | null;
  /** A satellite's lead. */
  parent?: string;
}

export interface Spoke {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface MapLayout {
  size: Size;
  centre: Point;
  centreR: number;
  ringR: number;
  /** The ports' ring, or null when there are no ports. */
  outerR: number | null;
  nodes: PlacedNode[];
  spokes: Spoke[];
  /** The stretches of the outer ring drawn behind the ports, in degrees. */
  portArcs: Array<{ from: number; to: number }>;
  /** "+n" beside a lead with more sub-agents than are drawn. */
  more: Array<{ parent: string; x: number; y: number; count: number }>;
  /** Things that aren't drawn themselves, by the node that stands for them (a hidden sub-agent: its lead). */
  alias: Record<string, string>;
}

const rad = (deg: number) => (deg * Math.PI) / 180;
const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));
const polar = (c: Point, r: number, deg: number): Point => ({ x: c.x + r * Math.cos(rad(deg)), y: c.y + r * Math.sin(rad(deg)) });
const round = (n: number) => Math.round(n * 10) / 10;

/** The map's height for its panel's width. */
export function mapHeight(width: number): number {
  return Math.round(clamp(width * 0.78, 450, 660));
}

/** Do two boxes come within `gapX` pixels across and `gapY` down of each other? (A negative gap lets them share that much.) */
export function overlaps(a: Rect, b: Rect, gapX = 0, gapY = gapX): boolean {
  return a.x < b.x + b.w + gapX && b.x < a.x + a.w + gapX && a.y < b.y + b.h + gapY && b.y < a.y + a.h + gapY;
}

const squareOf = (p: Point, r: number): Rect => ({ x: p.x - r, y: p.y - r, w: 2 * r, h: 2 * r });

export interface Circle extends Point {
  r: number;
}

/** Does a circle come within `gap` pixels of a rectangle? */
export function circleTouches(circle: Circle, rect: Rect, gap = 0): boolean {
  const nearX = clamp(circle.x, rect.x, rect.x + rect.w);
  const nearY = clamp(circle.y, rect.y, rect.y + rect.h);
  return Math.hypot(circle.x - nearX, circle.y - nearY) < circle.r + gap;
}

/** The angles of `n` things spread evenly on an arc, centred on its middle, in the arc's own direction. */
export function arcAngles(n: number, arc: readonly [number, number]): number[] {
  if (n <= 0) return [];
  const [from, to] = arc;
  const middle = (from + to) / 2;
  const span = to - from;
  const step = n > 1 ? Math.sign(span) * Math.min(MAX_STEP, Math.abs(span) / (n - 1)) : 0;
  return Array.from({ length: n }, (_v, i) => middle + (i - (n - 1) / 2) * step);
}

/** A ring node's radius: as large as its neighbours leave room for. */
function nodeRadius(angles: number[], ringR: number): number {
  if (angles.length < 2) return NODE_R.max;
  const chord = 2 * ringR * Math.sin(rad(Math.abs(angles[1]! - angles[0]!) / 2));
  return clamp(chord / 2 - 6, NODE_R.min, NODE_R.max);
}

function ringRadius(size: Size, centre: Point, shape: MapShape, hasPorts: boolean): number {
  const above = centre.y - shape.clear.above;
  const below = size.height - centre.y - shape.clear.below;
  const side = size.width / 2 - (hasPorts ? PORT_GAP.min + PORT_REACH : shape.clear.side);
  return Math.round(clamp(Math.min(above, below, side), 96, 236));
}

// ---- labels ---------------------------------------------------------------------------

interface Want {
  id: string;
  anchor: Point;
  h: LabelAlign;
  v: "top" | "middle" | "bottom";
  name: string;
  sub: string | null;
}

/** One character of a 12px medium name, near enough: wide letters, capitals, digits, narrow letters, the rest. */
function charWidth(ch: string): number {
  if (/[mwMW@]/.test(ch)) return 10.2;
  if (/[A-Z]/.test(ch)) return 8.2;
  if (/[0-9]/.test(ch)) return 7.2;
  return /[iljtfr.,:;'!| ]/.test(ch) ? 4.2 : 7;
}

/** How wide a name is drawn, estimated a little generously so it isn't cut short. */
export function nameWidth(name: string): number {
  return Math.ceil([...name].reduce((width, ch) => width + charWidth(ch), 0)) + 3;
}
const subWidth = (sub: string) => Math.ceil(sub.length * SUB_CHAR) + 2;

/** Where a label sits against its anchor: outward by side, and outward by row when rows stack. */
function boxAt(want: Want, w: number, lines: 1 | 2, row: number): Rect {
  const h = lines === 2 ? LABEL.h2 : LABEL.h1;
  const outward = want.v === "bottom" ? -1 : 1;
  const x = want.h === "start" ? want.anchor.x : want.h === "end" ? want.anchor.x - w : want.anchor.x - w / 2;
  const y = want.v === "top" ? want.anchor.y : want.v === "bottom" ? want.anchor.y - h : want.anchor.y - h / 2;
  return { x: round(x), y: round(y + outward * row * LABEL.row), w, h };
}

/** What a label must keep clear of: the nodes (round), the ports and "+n" marks, and the labels already written. */
interface Taken {
  circles: Circle[];
  marks: Rect[];
  labels: Rect[];
}

/** From where the label would have sat, straight out to where it sits. */
function leaderTo(want: Want, box: Rect): Spoke {
  const x = round(clamp(want.anchor.x, box.x + 2, box.x + box.w - 2));
  const y2 = want.v === "bottom" ? box.y + box.h + 1 : box.y - 1;
  return { id: want.id, x1: x, y1: round(want.anchor.y), x2: x, y2: round(y2) };
}

interface Placing {
  boxes: Map<string, LabelBox>;
  /** Some label had to move out a row or lose part of its name. */
  strained: boolean;
}

/**
 * Place a group's labels, in order, each in the first spot that is free: its
 * full width where it sits, else a little narrower, else out a row. Deterministic.
 */
function placeLabels(wants: Want[], taken: Taken, bounds: Rect, lines: 1 | 2, middleCap: number = LABEL.maxW): Placing {
  const boxes = new Map<string, LabelBox>();
  const placed: Rect[] = [];
  let strained = false;
  for (const want of wants) {
    const two = lines === 2 && !!want.sub;
    const cap = want.h === "middle" ? middleCap : LABEL.maxW;
    const full = Math.max(LABEL.minW, Math.min(cap, Math.max(nameWidth(want.name), two ? subWidth(want.sub!) : 0)));
    const widths = [full, ...[96, 80, 64, 52, LABEL.minW].filter((w) => w < full)];
    const tries = ROWS.flatMap((row) => widths.map((w) => ({ row, w, cost: row * 30 + (full - w) }))).sort((a, b) => a.cost - b.cost);
    const fit = tries.find(({ row, w }) => {
      const box = boxAt(want, w, two ? 2 : 1, row);
      const inside = box.x >= bounds.x && box.y >= bounds.y && box.x + box.w <= bounds.x + bounds.w && box.y + box.h <= bounds.y + bounds.h;
      const apart = (other: Rect) => !overlaps(box, other, LABEL.gap, LABEL_SHARED_LEADING);
      const free = placed.every(apart) && taken.labels.every(apart) && !taken.marks.some((m) => overlaps(box, m, 2)) && !taken.circles.some((c) => circleTouches(c, box, 3));
      return inside && free;
    });
    if (!fit) {
      strained = true;
      continue;
    }
    const box = boxAt(want, fit.w, two ? 2 : 1, fit.row);
    placed.push(box);
    const squeezed = fit.w < Math.min(LABEL.maxW, nameWidth(want.name));
    boxes.set(want.id, { ...box, align: want.h, lines: two ? 2 : 1, row: fit.row, squeezed, leader: fit.row > 0 ? leaderTo(want, box) : null });
    if (fit.row > 0 || fit.w < full || squeezed) strained = true;
  }
  return { boxes, strained };
}

/**
 * A group's labels with both lines when they all fit as they are, else names
 * only. On a crowded arc the names under (or over) the middle are held to two
 * neighbours' width, so they alternate between two rows instead of stacking deep.
 */
function placeGroup(wants: Want[], taken: Taken, bounds: Rect, spacing = Infinity): Map<string, LabelBox> {
  const both = placeLabels(wants, taken, bounds, 2);
  if (!both.strained) return both.boxes;
  const middleCap = clamp(Math.floor(2 * spacing) - LABEL.gap, LABEL.minW, LABEL.maxW);
  return placeLabels(wants, taken, bounds, 1, middleCap).boxes;
}

/** A ring node's label: outward along its spoke, anchored by the side it is on. */
function ringWant(node: PlacedNode, centre: Point, reach: number): Want {
  const cos = Math.cos(rad(node.angle));
  const sin = Math.sin(rad(node.angle));
  return {
    id: node.id,
    anchor: polar(centre, reach, node.angle),
    h: cos > 0.38 ? "start" : cos < -0.38 ? "end" : "middle",
    v: sin > 0.38 ? "top" : sin < -0.38 ? "bottom" : "middle",
    name: node.name,
    sub: node.sub,
  };
}

// ---- nodes ----------------------------------------------------------------------------

interface Satellites {
  nodes: PlacedNode[];
  more: MapLayout["more"];
  alias: Record<string, string>;
  /** How far from the centre the lead's label has to start to clear them. */
  reach: number;
}

const degrees = (radians: number) => (radians * 180) / Math.PI;

/**
 * A lead's sub-agents: small dots on an arc around it, on the side away from
 * the centre, kept inside the lead's own slice of the ring. Four at most, fewer
 * when the ring is crowded; the rest are counted beside them.
 */
function satellitesOf(lead: PlacedNode, item: MapItem, centre: Point, ringR: number, chord: number): Satellites {
  const all = item.satellites ?? [];
  if (!all.length) return { nodes: [], more: [], alias: {}, reach: ringR + lead.r + LABEL.pad };
  const distance = lead.r + 13;
  const sideways = Math.max(0, Math.min(chord / 2 - 1, distance) - SATELLITE_R.min);
  const widest = 2 * degrees(Math.asin(clamp(sideways / distance, 0, 1)));
  const closest = 2 * degrees(Math.asin((SATELLITE_R.min + 0.75) / distance));
  const shown = all.slice(0, Math.min(MAP_LIMITS.satellites, Math.floor(widest / closest) + 1));
  const step = shown.length > 1 ? Math.min(34, widest / (shown.length - 1)) : 0;
  const spacing = shown.length > 1 ? 2 * distance * Math.sin(rad(step / 2)) : Infinity;
  const r = clamp(spacing / 2 - 0.75, SATELLITE_R.min, SATELLITE_R.max);
  const nodes = shown.map((s, i): PlacedNode => {
    const at = polar(lead, distance, lead.angle + (i - (shown.length - 1) / 2) * step);
    return { id: s.id, kind: "satellite", x: round(at.x), y: round(at.y), r, angle: lead.angle, name: s.name, sub: null, label: null, parent: lead.id };
  });
  const hidden = all.length - shown.length;
  const markAt = polar(centre, ringR + distance + r + 9, lead.angle);
  return {
    nodes,
    more: hidden > 0 ? [{ parent: lead.id, x: round(markAt.x), y: round(markAt.y), count: hidden }] : [],
    alias: Object.fromEntries(all.slice(shown.length).map((s) => [s.id, lead.id])),
    reach: ringR + distance + r + (hidden > 0 ? 24 : 5),
  };
}

interface PortSlot {
  item: MapItem;
  side: -1 | 1;
  offset: number;
}

/** The ports' places: left and right in turn, the middle of each side first; past six, the last stands for the rest. */
function portSlots(ports: MapItem[]): PortSlot[] {
  const capacity = MAP_LIMITS.portsPerSide * 2;
  const overflow = ports.length - capacity;
  const shown = overflow > 0 ? [...ports.slice(0, capacity - 1), { id: "ports:more", name: `+${overflow + 1} more`, sub: null }] : ports;
  const offsets = [0, -PORT_STEP, PORT_STEP];
  return shown.map((item, i) => ({ item, side: i % 2 === 0 ? -1 : 1, offset: offsets[Math.floor(i / 2)]! }));
}

function placePort(slot: PortSlot, centre: Point, outerR: number): PlacedNode {
  const x = centre.x + slot.side * outerR * Math.cos(rad(slot.offset));
  const y = centre.y + outerR * Math.sin(rad(slot.offset));
  const angle = slot.side === 1 ? slot.offset : 180 - slot.offset;
  return { id: slot.item.id, kind: "port", x: round(x), y: round(y), r: PORT_R, angle, name: slot.item.name, sub: slot.item.sub, label: null };
}

/** A port is a small rounded rectangle, wider than it is tall. */
export const PORT_SIZE = { w: 30, h: 18 } as const;
export const portBox = (p: Point): Rect => ({ x: p.x - PORT_SIZE.w / 2, y: p.y - PORT_SIZE.h / 2, w: PORT_SIZE.w, h: PORT_SIZE.h });
/** The room a "+n" mark takes. */
export const moreBox = (m: Point): Rect => ({ x: m.x - 10, y: m.y - 7, w: 20, h: 14 });

function portArcs(slots: PortSlot[]): MapLayout["portArcs"] {
  return ([-1, 1] as const).flatMap((side) => {
    const offsets = slots.filter((s) => s.side === side).map((s) => s.offset);
    if (!offsets.length) return [];
    const reach = Math.max(...offsets.map(Math.abs)) + 9;
    const axis = side === 1 ? 0 : 180;
    return [{ from: axis - reach, to: axis + reach }];
  });
}

function placeArc(items: MapItem[], kind: "upper" | "lower", arc: readonly [number, number], centre: Point, ringR: number): PlacedNode[] {
  const angles = arcAngles(items.length, arc);
  const r = nodeRadius(angles, ringR);
  return items.map((item, i): PlacedNode => {
    const at = polar(centre, ringR, angles[i]!);
    return { id: item.id, kind, x: round(at.x), y: round(at.y), r, angle: angles[i]!, name: item.name, sub: item.sub, label: null };
  });
}

const chordOf = (nodes: PlacedNode[], ringR: number) => (nodes.length > 1 ? 2 * ringR * Math.sin(rad(Math.abs(nodes[1]!.angle - nodes[0]!.angle) / 2)) : Infinity);

/** Lay the map out for a panel of this size. */
export function layoutMap(model: MapModel, size: Size, shape: MapShape = TEAM_SHAPE): MapLayout {
  const centre: Point = { x: round(size.width / 2), y: round(size.height * shape.centreAt) };
  const slots = portSlots(model.ports);
  const ringR = ringRadius(size, centre, shape, slots.length > 0);
  const outerR = slots.length ? ringR + clamp(size.width / 2 - ringR - PORT_REACH, PORT_GAP.min, PORT_GAP.max) : null;
  const bounds: Rect = { x: EDGE, y: EDGE, w: size.width - 2 * EDGE, h: size.height - 2 * EDGE };

  const centreNode: PlacedNode = { id: model.centre.id, kind: "centre", x: centre.x, y: centre.y, r: CENTRE_R, angle: 0, name: model.centre.name, sub: model.centre.sub, label: null };
  const upper = placeArc(model.upper, "upper", shape.upper, centre, ringR);
  const lower = placeArc(model.lower, "lower", shape.lower, centre, ringR);
  const chord = chordOf(lower, ringR);
  const satellites = lower.map((node, i) => satellitesOf(node, model.lower[i]!, centre, ringR, chord));
  const ports = slots.map((slot) => placePort(slot, centre, outerR!));
  const dots = satellites.flatMap((s) => s.nodes);
  const more = satellites.flatMap((s) => s.more);

  // Everything a label must keep clear of: every node, the ports and the "+n" marks.
  const taken: Taken = {
    circles: [{ ...centre, r: CENTRE_R + 6 }, ...upper, ...lower, ...dots],
    marks: [...ports.map(portBox), ...more.map(moreBox)],
    labels: [],
  };
  const labels = new Map<string, LabelBox>();
  const keep = (boxes: Map<string, LabelBox>) => {
    for (const [id, box] of boxes) {
      labels.set(id, box);
      taken.labels.push(box);
    }
  };
  if (shape.centreLabel) keep(placeGroup([{ id: centreNode.id, anchor: { x: centre.x + CENTRE_R + 12, y: centre.y }, h: "start", v: "middle", name: centreNode.name, sub: centreNode.sub }], taken, bounds));
  // A port's label sits beside it, on the side away from the centre, so the ports' ring runs through ports only.
  keep(placeGroup(ports.map((p): Want => ({ id: p.id, anchor: { x: p.x + Math.sign(p.x - centre.x) * PORT_LABEL.offset, y: p.y }, h: p.x < centre.x ? "end" : "start", v: "middle", name: p.name, sub: p.sub })), taken, bounds));
  keep(placeGroup(upper.map((n) => ringWant(n, centre, ringR + n.r + LABEL.pad)), taken, bounds, chordOf(upper, ringR)));
  keep(placeGroup(lower.map((n, i) => ringWant(n, centre, satellites[i]!.reach)), taken, bounds, chord));

  const nodes = [centreNode, ...upper, ...lower, ...dots, ...ports].map((n) => ({ ...n, label: labels.get(n.id) ?? null }));
  const spokes = [...upper, ...lower].map((n): Spoke => {
    const from = polar(centre, CENTRE_R + 9, n.angle);
    const to = polar(centre, ringR - n.r - 5, n.angle);
    return { id: n.id, x1: round(from.x), y1: round(from.y), x2: round(to.x), y2: round(to.y) };
  });
  return { size, centre, centreR: CENTRE_R, ringR, outerR, nodes, spokes, portArcs: portArcs(slots), more, alias: Object.assign({}, ...satellites.map((s) => s.alias)) };
}

/** The node an id is drawn as: itself, or the node that stands for it. */
export function nodeAt(layout: MapLayout, id: string): PlacedNode | null {
  const target = layout.alias[id] ?? id;
  return layout.nodes.find((n) => n.id === target) ?? null;
}

// ---- routes: where a pulse travels ------------------------------------------------------

export interface Route {
  /** An SVG path from one node's edge to the other's. */
  d: string;
  from: PlacedNode;
  to: PlacedNode;
  /** A straight spoke, or a gentle curve between two things on the rings. */
  shape: "spoke" | "curve";
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** A point `by` pixels from `a` toward `b`. */
function toward(a: Point, b: Point, by: number): Point {
  const d = distance(a, b) || 1;
  return { x: a.x + ((b.x - a.x) / d) * by, y: a.y + ((b.y - a.y) / d) * by };
}

/** How far the centre is from the straight line between two points (0 when it runs through it). */
function centreClearance(a: Point, b: Point, centre: Point): number {
  const length = distance(a, b) || 1;
  const t = clamp(((centre.x - a.x) * (b.x - a.x) + (centre.y - a.y) * (b.y - a.y)) / (length * length), 0, 1);
  return distance(centre, { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
}

/**
 * The path between two nodes: straight along the spoke when one end is the
 * centre (or a sub-agent and its lead), else a gentle curve that bows away
 * from the centre, far enough to pass around it.
 */
export function routeBetween(layout: MapLayout, fromId: string, toId: string): Route | null {
  const from = nodeAt(layout, fromId);
  const to = nodeAt(layout, toId);
  if (!from || !to || from.id === to.id) return null;
  const start = toward(from, to, from.r + 4);
  const end = toward(to, from, to.r + 4);
  const straight = from.kind === "centre" || to.kind === "centre" || from.parent === to.id || to.parent === from.id;
  if (straight) return { d: `M ${round(start.x)} ${round(start.y)} L ${round(end.x)} ${round(end.y)}`, from, to, shape: "spoke" };
  const middle: Point = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  const clearance = centreClearance(start, end, layout.centre);
  const needed = layout.centreR + 18;
  const bow = Math.max(Math.min(64, distance(start, end) * 0.2), clearance < needed ? 2 * (needed - clearance) + 12 : 0);
  // Away from the centre; a line that runs straight through it bows to one side.
  const out = { x: middle.x - layout.centre.x, y: middle.y - layout.centre.y };
  const length = Math.hypot(out.x, out.y);
  const span = distance(start, end) || 1;
  const unit = length > 1 ? { x: out.x / length, y: out.y / length } : { x: (end.y - start.y) / span, y: -(end.x - start.x) / span };
  const control: Point = { x: middle.x + unit.x * bow, y: middle.y + unit.y * bow };
  return { d: `M ${round(start.x)} ${round(start.y)} Q ${round(control.x)} ${round(control.y)} ${round(end.x)} ${round(end.y)}`, from, to, shape: "curve" };
}

/** An arc of a ring as an SVG path, from one angle to another (degrees). */
export function arcPath(centre: Point, r: number, from: number, to: number): string {
  const a = polar(centre, r, from);
  const b = polar(centre, r, to);
  const large = Math.abs(to - from) > 180 ? 1 : 0;
  return `M ${round(a.x)} ${round(a.y)} A ${r} ${r} 0 ${large} ${to > from ? 1 : 0} ${round(b.x)} ${round(b.y)}`;
}

// ---- where the floating card goes -------------------------------------------------------

export const CARD = { w: 272, h: 208, inset: 12 } as const;

/** The details card sits in the lower left, unless the node it is about would be under it. */
export function cardCorner(layout: MapLayout, selectedId: string | null): "left" | "right" {
  const node = selectedId ? nodeAt(layout, selectedId) : null;
  if (!node) return "left";
  const left: Rect = { x: CARD.inset, y: layout.size.height - CARD.inset - CARD.h, w: CARD.w, h: CARD.h };
  const shown = [squareOf(node, node.r + 4), ...(node.label ? [node.label] : [])];
  return shown.some((r) => overlaps(r, left)) ? "right" : "left";
}

/** The map's key: three short lines in a small card. */
export const KEY_SIZE: Size = { width: 224, height: 76 };

/** Whether the key fits in the lower-left corner without covering a node or a label. */
export function legendFits(layout: MapLayout, legend: Size = KEY_SIZE): boolean {
  const corner: Rect = { x: CARD.inset, y: layout.size.height - CARD.inset - legend.height, w: legend.width, h: legend.height };
  return !layout.nodes.some((n) => overlaps(squareOf(n, n.r), corner, 6) || (n.label && overlaps(n.label, corner, 6)));
}
