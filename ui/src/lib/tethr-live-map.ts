// The live team map's layout (phase 30b). Pure: a model (who is on the map)
// and a panel width in, positions out, in pixels of that panel. tethr sits at
// the centre; people on the upper arc of one orbit ring and agents on its lower
// arc, each on a spoke; a lead's sub-agents as smaller nodes on its far side;
// the connections agents can change as ports docked on a second, fainter ring
// at the left and right. Labels sit outward from their node, anchored by side,
// so none crosses a spoke; when the ring is crowded the sub-line drops first,
// then names shorten. The whole composition is then centred in its panel, with
// the same margin on every side, and the panel is as tall as that needs.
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

/** Where the arcs run, in degrees (0 is right, 90 is down), and how much room the composition keeps. */
export interface MapShape {
  upper: readonly [from: number, to: number];
  lower: readonly [from: number, to: number];
  /** Room kept beyond the orbit for nodes and their labels, in pixels: at each side, and above plus below. */
  clear: { side: number; around: number };
  /** The even margin around the whole composition: a share of the panel's width, within limits. */
  margin: { share: number; min: number; max: number };
  centreLabel: boolean;
}

/** People above, agents below; the sides are kept for the ports. */
export const TEAM_SHAPE: MapShape = { upper: [-144, -36], lower: [144, 36], clear: { side: 132, around: 116 }, margin: { share: 0.074, min: 40, max: 60 }, centreLabel: true };
/** Stations around most of the ring, the connections a turn used along the bottom; short names, one line each. */
export const CHAT_SHAPE: MapShape = { upper: [-200, 20], lower: [136, 44], clear: { side: 104, around: 86 }, margin: { share: 0.03, min: 12, max: 18 }, centreLabel: false };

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
/** A sub-agent is a node too, at a smaller size. */
const SATELLITE_R = { min: 7, max: 9 } as const;
const MAX_STEP = 34;
const EDGE = 6;
/** Between the orbit and the ports' ring: as much as the panel's width leaves, within these. */
const PORT_GAP = { min: 56, max: 92 } as const;
/** A port is a small pill with its icon and name inside, and its figures under it. */
const PORT = { h: 24, pad: 9, icon: 11, gap: 5, nameMax: 96, figureGap: 3, figureH: 13 } as const;
/** From one port down to the next on its side. */
const PORT_STEP = { min: 48, max: 70 } as const;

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
  /** Its centre; for a port, where it docks on its ring (the middle of the edge that faces the centre). */
  x: number;
  y: number;
  /** Its radius; 0 for a port, which is a pill (`box`). */
  r: number;
  /** Degrees from the centre (a satellite's is its lead's). */
  angle: number;
  name: string;
  sub: string | null;
  /** Where its words go: a name (and a quiet second line), or for a port its figures. */
  label: LabelBox | null;
  /** A satellite's lead. */
  parent?: string;
  /** A port's pill. */
  box?: Rect;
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

/** The height the team's map is drawn for at this width. The layout answers with the height it needs. */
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

