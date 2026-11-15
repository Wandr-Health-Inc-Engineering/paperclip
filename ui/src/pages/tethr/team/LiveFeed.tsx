import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ActivityEvent } from "@paperclipai/shared/tethr-activity";
import { StatusDot } from "@/components/tethr/primitives";
import { Link } from "@/lib/router";
import { cn } from "@/lib/utils";
import { emphasize, feedRows, rowTimes, toneDot, type FeedRow, type LiveFigures } from "@/lib/tethr-live-events";

// The live map's feed (phase 30b): three figures, then what just happened in
// plain words, newest first. Every pulse on the map is a row here. Hovering or
// focusing a row lights its two nodes and the path between them; clicking it
// opens the thing it is about. A selected node's details open at the top of
// this column, between the figures and the rows, never over the map.

export function LiveFigureRow({ figures, className }: { figures: LiveFigures; className?: string }) {
  const cells: Array<[label: string, value: number]> = [
    ["Working", figures.working],
    ["Needs you", figures.needsYou],
    ["Held", figures.held],
  ];
  return (
    <dl className={cn("grid grid-cols-3 gap-3", className)}>
      {cells.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dd className="tethr-figure text-[30px]">{value}</dd>
          <dt className="tethr-eyebrow mt-1.5 truncate">{label}</dt>
        </div>
      ))}
    </dl>
  );
}

/** The list's own padding, top and bottom. */
const LIST_PAD = 6;

/**
 * Rows that scroll inside a panel of a fixed height. The list is as tall as
 * the whole rows that fit (so at rest no row is cut through), and it knows
 * whether more rows wait past its top or bottom edge, where it fades.
 */
