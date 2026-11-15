import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ActivityEvent, ActivityNodes, TeamActivity } from "@paperclipai/shared/tethr-activity";
import { activityApi, activityKeys } from "@/api/tethr-activity";
import { tethrApi, tethrKeys } from "@/api/tethr";
import { StatusDot } from "@/components/tethr/primitives";
import { Link, useNavigate } from "@/lib/router";
import { cn } from "@/lib/utils";
import { allPaused, beforeArrival, clockTime, eventHref, liveArrangement, liveChips, liveFigures, mapAlt, namesOf, statesOf, stripTicks, teamModel, type LiveChip } from "@/lib/tethr-live-events";
import { layoutMap, legendFits, mapHeight, type MapLayout } from "@/lib/tethr-live-map";
import { isOnMap, LiveDetails, LiveKey } from "./live-card";
import { useDemoActivity, useDeviceFlag, useNow, usePlayback, useReducedMotion, useReplay, useWidth } from "./live-hooks";
import { teamNodeView } from "./live-nodes";
import { LiveFeed, LiveFigureRow } from "./LiveFeed";
import { LiveMap } from "./LiveMap";
import { LiveStrip } from "./LiveStrip";

// The Team page's Live view (phase 30b): the team as a map that moves only
// when something really happens, with a feed that says in words what each
// pulse was. Wide screens put the feed beside the map, narrower ones under it,
// and a phone gets the figures, a row of chips and the feed with no map.
// Selecting a node opens its details at the top of the feed's column (or under
// the map when stacked): only the small key ever sits over the map.

const REFRESH_MS = 3_000;
const FEED_WIDTH = 320;
const GAP = 16;
/** Closed keys stay closed on this device. */
const KEY_CLOSED = "tethr.live.keyClosed";

export interface TeamLiveProps {
  companyId: string;
  /** `?demo`: a scripted loop of made-up events instead of the team's own. Reads and writes nothing. */
  preview: boolean;
  /** The first line of an agent's last report, where the page already has it. */
  reportOf?: (tag: string) => string | null;
  onSettings: (tag: string) => void;
  onEditPerson: (memberId: string) => void;
}

export function TeamLive({ companyId, preview, reportOf, onSettings, onEditPerson }: TeamLiveProps) {
  const ref = useRef<HTMLDivElement>(null);
  const width = useWidth(ref);
  const query = useQuery({
    queryKey: activityKeys.team(companyId),
    queryFn: () => activityApi.team(companyId),
    enabled: !preview,
    refetchInterval: REFRESH_MS,
  });
  const scripted = useDemoActivity(preview);
  const activity = preview ? scripted : (query.data ?? null);

  return (
    <div ref={ref} className="tethr-live">
      {!activity ? (
        <LivePlaceholder failed={query.isError} />
      ) : width === 0 ? null : (
        <LiveBody
          companyId={companyId}
          activity={activity}
          width={width}
          preview={preview}
          stale={!preview && query.isError ? query.dataUpdatedAt : null}
          reportOf={reportOf}
          onSettings={onSettings}
          onEditPerson={onEditPerson}
        />
      )}
    </div>
  );
}

function LivePlaceholder({ failed }: { failed: boolean }) {
  return (
    <div className="tethr-empty grid min-h-[280px] place-items-center px-6 py-10 text-center text-[13px]" role="status">
      {failed ? "The team's activity didn't load. It retries on its own." : "Reading what the team is doing…"}
    </div>
  );
}

interface LiveBodyProps extends Omit<TeamLiveProps, "preview"> {
  activity: TeamActivity;
  width: number;
  preview: boolean;
  /** When the last good refresh was, if the latest one failed. */
  stale: number | null;
}

/**
 * Closing a node's details hands the keyboard back to that node on the map (the
 * control that opened them), when it was in the details: otherwise it would drop
 * to the page as the details go.
 */
function returnFocusToNode(root: HTMLElement | null, nodeId: string) {
  if (!root || !document.activeElement?.closest(".tethr-live-details")) return;
  [...root.querySelectorAll<HTMLElement>("[data-node]")].find((el) => el.dataset.node === nodeId)?.focus();
}

