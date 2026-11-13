import type { ActivityEvent } from "@paperclipai/shared/tethr-activity";
import { StatusDot } from "@/components/tethr/primitives";
import { Link } from "@/lib/router";
import { cn } from "@/lib/utils";
import { clockTime, emphasize, feedRows, toneDot, type FeedRow, type LiveFigures } from "@/lib/tethr-live-events";

// The live map's feed (phase 30b): three figures, then what just happened in
// plain words, newest first. Every pulse on the map is a row here. Hovering or
// focusing a row lights its two nodes and the path between them; clicking it
// opens the thing it is about.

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

export function LiveFeed({
  events,
  figures,
  names,
  hrefOf,
  onHover,
  max,
  empty = "Nothing has happened yet. The first pulse shows here.",
  className,
}: {
  /** Newest first. */
  events: ActivityEvent[];
  /** The three numbers on top; left out in a chat's own map. */
  figures?: LiveFigures;
  /** The names a sentence may name, set in medium weight. */
  names: string[];
  hrefOf?: (event: ActivityEvent) => string | null;
  onHover?: (event: ActivityEvent | null) => void;
  max?: number;
  empty?: string;
  className?: string;
}) {
  const rows = feedRows(events, max);
  return (
    <section aria-label="What just happened" className={cn("flex min-h-0 flex-col", className)}>
      {figures ? <LiveFigureRow figures={figures} className="shrink-0 border-b tethr-rule px-4 pb-4 pt-4" /> : null}
      {rows.length ? (
        <ol role="log" aria-live="polite" aria-relevant="additions" className="min-h-0 flex-1 overflow-y-auto py-1.5" onMouseLeave={() => onHover?.(null)}>
          {rows.map((row) => (
            <li key={row.event.id} className="tethr-live-row">
              <FeedLine row={row} names={names} href={hrefOf?.(row.event) ?? null} onHover={onHover} />
            </li>
          ))}
        </ol>
      ) : (
        <p className="px-4 py-6 text-[12.5px] leading-relaxed tethr-text-3">{empty}</p>
      )}
    </section>
  );
}

const LINE = "flex w-full items-start gap-2.5 px-4 py-[7px] text-left text-[12.5px] leading-[17px] transition-colors";
const LINE_ACTIVE = "hover:bg-[var(--tethr-frost-strong)] focus-visible:bg-[var(--tethr-frost-strong)] focus-visible:outline-none";

function FeedLine({ row, names, href, onHover }: { row: FeedRow; names: string[]; href: string | null; onHover?: (event: ActivityEvent | null) => void }) {
  const { event, count } = row;
  const hover = { onMouseEnter: () => onHover?.(event), onFocus: () => onHover?.(event), onBlur: () => onHover?.(null) };
  const inside = (
    <>
      <time dateTime={event.at} className="w-[52px] shrink-0 font-mono text-[10.5px] tabular-nums tethr-text-3">
        {clockTime(event.at)}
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
  if (href) {
    return (
      <Link to={href} className={cn(LINE, LINE_ACTIVE)} {...hover}>
        {inside}
      </Link>
    );
  }
  return (
    <div tabIndex={0} className={cn(LINE, LINE_ACTIVE)} {...hover}>
      {inside}
    </div>
  );
}