function useWholeRows(rowsKey: string) {
  const frame = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  const [edges, setEdges] = useState({ above: false, below: false });

  const readEdges = useCallback(() => {
    const el = list.current;
    if (!el) return;
    const next = { above: el.scrollTop > 2, below: el.scrollTop + el.clientHeight < el.scrollHeight - 2 };
    setEdges((now) => (now.above === next.above && now.below === next.below ? now : next));
  }, []);

  const measure = useCallback(() => {
    const room = frame.current?.clientHeight ?? 0;
    const rows = list.current ? [...list.current.children].map((row) => (row as HTMLElement).offsetHeight) : [];
    const all = rows.reduce((sum, h) => sum + h, 0) + 2 * LIST_PAD;
    // Nothing to measure yet, or everything fits: the list is simply as tall as its rows.
    if (!room || !all || all <= room) {
      setHeight(null);
    } else {
      let fits = LIST_PAD;
      for (const h of rows) {
        if (fits + h + LIST_PAD > room) break;
        fits += h;
      }
      setHeight(Math.max(fits + LIST_PAD, Math.min(room, (rows[0] ?? 0) + 2 * LIST_PAD)));
    }
    readEdges();
  }, [readEdges]);

  useLayoutEffect(() => {
    measure();
    if (typeof ResizeObserver === "undefined" || !frame.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, [measure, rowsKey]);

  return { frame, list, height, edges, onScroll: readEdges };
}

export function LiveFeed({
  events,
  figures,
  details,
  names,
  hrefOf,
  onHover,
  max,
  scrolls = false,
  quiet = false,
  empty = "Nothing has happened yet. The first pulse shows here.",
  className,
}: {
  /** Newest first. */
  events: ActivityEvent[];
  /** The three numbers on top; left out in a chat's own map. */
  figures?: LiveFigures;
  /** A selected node's details, between the figures and the rows. */
  details?: ReactNode;
  /** The names a sentence may name, set in medium weight. */
  names: string[];
  hrefOf?: (event: ActivityEvent) => string | null;
  onHover?: (event: ActivityEvent | null) => void;
  max?: number;
  /** The panel has a height of its own (it stands beside the map): the rows scroll inside it. */
  scrolls?: boolean;
  /**
   * A replay is playing: its rows aren't read out one by one (the map's own
   * status line says a replay is on). The list is a new one when it ends, so
   * the rows that come back aren't read out either.
   */
  quiet?: boolean;
  empty?: string;
  className?: string;
}) {
  const rows = feedRows(events, max);
  const times = rowTimes(rows);
  const fit = useWholeRows(rows.map((row) => `${row.event.id}:${row.count}`).join("|"));
  const list = (
    <ol
      key={quiet ? "replay" : "live"}
      ref={fit.list}
      role="log"
      aria-live={quiet ? "off" : "polite"}
      aria-relevant="additions"
      className={cn("py-1.5", scrolls && "tethr-live-rows")}
      style={scrolls && fit.height ? { maxHeight: fit.height } : undefined}
      data-above={scrolls && fit.edges.above ? "true" : undefined}
      data-below={scrolls && fit.edges.below ? "true" : undefined}
      onScroll={scrolls ? fit.onScroll : undefined}
      onMouseLeave={() => onHover?.(null)}
    >
      {rows.map((row, i) => (
        <li key={row.event.id} className="tethr-live-row">
          <FeedLine row={row} time={times[i]!} names={names} href={hrefOf?.(row.event) ?? null} onHover={onHover} />
        </li>
      ))}
    </ol>
  );
  return (
    <section aria-label="What just happened" className={cn("flex min-h-0 flex-col", className)}>
      {figures ? <LiveFigureRow figures={figures} className="shrink-0 border-b tethr-rule px-4 pb-4 pt-4" /> : null}
      {details ? <div className="shrink-0 border-b tethr-rule">{details}</div> : null}
      {!rows.length ? (
        <p className="px-4 py-6 text-[12.5px] leading-relaxed tethr-text-3">{empty}</p>
      ) : scrolls ? (
        <div ref={fit.frame} className="min-h-0 flex-1">
          {list}
        </div>
      ) : (
        list
      )}
    </section>
  );
}

const LINE = "flex w-full items-start gap-2.5 px-4 py-[7px] text-left text-[12.5px] leading-[17px] transition-colors";
const LINE_ACTIVE = "hover:bg-[var(--tethr-frost-strong)] focus-visible:bg-[var(--tethr-frost-strong)] focus-visible:outline-none";

function FeedLine({ row, time, names, href, onHover }: { row: FeedRow; time: string; names: string[]; href: string | null; onHover?: (event: ActivityEvent | null) => void }) {
  const { event, count } = row;
  const hover = { onMouseEnter: () => onHover?.(event), onFocus: () => onHover?.(event), onBlur: () => onHover?.(null) };
  const inside = (
    <>
      {/* The time shows on the first row of its minute; the rows under it leave the column empty. */}
      <time dateTime={event.at} className="w-[52px] shrink-0 font-mono text-[10.5px] tabular-nums tethr-text-3">
        {time}
      </time>
      {/* Level with the first line. Still: the map's own dots are the ones that pulse. */}
      <StatusDot tone={toneDot(event.tone)} className="mt-[5.5px] shrink-0 animate-none" />
      <span className="min-w-0 flex-1 text-foreground/85">
        {emphasize(event.text, names).map((part, i) =>
          part.strong ? (
            <span key={i} className="whitespace-nowrap font-medium text-foreground">
              {part.text}
            </span>
          ) : (
            part.text
          ),
        )}
        {count > 1 ? <span className="ml-1.5 font-mono text-[10.5px] tabular-nums tethr-text-3">and {count - 1} more</span> : null}
      </span>
    </>
  );
  // A row that leads somewhere is a link; one that doesn't can still be focused, to light its path.
  // With no path to light (a chat's own map), it's only words: no tab stop.
  if (href) {
    return (
      <Link to={href} className={cn(LINE, LINE_ACTIVE)} {...hover}>
        {inside}
      </Link>
    );
  }
  if (!onHover) return <div className={LINE}>{inside}</div>;
  return (
    <div tabIndex={0} className={cn(LINE, LINE_ACTIVE)} {...hover}>
      {inside}
    </div>
  );
}