function LiveBody({ companyId, activity, width, preview, stale, reportOf, onSettings, onEditPerson }: LiveBodyProps) {
  const { nodes } = activity;
  const body = useRef<HTMLDivElement>(null);
  const arrangement = liveArrangement(width);
  const mapWidth = arrangement === "wide" ? width - FEED_WIDTH - GAP : width;
  const reduced = useReducedMotion();
  const navigate = useNavigate();

  const model = useMemo(() => teamModel(nodes), [nodes]);
  // The same people, agents and figures lay out the same: a refresh doesn't move anything.
  const modelKey = JSON.stringify(model);
  const layout = useMemo(() => (arrangement === "phone" ? null : layoutMap(JSON.parse(modelKey), { width: mapWidth, height: mapHeight(mapWidth) })), [arrangement, modelKey, mapWidth]);

  const live = usePlayback(activity.events, layout, reduced);
  const { replay, start, stop } = useReplay(activity.events, nodes, layout, reduced);
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<ActivityEvent | null>(null);
  const timing = nodes.tethr.running || nodes.agents.some((a) => a.state === "working" || a.state === "waiting");
  const now = useNow(timing || !!replay);
  const closeDetails = useCallback(() => {
    if (selected) returnFocusToNode(body.current, selected);
    setSelected(null);
  }, [selected]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (replay) stop();
      else closeDetails();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [replay, stop, closeDetails]);

  const shown = replay ? replay.events : live.shown;
  const states = replay ? replay.states : beforeArrival(statesOf(nodes), live.arriving);
  const names = useMemo(() => namesOf(nodes), [nodes]);
  const hrefOf = preview ? undefined : (event: ActivityEvent) => eventHref(event, companyId, nodes);
  const figures = liveFigures(nodes, states);
  // Someone selected, and still on the map: their details, beside the map or under it, never over it.
  const picked = layout && selected && isOnMap(nodes, selected) ? selected : null;
  const details = picked ? <LiveDetails nodes={nodes} selected={picked} now={now} preview={preview} reportOf={reportOf} onSelect={setSelected} onClose={closeDetails} onSettings={onSettings} onEditPerson={onEditPerson} /> : null;
  const notes = <LiveNotes companyId={companyId} nodes={nodes} preview={preview} />;
  // What the map is showing when it isn't simply now: said on the map itself, so nothing moves.
  const status = replay ? "Replaying the last hour. Esc returns to live." : stale !== null ? `Couldn't refresh. Showing ${stale ? clockTime(new Date(stale).toISOString()) : "the last update"}.` : null;

  if (!layout) {
    return (
      <div className="space-y-4">
        {notes}
        {status ? (
          <p role="status" className="text-[12px] tethr-text-3">
            {status}
          </p>
        ) : null}
        <LiveFigureRow figures={figures} className="tethr-panel p-4" />
        <ChipRow chips={liveChips(nodes)} onOpen={preview ? undefined : (chip) => navigate(chipHref(chip, nodes))} />
        <LiveFeed events={shown} names={names} hrefOf={hrefOf} className="tethr-panel overflow-hidden" />
      </div>
    );
  }

  const wide = arrangement === "wide";
  const feed = (
    <LiveFeed
      events={shown}
      figures={figures}
      details={wide ? details : null}
      names={names}
      hrefOf={hrefOf}
      onHover={setHovered}
      scrolls={wide}
      quiet={!!replay}
      className={cn("tethr-panel overflow-hidden", wide && "h-full")}
      empty={replay ? "Replaying the last hour…" : undefined}
    />
  );
  const stage = (
    <Stage
      layout={layout}
      nodes={nodes}
      view={teamNodeView(nodes, states, now, !replay)}
      pulses={replay ? replay.pulses : live.pulses}
      highlight={hovered && hovered.from !== hovered.to ? { from: hovered.from, to: hovered.to } : null}
      selected={picked}
      onSelect={setSelected}
      status={status}
    />
  );
  const strip = <LiveStrip ticks={stripTicks(activity.events, Date.parse(activity.now))} now={Date.parse(activity.now)} replaying={replay} onReplay={start} onLive={stop} />;

  return (
    <div ref={body} className="space-y-3">
      {notes}
      {wide ? (
        <div className="grid items-stretch" style={{ gridTemplateColumns: `minmax(0, 1fr) ${FEED_WIDTH}px`, columnGap: GAP }}>
          <div className="min-w-0 space-y-3">
            {stage}
            {strip}
          </div>
          {/* The feed is as tall as the map and its strip, and its rows scroll inside. */}
          <div className="relative min-h-0">
            <div className="absolute inset-0">{feed}</div>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {stage}
          {strip}
          {details ? <div className="tethr-panel">{details}</div> : null}
          {feed}
        </div>
      )}
    </div>
  );
}

