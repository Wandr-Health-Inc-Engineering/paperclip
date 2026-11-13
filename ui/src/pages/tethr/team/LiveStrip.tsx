import { History, Radio } from "lucide-react";
import { STRIP_WINDOW_MS, type StripTick } from "@/lib/tethr-live-events";

// Under the live map (phase 30b): the last 60 minutes as a hairline with a tick
// per event, and Replay, which plays that hour on the map at speed. A tick is
// taller where a person was asked or something was held. Pressing the button
// again (or Esc) returns to live.

export function LiveStrip({
  ticks,
  now,
  replaying,
  onReplay,
  onLive,
}: {
  /** One per event in the last hour, oldest first. */
  ticks: StripTick[];
  now: number;
  /** While the hour replays: how far it has got. */
  replaying: { played: number; total: number; at: string | null } | null;
  onReplay: () => void;
  onLive: () => void;
}) {
  const head = replaying?.at ? Math.max(0, Math.min(1, 1 - (now - Date.parse(replaying.at)) / STRIP_WINDOW_MS)) : null;
  const summary = ticks.length ? `${ticks.length} ${ticks.length === 1 ? "event" : "events"} in the last hour` : "Nothing in the last hour";
  return (
    // Edge to edge with the map's panel above it: the label starts where the panel does, the button ends where it ends.
    <div className="flex items-center gap-3">
      <span className="shrink-0 font-mono text-[10px] uppercase tracking-[0.14em] tethr-text-3">60 min</span>
      <div className="tethr-live-strip-track min-w-0 flex-1" role="img" aria-label={summary}>
        {ticks.map((tick, i) => (
          <i key={tick.id} style={{ left: `${tick.at * 100}%` }} data-weight={tick.tone === "waiting" || tick.tone === "bad" ? "strong" : undefined} data-played={replaying ? String(i < replaying.played) : undefined} />
        ))}
        {head !== null ? <b className="tethr-live-strip-head" style={{ left: `${head * 100}%` }} /> : null}
      </div>
      <span className="shrink-0 font-mono text-[10px] uppercase tracking-[0.14em] tethr-text-3">now</span>
      {replaying ? (
        <button type="button" onClick={onLive} className="tethr-btn tethr-btn-glass tethr-touch-sized h-7 shrink-0 px-3 text-[12px] pointer-coarse:h-9">
          <Radio className="h-3 w-3" />
          Back to live
          <span className="font-mono text-[10.5px] tabular-nums tethr-text-3" aria-hidden="true">
            {replaying.played}/{replaying.total}
          </span>
        </button>
      ) : (
        <button type="button" onClick={onReplay} disabled={!ticks.length} className="tethr-btn tethr-btn-glass tethr-touch-sized h-7 shrink-0 px-3 text-[12px] pointer-coarse:h-9" title="Play the last hour on the map">
          <History className="h-3 w-3" />
          Replay
        </button>
      )}
    </div>
  );
}
