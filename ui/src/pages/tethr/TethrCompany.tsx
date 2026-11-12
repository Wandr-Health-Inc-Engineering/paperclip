import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArrowRight, Settings2, Sparkles } from "lucide-react";
import { PageSkeleton } from "@/components/PageSkeleton";
import { Nebula } from "@/components/tethr/Nebula";
import { AgentGlyph, StatusDot, formatRelative } from "@/components/tethr/primitives";
import { useBreadcrumbs } from "../../context/BreadcrumbContext";
import { useCompany } from "../../context/CompanyContext";
import { Link, useNavigate } from "../../lib/router";
import { cn } from "@/lib/utils";
import { agentStatusWords, agentTone, dollars, orderTeam } from "@/lib/tethr-team";
import { AgentSettingsSheet } from "./chat/agent-settings";
import { TETHR_ARCHIVE_PAUSE_REASON, tethrApi, tethrKeys, type TethrTeamAgent } from "@/api/tethr";

// The Team page (rebuilt 2026-11-11, Mark: "rework the teams page to be cleaner").
// It used to draw the old org (divisions, a CEO, "system · infrastructure", cards of
// reports-to / cap / heartbeat). Now: tethr, who leads, then one quiet row per agent
// (a lead's sub-team under it): what it does, what it's doing, what it has spent. A row
// opens the agent's chat; the gear opens its settings. Sage sits apart, behind the
// scenes. The old setup's archived agents fold into one line at the bottom.

export function TethrCompany() {
  const { selectedCompanyId } = useCompany();
  const { setBreadcrumbs } = useBreadcrumbs();
  const [settingsTag, setSettingsTag] = useState<string | null>(null);

  useEffect(() => {
    setBreadcrumbs([{ label: "Team" }]);
  }, [setBreadcrumbs]);

  const { data, isLoading, isError } = useQuery({
    queryKey: tethrKeys.team(selectedCompanyId!),
    queryFn: () => tethrApi.team(selectedCompanyId!),
    enabled: !!selectedCompanyId,
    refetchInterval: 15_000,
  });

  if (!selectedCompanyId || isLoading) return <PageSkeleton />;
  if (isError || !data) return <div className="tethr-empty px-6 py-10 text-center text-[13px]">The team didn't load. It retries on its own.</div>;

  const team = data.agents.filter((a) => !a.sandbox);
  const behindTheScenes = data.agents.filter((a) => a.sandbox);
  const spent = team.reduce((n, a) => n + a.spentMonthlyCents, 0);
  const budget = team.reduce((n, a) => n + (a.paused ? 0 : a.budgetMonthlyCents), 0);
  const working = team.filter((a) => a.running).length;

  return (
    <div className="mx-auto max-w-3xl space-y-6 pb-8">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <p className="max-w-[56ch] text-[13.5px] leading-relaxed text-muted-foreground">
          {team.length
            ? `tethr leads ${team.length === 1 ? "one agent" : `${team.length} agents`}. Each works in its own chat and reports back${working ? `; ${working} working now` : ""}.`
            : "tethr leads the team. It adds agents when there's work that needs an owner."}
        </p>
        {team.length ? (
          <p className="flex shrink-0 items-baseline gap-1.5" aria-label={`${dollars(spent)} of ${dollars(budget)} spent this month`}>
            <span className="tethr-figure text-[22px] leading-none">{dollars(spent)}</span>
            <span className="text-[12px] text-muted-foreground">of {dollars(budget)} this month</span>
          </p>
        ) : null}
      </header>

      <Link to="/chat" className="tethr-panel group flex items-center gap-3 px-4 py-3.5 transition-colors hover:bg-[var(--tethr-frost-strong)]">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-[12px] bg-[var(--tethr-frost)] shadow-[inset_0_0_0_1px_var(--tethr-rim)]">
          <Nebula still className="text-[26px] text-foreground" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[14.5px] font-medium">tethr</span>
          <span className="block truncate text-[12.5px] text-muted-foreground">Leads the team, talks to you, hands out the work</span>
        </span>
        <span className="inline-flex shrink-0 items-center gap-1 text-[12.5px] text-muted-foreground transition-colors group-hover:text-foreground">
          <span className="hidden sm:inline">Open chat</span>
          <ArrowRight className="h-3.5 w-3.5" aria-label="Open chat" />
        </span>
      </Link>

      <section className="space-y-2" aria-label="Agents">
        <h2 className="tethr-eyebrow px-1">Agents</h2>
        {team.length ? (
          <ul className="tethr-panel overflow-hidden">
            {orderTeam(team).map(({ agent, depth }) => (
              <AgentRow key={agent.tag} agent={agent} depth={depth} onSettings={() => setSettingsTag(agent.tag)} />
            ))}
          </ul>
        ) : (
          <EmptyTeam companyId={selectedCompanyId} />
        )}
      </section>

      {behindTheScenes.length ? (
        <section className="space-y-2" aria-label="Behind the scenes">
          <h2 className="tethr-eyebrow px-1">Behind the scenes</h2>
          <ul className="tethr-panel overflow-hidden">
            {behindTheScenes.map((a) => (
              <AgentRow key={a.tag} agent={a} depth={0} onSettings={() => setSettingsTag(a.tag)} />
            ))}
          </ul>
        </section>
      ) : null}

      <ArchivedLine companyId={selectedCompanyId} />

      {settingsTag ? <AgentSettingsSheet companyId={selectedCompanyId} tag={settingsTag} onClose={() => setSettingsTag(null)} /> : null}
    </div>
  );
}

