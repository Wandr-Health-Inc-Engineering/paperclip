import type { CSSProperties, ReactNode } from "react";
import type { ActivityTone } from "@paperclipai/shared/tethr-activity";
import { StatusDot, type StatusTone } from "@/components/tethr/primitives";
import { cn } from "@/lib/utils";
import { PLAYBACK } from "@/lib/tethr-live-events";
import { arcPath, PORT_SIZE, routeBetween, type MapLayout, type PlacedNode } from "@/lib/tethr-live-map";

// The live map (phase 30b): the centre, one orbit ring with its spokes, the
// satellites and the ports, drawn from a layout in pixels of its panel
// (lib/tethr-live-map.ts). The lines and pulses are an SVG; the nodes and their
// labels are buttons and text laid over it at the same coordinates, so every
// node can be tabbed to and read aloud. Styles: `.tethr-live*` in
// tethr-theme.css. The Team page and the chat both draw it.

export type NodeLook = "tethr" | "person" | "agent" | "sub" | "port" | "station";

/** How one node is drawn right now. */
export interface NodeView {
  look: NodeLook;
  face: ReactNode;
  dot: StatusTone | null;
  /** A turn is running there: its ring brightens and an arc turns around it. */
  working: boolean;
  /** Its quiet second line as it reads now (the layout holds its room). */
  sub: string | null;
  /** Its full name and state, for a screen reader. */
  aria: string;
  /** Things waiting on a person. */
  count?: number;
  /** Paused, or a station nothing has touched yet. */
  dim?: boolean;
  /** Not something to select (the "+n more" port). */
  inert?: boolean;
}

/** A pulse on its way: a dot along the route between two nodes. */
export interface ActivePulse {
  key: string;
  from: string;
  to: string;
  tone: ActivityTone;
  /** It has reached its node (the ripple is what's left of it). */
  landed?: boolean;
}

export function LiveMap({
  layout,
  view,
  pulses,
  highlight,
  selected,
  onSelect,
  contextFill,
  alt,
  children,
}: {
  layout: MapLayout;
  view: (node: PlacedNode) => NodeView;
  pulses: ActivePulse[];
  /** The two nodes of the feed row under the pointer, and the path between them. */
  highlight: { from: string; to: string } | null;
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** How full the centre's chat is, 0 to 1. */
  contextFill: number | null;
  /** The whole map in words. */
  alt: string;
  children?: ReactNode;
}) {
  const { size, centre, centreR } = layout;
  const views = new Map(layout.nodes.map((n) => [n.id, view(n)]));
  const lit = highlight ? routeBetween(layout, highlight.from, highlight.to) : null;
  const litIds = new Set(highlight ? [lit?.from.id ?? highlight.from, lit?.to.id ?? highlight.to] : []);
  const satellites = layout.nodes.filter((n) => n.kind === "satellite");
  const byId = new Map(layout.nodes.map((n) => [n.id, n]));

  return (
    <div className="tethr-live-map" style={{ height: size.height }}>
      <svg className="tethr-live-svg" width={size.width} height={size.height} viewBox={`0 0 ${size.width} ${size.height}`} role="img" aria-label={alt}>
        <circle className="tethr-live-orbit" cx={centre.x} cy={centre.y} r={layout.ringR} />
        {layout.outerR ? layout.portArcs.map((arc) => <path key={arc.from} className="tethr-live-orbit-outer" d={arcPath(centre, layout.outerR!, arc.from, arc.to)} />) : null}
        {layout.spokes.map((s) => (
          <line key={s.id} className="tethr-live-spoke" x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2} />
        ))}
        {satellites.map((s) => {
          const lead = byId.get(s.parent!)!;
          return <Tether key={s.id} from={lead} to={s} />;
        })}
        {layout.nodes.map((n) => (n.label?.leader ? <line key={n.id} className="tethr-live-leader" x1={n.label.leader.x1} y1={n.label.leader.y1} x2={n.label.leader.x2} y2={n.label.leader.y2} /> : null))}

        <circle className="tethr-live-centre-track" cx={centre.x} cy={centre.y} r={centreR} />
        {contextFill ? (
          <circle
            className="tethr-live-centre-fill"
            cx={centre.x}
            cy={centre.y}
            r={centreR}
            pathLength={100}
            strokeDasharray={`${Math.max(1, Math.min(100, contextFill * 100))} 100`}
            transform={`rotate(-90 ${centre.x} ${centre.y})`}
          />
        ) : null}

        {lit ? <path className="tethr-live-route" d={lit.d} /> : null}
        {/* tethr's own mark turns while it works; a sub-agent's dot says it; everyone else gets the ring. */}
        {layout.nodes.map((n) => (views.get(n.id)!.working && views.get(n.id)!.look !== "tethr" && n.kind !== "satellite" ? <WorkingRing key={n.id} node={n} /> : null))}
        {pulses.map((p) => (
          <PulseMark key={p.key} layout={layout} pulse={p} />
        ))}
      </svg>

      <div role="group" aria-label="On the map">
        {layout.nodes.map((n) => (
          <NodeButton key={n.id} node={n} view={views.get(n.id)!} selected={selected === n.id} lit={litIds.has(n.id)} onSelect={onSelect} />
        ))}
        {layout.nodes.map((n) => (n.label ? <NodeLabel key={n.id} node={n} view={views.get(n.id)!} /> : null))}
        {layout.more.map((m) => (
          <span key={m.parent} className="tethr-live-more" style={{ left: m.x, top: m.y }} aria-hidden="true">
            +{m.count}
          </span>
        ))}
      </div>
      {children}
    </div>
  );
}