function Stage({
  layout,
  nodes,
  view,
  pulses,
  highlight,
  selected,
  onSelect,
  status,
}: {
  layout: MapLayout;
  nodes: ActivityNodes;
  view: ReturnType<typeof teamNodeView>;
  pulses: ComponentProps<typeof LiveMap>["pulses"];
  highlight: { from: string; to: string } | null;
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** A line in the map's corner: a replay running, a refresh that failed. */
  status: string | null;
}) {
  const [keyClosed, setKeyClosed] = useDeviceFlag(KEY_CLOSED);
  // The key opens only where it covers nothing; on a crowded map it waits behind its button.
  const [keyPeek, setKeyPeek] = useState(false);
  const keyOpen = keyPeek || (!keyClosed && legendFits(layout));
  return (
    <div className="tethr-panel relative overflow-hidden">
      <LiveMap layout={layout} view={view} pulses={pulses} highlight={highlight} selected={selected} onSelect={onSelect} contextFill={nodes.tethr.context?.fill ?? null} alt={mapAlt(nodes)}>
        {/* Always there, so a replay starting is read out once (the feed stays quiet while it plays). */}
        <p role="status" className="pointer-events-none absolute left-3.5 top-3 text-[11.5px] leading-tight tethr-text-3">
          {status}
        </p>
        {nodes.agents.length === 0 ? (
          <p className="pointer-events-none absolute -translate-x-1/2 text-center text-[12px] tethr-text-3" style={{ left: layout.centre.x, top: layout.centre.y + layout.ringR * 0.55 }}>
            No agents yet
          </p>
        ) : null}
        <LiveKey
          open={keyOpen}
          onOpen={() => {
            setKeyPeek(true);
            setKeyClosed(false);
          }}
          onClose={() => {
            setKeyPeek(false);
            setKeyClosed(true);
          }}
        />
      </LiveMap>
    </div>
  );
}

/** Quiet lines over the map: the preview's label, and agents being paused (with where to resume them). */
function LiveNotes({ companyId, nodes, preview }: { companyId: string; nodes: ActivityNodes; preview: boolean }) {
  const { data: throttle } = useQuery({ queryKey: tethrKeys.throttle(companyId), queryFn: () => tethrApi.throttle(companyId), enabled: !preview, refetchInterval: 30_000 });
  const lines: ReactNode[] = [];
  if (preview) {
    lines.push(
      <span key="preview" className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <span className="tethr-pill px-2 py-0.5 text-[10px] leading-4">Preview</span>
        Made-up people, agents and events, to show how the map reads. Nothing here is real, and nothing is saved.
      </span>,
    );
  }
  if (throttle?.paused) {
    lines.push(
      <span key="throttle" className="flex items-center gap-2">
        <StatusDot tone="paused" />
        <span>
          Agents are paused, so nothing runs.{" "}
          <Link to="/tethr-settings" className="text-foreground underline underline-offset-2">
            Resume them in Integrations
          </Link>
          .
        </span>
      </span>,
    );
  } else if (allPaused(nodes)) {
    lines.push(
      <span key="paused" className="flex items-center gap-2">
        <StatusDot tone="paused" />
        Every agent is paused. Select one and open its settings to resume it.
      </span>,
    );
  }
  if (!lines.length) return null;
  return <div className="space-y-1.5 text-[12.5px] leading-snug text-muted-foreground">{lines}</div>;
}

/** Where a chip leads on a phone: an agent's chat, a person's waiting items, tethr's chat. */
function chipHref(chip: LiveChip, nodes: ActivityNodes): string {
  const agent = nodes.agents.find((a) => `agent:${a.tag}` === chip.id);
  if (agent) return `/chat?chat=${agent.threadId}`;
  return chip.id.startsWith("person:") ? "/queue" : "/chat";
}

/** The phone's stand-in for the map: everyone as a chip with their dot. */
function ChipRow({ chips, onOpen }: { chips: LiveChip[]; onOpen?: (chip: LiveChip) => void }) {
  return (
    <ul className="flex flex-wrap gap-2" aria-label="The team">
      {chips.map((chip) => (
        <li key={chip.id}>
          <button
            type="button"
            disabled={!onOpen}
            onClick={() => onOpen?.(chip)}
            className="tethr-touch-sized inline-flex h-9 items-center gap-2 rounded-full bg-[var(--tethr-frost)] px-3 text-[12.5px] shadow-[inset_0_0_0_1px_var(--tethr-rim)] transition-colors hover:bg-[var(--tethr-frost-strong)] disabled:opacity-100"
          >
            {chip.tone ? <StatusDot tone={chip.tone} /> : null}
            <span className="max-w-[10rem] truncate">{chip.name}</span>
            {chip.id.startsWith("person:") && chip.count ? <span className="font-mono text-[10.5px] tabular-nums tethr-text-3">{chip.count}</span> : null}
          </button>
        </li>
      ))}
    </ul>
  );
}