/** One agent: what it is, what it's doing, what it has spent. The row opens its chat. */
function AgentRow({ agent, depth, onSettings }: { agent: TethrTeamAgent; depth: 0 | 1; onSettings: () => void }) {
  const status = agentStatusWords(agent);
  const tone = agentTone(agent);
  const skills = agent.skills?.length ?? 0;
  const meta = [
    agent.lastReportAt ? `reported ${formatRelative(agent.lastReportAt)}` : null,
    skills ? `${skills} ${skills === 1 ? "skill" : "skills"}` : null,
    `${dollars(agent.spentMonthlyCents)} of ${dollars(agent.budgetMonthlyCents)}`,
  ].filter(Boolean);
  return (
    <li className={cn("flex items-center border-b tethr-rule last:border-b-0", agent.paused && "opacity-70")}>
      <Link
        to={`/chat?chat=${agent.threadId}`}
        title={agent.mission}
        className={cn("flex min-w-0 flex-1 items-center gap-3 py-3 pl-4 pr-2 transition-colors hover:bg-[var(--tethr-frost)]", depth === 1 && "pl-11")}
      >
        {depth === 1 ? <span className="-ml-4 mr-0.5 h-6 w-px shrink-0 bg-[var(--tethr-rim-strong)]" aria-hidden="true" /> : null}
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] bg-[var(--tethr-frost)] shadow-[inset_0_0_0_1px_var(--tethr-rim)]">
          <AgentGlyph icon={agent.icon} className="h-4 w-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="truncate text-[14px] font-medium">{agent.name}</span>
            {agent.lead && agent.subTeam.length ? <span className="tethr-eyebrow shrink-0">lead · {agent.subTeam.length}</span> : null}
          </span>
          <span className="block truncate text-[12.5px] text-muted-foreground">{agent.title}</span>
          {/* On a phone the status sits under the title; on a wider screen it has its own column. */}
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[12px] tethr-text-3 sm:hidden">
            <StatusDot tone={tone} />
            <span className="truncate">{status}</span>
          </span>
        </span>
        <span className="hidden w-[210px] shrink-0 flex-col items-end gap-0.5 text-right sm:flex">
          <span className="flex max-w-full items-center gap-1.5 text-[12.5px]">
            <StatusDot tone={tone} />
            <span className="truncate">{status}</span>
          </span>
          <span className="max-w-full truncate font-mono text-[10.5px] tabular-nums tethr-text-3">{meta.join(" · ")}</span>
        </span>
      </Link>
      <button
        type="button"
        onClick={onSettings}
        aria-label={`${agent.name}'s settings`}
        title="Settings"
        className="tethr-btn tethr-btn-ghost tethr-touch-sized mr-2 h-8 w-8 shrink-0 p-0 pointer-coarse:h-10 pointer-coarse:w-10"
      >
        <Settings2 className="h-4 w-4" />
      </button>
    </li>
  );
}

/** No agents yet: tethr can suggest a starting team in the chat. */
function EmptyTeam({ companyId }: { companyId: string }) {
  const navigate = useNavigate();
  const propose = useMutation({
    mutationFn: () => tethrApi.proposeTeam(companyId),
    onSuccess: () => navigate("/chat"),
  });
  return (
    <div className="tethr-empty flex flex-col items-center gap-3 px-6 py-8 text-center">
      <p className="max-w-[44ch] text-[13px] text-muted-foreground">No agents yet. tethr proposes one when there's ongoing work that needs an owner, or you can ask it for a starting team.</p>
      <button type="button" className="tethr-btn tethr-btn-glass h-9 px-4 text-[13px]" disabled={propose.isPending} onClick={() => propose.mutate()}>
        <Sparkles className="h-3.5 w-3.5" />
        {propose.isPending ? "Asking…" : "Ask tethr to suggest agents"}
      </button>
      {propose.isError ? <p className="text-[12px] text-[var(--tethr-bad)]">{(propose.error as Error).message}</p> : null}
    </div>
  );
}

/**
 * The old setup's specialists, archived by the fresh start (paused, never deleted), in
 * one quiet line. Restore brings them all back as they were.
 */
function ArchivedLine({ companyId }: { companyId: string }) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const { data } = useQuery({ queryKey: tethrKeys.overview(companyId), queryFn: () => tethrApi.overview(companyId) });
  const archived = (data?.agents ?? []).filter((e) => e.agent.status === "paused" && e.agent.pauseReason === TETHR_ARCHIVE_PAUSE_REASON);
  const restore = useMutation({
    mutationFn: () => tethrApi.restoreSpecialists(companyId),
    onSuccess: () => {
      setConfirming(false);
      queryClient.invalidateQueries({ queryKey: tethrKeys.overview(companyId) });
      queryClient.invalidateQueries({ queryKey: tethrKeys.team(companyId) });
    },
  });
  if (!archived.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t tethr-rule px-1 pt-4 text-[12.5px] tethr-text-3">
      <Archive className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 flex-1">
        {archived.length} archived from the old setup: {archived.map((e) => e.profile.tag).join(" ")}
      </span>
      {confirming ? (
        <span className="flex items-center gap-2">
          <span>Restore all {archived.length}?</span>
          <button type="button" onClick={() => restore.mutate()} disabled={restore.isPending} className="tethr-btn tethr-btn-primary h-7 px-3 text-[12px]">
            {restore.isPending ? "Restoring…" : "Restore"}
          </button>
          <button type="button" onClick={() => setConfirming(false)} disabled={restore.isPending} className="tethr-btn tethr-btn-ghost h-7 px-3 text-[12px]">
            Cancel
          </button>
        </span>
      ) : (
        <button type="button" onClick={() => setConfirming(true)} className="underline-offset-2 transition-colors hover:text-foreground hover:underline">
          Restore
        </button>
      )}
      {restore.isError ? <p className="w-full text-[12px] text-[var(--tethr-bad)]">{(restore.error as Error).message}</p> : null}
    </div>
  );
}