/** The orbit's radius: what the height leaves after labels and margins, and what the width leaves after the ports. */
function ringRadius(size: Size, shape: MapShape, margin: number, portReach: number | null): number {
  const byHeight = (size.height - shape.clear.around - 2 * margin) / 2;
  const byWidth = size.width / 2 - (portReach === null ? shape.clear.side : PORT_GAP.min + portReach);
  return Math.round(clamp(Math.min(byHeight, byWidth), 96, 236));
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

/** How many sub-agents of radius `r` fit on an arc around their lead, inside its own slice of the ring, and how far apart. */
function satelliteFit(lead: PlacedNode, r: number, chord: number): { distance: number; widest: number; count: number } {
  // Far enough out, and far enough apart, that each one's own working ring clears its lead's and its neighbour's.
  const distance = lead.r + r + 10;
  const sideways = Math.max(0, Math.min(chord / 2 - 1, distance) - r);
  const widest = 2 * degrees(Math.asin(clamp(sideways / distance, 0, 1)));
  const closest = 2 * degrees(Math.asin((r + 4) / distance));
  return { distance, widest, count: Math.floor(widest / closest) + 1 };
}

/**
 * A lead's sub-agents: smaller nodes on an arc around it, on the side away from
 * the centre, kept inside the lead's own slice of the ring. Four at most, fewer
 * (and smaller) when the ring is crowded; the rest are counted beside them.
 */
function satellitesOf(lead: PlacedNode, item: MapItem, centre: Point, ringR: number, chord: number): Satellites {
  const all = item.satellites ?? [];
  if (!all.length) return { nodes: [], more: [], alias: {}, reach: ringR + lead.r + LABEL.pad };
  const wanted = Math.min(MAP_LIMITS.satellites, all.length);
  const roomy = satelliteFit(lead, SATELLITE_R.max, chord);
  const r = roomy.count >= wanted ? SATELLITE_R.max : SATELLITE_R.min;
  const fit = r === SATELLITE_R.max ? roomy : satelliteFit(lead, r, chord);
  const shown = all.slice(0, Math.min(wanted, fit.count));
  const step = shown.length > 1 ? Math.min(44, fit.widest / (shown.length - 1)) : 0;
  const nodes = shown.map((s, i): PlacedNode => {
    const at = polar(lead, fit.distance, lead.angle + (i - (shown.length - 1) / 2) * step);
    return { id: s.id, kind: "satellite", x: round(at.x), y: round(at.y), r, angle: lead.angle, name: s.name, sub: null, label: null, parent: lead.id };
  });
  const hidden = all.length - shown.length;
  const markAt = polar(centre, ringR + fit.distance + r + 9, lead.angle);
  return {
    nodes,
    more: hidden > 0 ? [{ parent: lead.id, x: round(markAt.x), y: round(markAt.y), count: hidden }] : [],
    alias: Object.fromEntries(all.slice(shown.length).map((s) => [s.id, lead.id])),
    reach: ringR + fit.distance + r + (hidden > 0 ? 24 : 5),
  };
}

interface PortSlot {
  item: MapItem;
  side: -1 | 1;
  /** Its place on its side: 0 on the middle line, -1 above it, 1 below. */
  row: number;
  /** Its pill's width. */
  w: number;
  /** "+n more": a count, not a connection. */
  plain: boolean;
}

const pillWidth = (name: string, plain: boolean) => PORT.pad * 2 + (plain ? 0 : PORT.icon + PORT.gap) + Math.min(PORT.nameMax, nameWidth(name));

/** The ports' places: left and right in turn, the middle of each side first; past six, the last stands for the rest. */
function portSlots(ports: MapItem[]): PortSlot[] {
  const capacity = MAP_LIMITS.portsPerSide * 2;
  const overflow = ports.length - capacity;
  const shown = overflow > 0 ? [...ports.slice(0, capacity - 1), { id: "ports:more", name: `+${overflow + 1} more`, sub: null }] : ports;
  const rows = [0, -1, 1];
  return shown.map((item, i) => {
    const plain = item.id === "ports:more";
    return { item, side: i % 2 === 0 ? -1 : 1, row: rows[Math.floor(i / 2)]!, w: pillWidth(item.name, plain), plain };
  });
}

/** How far a port and its figures reach outward from where it docks. */
const portReach = (slot: PortSlot) => Math.max(slot.w, slot.item.sub ? subWidth(slot.item.sub) : 0) + EDGE;

/**
 * One port: a pill docked on the ports' ring, its figures under it. On the
 * left every pill ends at the same x; on the right every pill starts at the same x.
 */
function placePort(slot: PortSlot, centre: Point, outerR: number, step: number): PlacedNode {
  const x = round(centre.x + slot.side * outerR);
  const y = round(centre.y + slot.row * step);
  const box: Rect = { x: slot.side === -1 ? x - slot.w : x, y: y - PORT.h / 2, w: slot.w, h: PORT.h };
  const figures = slot.item.sub ? subWidth(slot.item.sub) : 0;
  const label: LabelBox | null = figures
    ? { x: slot.side === -1 ? x - figures : x, y: box.y + box.h + PORT.figureGap, w: figures, h: PORT.figureH, align: slot.side === -1 ? "end" : "start", lines: 1, row: 0, squeezed: false, leader: null }
    : null;
  return { id: slot.item.id, kind: "port", x, y, r: 0, angle: slot.side === 1 ? 0 : 180, name: slot.item.name, sub: slot.item.sub, label, box };
}

/** The room a "+n" mark takes. */
export const moreBox = (m: Point): Rect => ({ x: m.x - 10, y: m.y - 7, w: 20, h: 14 });

/** The stretch of the ports' ring behind each side's ports. */
function portArcs(slots: PortSlot[], outerR: number, step: number): MapLayout["portArcs"] {
  return ([-1, 1] as const).flatMap((side) => {
    const rows = slots.filter((s) => s.side === side).map((s) => Math.abs(s.row));
    if (!rows.length) return [];
    const reach = degrees(Math.asin(Math.min(0.9, (Math.max(...rows) * step + PORT.h / 2 + 16) / outerR)));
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

/** Everything a node draws, as boxes: itself, its pill, its words. */
function extentOf(node: PlacedNode): Rect[] {
  return [node.box ?? squareOf(node, node.r), ...(node.label ? [node.label] : [])];
}

const moved = (rect: Rect, dx: number, dy: number): Rect => ({ ...rect, x: round(rect.x + dx), y: round(rect.y + dy) });
const movedLine = (line: Spoke, dx: number, dy: number): Spoke => ({ ...line, x1: round(line.x1 + dx), y1: round(line.y1 + dy), x2: round(line.x2 + dx), y2: round(line.y2 + dy) });

function movedNode(node: PlacedNode, dx: number, dy: number): PlacedNode {
  const label = node.label ? { ...node.label, ...moved(node.label, dx, dy), leader: node.label.leader ? movedLine(node.label.leader, dx, dy) : null } : null;
  return { ...node, x: round(node.x + dx), y: round(node.y + dy), label, ...(node.box ? { box: moved(node.box, dx, dy) } : {}) };
}

/**
 * Centre the composition in its panel: the same margin left and right, the same
 * margin above and below, and a panel exactly as tall as that takes.
 */
function centred(layout: MapLayout, margin: number): MapLayout {
  const boxes = [...layout.nodes.flatMap(extentOf), ...layout.more.map(moreBox)];
  const left = Math.min(...boxes.map((b) => b.x));
  const right = Math.max(...boxes.map((b) => b.x + b.w));
  const top = Math.min(...boxes.map((b) => b.y));
  const bottom = Math.max(...boxes.map((b) => b.y + b.h));
  const dx = round((layout.size.width - (right - left)) / 2 - left);
  const dy = round(margin - top);
  return {
    ...layout,
    size: { width: layout.size.width, height: Math.round(bottom - top + 2 * margin) },
    centre: { x: round(layout.centre.x + dx), y: round(layout.centre.y + dy) },
    nodes: layout.nodes.map((n) => movedNode(n, dx, dy)),
    spokes: layout.spokes.map((line) => movedLine(line, dx, dy)),
    more: layout.more.map((m) => ({ ...m, x: round(m.x + dx), y: round(m.y + dy) })),
  };
}

/**
 * Lay the map out for a panel this wide. `size.height` is the height it is
 * drawn for (it sets the orbit's radius); the layout's own `size.height` is
 * the height the finished composition needs.
 */
export function layoutMap(model: MapModel, size: Size, shape: MapShape = TEAM_SHAPE): MapLayout {
  const margin = clamp(size.width * shape.margin.share, shape.margin.min, shape.margin.max);
  const slots = portSlots(model.ports);
  const reach = slots.length ? Math.max(...slots.map(portReach)) : null;
  const ringR = ringRadius(size, shape, margin, reach);
  const outerR = reach === null ? null : ringR + clamp(size.width / 2 - ringR - reach, PORT_GAP.min, PORT_GAP.max);
  const centre: Point = { x: round(size.width / 2), y: round(size.height / 2) };
  // Across, labels stay inside the panel. Down, the panel grows to hold them.
  const bounds: Rect = { x: EDGE, y: -size.height, w: size.width - 2 * EDGE, h: 3 * size.height };

  const centreNode: PlacedNode = { id: model.centre.id, kind: "centre", x: centre.x, y: centre.y, r: CENTRE_R, angle: 0, name: model.centre.name, sub: model.centre.sub, label: null };
  const upper = placeArc(model.upper, "upper", shape.upper, centre, ringR);
  const lower = placeArc(model.lower, "lower", shape.lower, centre, ringR);
  const chord = chordOf(lower, ringR);
  const satellites = lower.map((node, i) => satellitesOf(node, model.lower[i]!, centre, ringR, chord));
  const portStep = outerR === null ? 0 : clamp(outerR * Math.sin(rad(13)), PORT_STEP.min, PORT_STEP.max);
  const ports = slots.map((slot) => placePort(slot, centre, outerR!, portStep));
  const dots = satellites.flatMap((s) => s.nodes);
  const more = satellites.flatMap((s) => s.more);

  // Everything a label must keep clear of: every node, the ports with their figures, and the "+n" marks.
  const taken: Taken = {
    circles: [{ ...centre, r: CENTRE_R + 6 }, ...upper, ...lower, ...dots],
    marks: [...ports.flatMap(extentOf), ...more.map(moreBox)],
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
  keep(placeGroup(upper.map((n) => ringWant(n, centre, ringR + n.r + LABEL.pad)), taken, bounds, chordOf(upper, ringR)));
  keep(placeGroup(lower.map((n, i) => ringWant(n, centre, satellites[i]!.reach)), taken, bounds, chord));

  const nodes = [centreNode, ...upper, ...lower, ...dots].map((n) => ({ ...n, label: labels.get(n.id) ?? null }));
  const spokes = [...upper, ...lower].map((n): Spoke => {
    const from = polar(centre, CENTRE_R + 9, n.angle);
    const to = polar(centre, ringR - n.r - 5, n.angle);
    return { id: n.id, x1: round(from.x), y1: round(from.y), x2: round(to.x), y2: round(to.y) };
  });
  const laid: MapLayout = { size, centre, centreR: CENTRE_R, ringR, outerR, nodes: [...nodes, ...ports], spokes, portArcs: outerR === null ? [] : portArcs(slots, outerR, portStep), more, alias: Object.assign({}, ...satellites.map((s) => s.alias)) };
  return centred(laid, margin);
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
  // A port's own point is where it docks, so a pulse stops just short of its pill.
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

// ---- the key's corner ---------------------------------------------------------------------

/** The map's key: three short lines in a small card, this far in from the panel's lower-left corner. */
export const KEY_SIZE: Size = { width: 224, height: 66 };
export const KEY_INSET = 10;

/** Whether the key fits in the lower-left corner without covering a node or a label. */
export function legendFits(layout: MapLayout, legend: Size = KEY_SIZE): boolean {
  const corner: Rect = { x: KEY_INSET, y: layout.size.height - KEY_INSET - legend.height, w: legend.width, h: legend.height };
  return !layout.nodes.flatMap(extentOf).some((box) => overlaps(box, corner, 6));
}
