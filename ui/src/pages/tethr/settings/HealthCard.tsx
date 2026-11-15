import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { StatusDot } from "@/components/tethr/primitives";
import { checkedLine, checksToShow, fetchHealth, healthQueryKey, healthSummary, slackAlertsLine, type TethrHealthCheck } from "@/lib/tethr-health";
import { Toggle } from "../setup/controls";

// Health on the Integrations page (phase 34): tethr's own checks, the same ones
// an outside pinger reads. Compact: with nothing wrong it is one line; a check
// that warns or fails shows with its sentence; "Show all" lists every check.
// Read-only, and the address it reads needs no sign-in, so everyone sees it. Its
// one setting, whether alerts also post to Slack, is an admin's (off by default).

const REFRESH_MS = 60_000;

function CheckRow({ check }: { check: TethrHealthCheck }) {
  return (
    <li className="tethr-inset flex items-start gap-2.5 rounded-[10px] px-3 py-2.5">
      <StatusDot tone={check.status} className="mt-[0.5em] shrink-0" />
      <p className="min-w-0 break-words text-[13px] leading-relaxed">
        <span className="font-medium">{check.name}</span>
        <span className="text-muted-foreground"> · {check.detail}</span>
      </p>
    </li>
  );
}

/** Whether health alerts also post in tethr's Slack channel: an admin switches it; anyone else reads it. */
export interface SlackAlertsSetting {
  on: boolean;
  locked: boolean;
  onChange: (on: boolean) => void;
}

function SlackAlertsRow({ setting }: { setting: SlackAlertsSetting }) {
  return (
    <div className="flex items-start gap-3 border-t border-[var(--tethr-rim)] pt-3">
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium">Post alerts to Slack</p>
        <p className="text-[12px] text-muted-foreground">{slackAlertsLine(setting.on)}</p>
      </div>
      {setting.locked ? null : <Toggle on={setting.on} onChange={setting.onChange} label="Post alerts to Slack" />}
    </div>
  );
}

export function HealthCard({ slackAlerts }: { slackAlerts?: SlackAlertsSetting }) {
  const [showAll, setShowAll] = useState(false);
  const { data: health, isError, isFetching, refetch } = useQuery({ queryKey: healthQueryKey, queryFn: fetchHealth, refetchInterval: REFRESH_MS, retry: false });

  if (!health) {
    if (!isError) return null;
    return (
      <section className="tethr-panel p-4" aria-label="Health">
        <p className="flex items-center gap-2 text-[15px] font-medium tracking-[-0.01em]">
          <StatusDot tone="bad" />
          Health
        </p>
        <p className="mt-1.5 text-sm text-muted-foreground">tethr's health couldn't be read. The server may be restarting.</p>
      </section>
    );
  }

  const shown = checksToShow(health, showAll);
  const hidden = health.checks.length - shown.length;
  return (
    <section className="tethr-panel space-y-3 p-4" aria-label="Health">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-[15px] font-medium tracking-[-0.01em]">
            <StatusDot tone={health.status} />
            Health
          </p>
          <p className="mt-1.5 text-sm text-muted-foreground">{healthSummary(health)}</p>
          {isError ? <p className="mt-1 text-[12px] text-[var(--tethr-bad)]">Couldn't check again just now. This is the last reading.</p> : null}
        </div>
        <button type="button" onClick={() => void refetch()} disabled={isFetching} className="tethr-btn tethr-btn-glass h-8 shrink-0 px-3.5 text-[12.5px]">
          {isFetching ? "Checking" : "Check again"}
        </button>
      </div>
      {shown.length ? (
        <ul className="space-y-2">
          {shown.map((check) => (
            <CheckRow key={check.key} check={check} />
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <p className="tethr-eyebrow text-[10px]">{checkedLine(health)} · what an outside pinger reads</p>
        {showAll || hidden > 0 ? (
          <button type="button" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll} className="tethr-btn tethr-btn-ghost h-8 px-3 text-[12.5px]">
            {showAll ? "Show less" : `Show all ${health.checks.length}`}
          </button>
        ) : null}
      </div>
      {slackAlerts ? <SlackAlertsRow setting={slackAlerts} /> : null}
    </section>
  );
}