/** The short line from a lead to one of its sub-agents, edge to edge. */
function Tether({ from, to }: { from: PlacedNode; to: PlacedNode }) {
  const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  const ux = (to.x - from.x) / length;
  const uy = (to.y - from.y) / length;
  return <line className="tethr-live-tether" x1={from.x + ux * (from.r + 1)} y1={from.y + uy * (from.r + 1)} x2={to.x - ux * (to.r + 1)} y2={to.y - uy * (to.r + 1)} />;
}

/** A working node: a brighter ring, and a quarter arc turning slowly around it. */
function WorkingRing({ node }: { node: PlacedNode }) {
  const r = node.r + 4.5;
  return (
    <g>
      <circle className="tethr-live-ring" cx={node.x} cy={node.y} r={r} />
      <path className="tethr-live-arc" d={arcPath(node, r, -90, 0)} style={{ transformOrigin: `${node.x}px ${node.y}px` }} />
    </g>
  );
}

/** One pulse: a dot with a short fading trail along its route, then a soft ripple where it lands. */
function PulseMark({ layout, pulse }: { layout: MapLayout; pulse: ActivePulse }) {
  const route = routeBetween(layout, pulse.from, pulse.to);
  if (!route) return null;
  const timing = { "--live-travel": `${PLAYBACK.travelMs}ms`, "--live-ripple": `${PLAYBACK.rippleMs}ms` } as CSSProperties;
  return (
    <g className="tethr-live-pulse" style={timing}>
      <path className="tethr-live-pulse-tail" d={route.d} pathLength={100} />
      <path className="tethr-live-pulse-trail" d={route.d} pathLength={100} />
      <path className="tethr-live-pulse-head" d={route.d} pathLength={100} />
      <circle className="tethr-live-pulse-ripple" cx={route.to.x} cy={route.to.y} r={route.to.r + 3} />
    </g>
  );
}

/** Where a node's button sits: a circle around its centre, a port a small rounded rectangle. */
function boxOf(node: PlacedNode): CSSProperties {
  if (node.kind === "port") return { left: node.x - PORT_SIZE.w / 2, top: node.y - PORT_SIZE.h / 2, width: PORT_SIZE.w, height: PORT_SIZE.h };
  return { left: node.x - node.r, top: node.y - node.r, width: 2 * node.r, height: 2 * node.r };
}

function NodeButton({ node, view, selected, lit, onSelect }: { node: PlacedNode; view: NodeView; selected: boolean; lit: boolean; onSelect: (id: string | null) => void }) {
  const shared = { className: "tethr-live-node tethr-touch-sized", style: boxOf(node), "data-kind": view.look, "data-dim": view.dim ? "true" : undefined };
  const inside = (
    <>
      {view.face}
      {view.dot && view.look !== "sub" ? (
        <span className="tethr-live-dot">
          <StatusDot tone={view.dot} />
        </span>
      ) : null}
      {view.count ? <span className="tethr-live-count">{view.count}</span> : null}
    </>
  );
  if (view.inert) {
    return (
      <span {...shared} role="img" aria-label={view.aria}>
        {inside}
      </span>
    );
  }
  return (
    <button type="button" {...shared} aria-label={view.aria} aria-pressed={selected} data-selected={selected ? "true" : undefined} data-lit={lit ? "true" : undefined} title={node.kind === "satellite" ? node.name : undefined} onClick={() => onSelect(selected ? null : node.id)}>
      {inside}
    </button>
  );
}

function NodeLabel({ node, view }: { node: PlacedNode; view: NodeView }) {
  const box = node.label!;
  return (
    <div className="tethr-live-label" data-align={box.align} data-dim={view.dim ? "true" : undefined} style={{ left: box.x, top: box.y, width: box.w, height: box.h }} aria-hidden="true">
      <span className={cn("tethr-live-name", node.kind === "centre" && "tracking-[-0.01em]")} title={box.squeezed ? node.name : undefined}>
        {node.name}
      </span>
      {box.lines === 2 && view.sub ? <span className="tethr-live-sub">{view.sub}</span> : null}
    </div>
  );
}
