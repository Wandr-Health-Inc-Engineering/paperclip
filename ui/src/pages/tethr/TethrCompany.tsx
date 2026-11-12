import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArrowRight, Settings2, Sparkles } from "lucide-react";
import { PageSkeleton } from "@/components/PageSkeleton";
import { Nebula } from "@/components/tethr/Nebula";
import { AgentGlyph, StatusDot, formatRelative, type StatusTone } from "@/components/tethr/primitives";
import { useBreadcrumbs } from "../../context/BreadcrumbContext";
import { useCompany } from "../../context/CompanyContext";
import { Link, useNavigate } from "../../lib/router";
import { cn } from "@/lib/utils";
import { reportLead } from "@/lib/tethr-cards";
import { skillTitle } from "@/lib/tethr-skills";
import { dollars } from "@/lib/tethr-team";
import { AgentSettingsSheet } from "./chat/agent-settings";
import { TETHR_ARCHIVE_PAUSE_REASON, tethrApi, tethrKeys, type TethrTeamAgent } from "@/api/tethr";

// The Team page (redone 2026-11-11, Mark: the first rebuild read as "AI slop… we can
// do much better"). It reads like a team, not a table: tethr up top; then what
// needs attention, only when something does; then each agent as a person, led by
// what it last reported rather than by labels. A lead's sub-team sits inside its card.
// Status shows only when it's news (working, needs you, waiting, paused), money only
// once something's been spent, and Sage gets a quiet line of its own at the end.

const chatOf = (a: Pick<TethrTeamAgent, "threadId">) => `/chat?chat=${a.threadId}`;

/** Status worth showing: anything but "idle, waiting for its next run". */
function notable(a: TethrTeamAgent): { tone: StatusTone; words: string } | null {
  if (a.waitingFor?.length) return { tone: "warn", words: `Waiting for ${a.waitingFor.join(", ")}` };
  if (a.waitingOnYou > 0) return { tone: "warn", words: a.waitingOnYou === 1 ? "Needs you" : `${a.waitingOnYou} things need you` };
  if (a.running) return { tone: "live", words: "Working now" };
  if (a.paused) return { tone: "paused", words: "Paused" };
  return null;
}

/** When it works, in a few words. */
function cadence(a: TethrTeamAgent): string {
  if (a.schedule) return `Runs ${a.schedule.short ?? a.schedule.words}`;
  return `Works when ${a.leadTag ?? "tethr"} hands it a task`;
}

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
  // What Sage last learned (the Skills page's data, usually already loaded).
  const { data: map } = useQuery({
    queryKey: tethrKeys.growthMap(selectedCompanyId!),
    queryFn: () => tethrApi.growthMap(selectedCompanyId!),
    enabled: !!selectedCompanyId,
  });

  if (!selectedCompanyId || isLoading) return <PageSkeleton />;
  if (isError || !data) return <div className="tethr-empty px-6 py-10 text-center text-[13px]">The team didn't load. It retries on its own.</div>;

  const team = data.agents.filter((a) => !a.sandbox);
  const sage = data.agents.find((a) => a.sandbox) ?? null;
  // A sub-agent whose lead isn't on the roster any more (removed on the Agents page) stands on its own,
  // as it does in the chat's drawer (orderTeam).
  const tags = new Set(team.map((a) => a.tag));
  const onTop = (a: TethrTeamAgent) => !a.leadTag || !tags.has(a.leadTag);
  const leads = team.filter((a) => onTop(a) && a.subTeam.length);
  const solo = team
    .filter((a) => onTop(a) && !a.subTeam.length)
    // Who reported most recently first; paused ones last.
    .sort((a, b) => Number(a.paused) - Number(b.paused) || (b.lastReport?.at ?? "").localeCompare(a.lastReport?.at ?? ""));
  const subsOf = (lead: TethrTeamAgent) => team.filter((s) => s.leadTag === lead.tag);
  const attention = team.map((a) => ({ a, n: notable(a) })).filter((x) => x.n && x.n.tone !== "paused");
  const spent = team.reduce((n, a) => n + a.spentMonthlyCents, 0);
  const budget = team.reduce((n, a) => n + (a.paused ? 0 : a.budgetMonthlyCents), 0);

  return (
    <div className="mx-auto max-w-4xl space-y-8 pb-10">
      <header className="flex items-center gap-4">
        <span className="grid h-12 w-12 shrink-0 place-items-center rounded-[14px] bg-[var(--tethr-frost)] shadow-[inset_0_0_0_1px_var(--tethr-rim)]">
          <Nebula still className="text-[30px] text-foreground" />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="text-[19px] font-medium leading-tight tracking-[-0.015em]">tethr{team.length ? ` and ${team.length === 1 ? "one agent" : `${team.length} agents`}` : ""}</h1>
          <p className="mt-0.5 text-[13.5px] leading-snug text-muted-foreground">You talk to tethr. It hands the work out and tells you what came back.</p>
        </div>
        <Link to="/chat" className="tethr-btn tethr-btn-glass hidden h-9 shrink-0 px-4 text-[13px] sm:inline-flex">
          Open chat
        </Link>
      </header>

      {attention.length ? (
        <section aria-label="Needs attention" className="tethr-panel divide-y divide-[var(--tethr-rim)] overflow-hidden">
          {attention.map(({ a, n }) => (
            <Link key={a.tag} to={chatOf(a)} className="flex items-center gap-3 px-4 py-3 text-[13.5px] transition-colors hover:bg-[var(--tethr-frost)]">
              <StatusDot tone={n!.tone} />
              <span className="min-w-0 flex-1 truncate">
                <span className="font-medium">{a.name}</span> <span className="text-muted-foreground">· {n!.words.charAt(0).toLowerCase() + n!.words.slice(1)}</span>
              </span>
              <ArrowRight className="h-3.5 w-3.5 shrink-0 tethr-text-3" />
            </Link>
          ))}
        </section>
      ) : null}

      {team.length ? (
        // grid-cols-1 = minmax(0, 1fr): one-line text inside a card can't widen the column past the screen.
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {leads.map((lead) => (
            <AgentCard key={lead.tag} agent={lead} subs={subsOf(lead)} wide onSettings={setSettingsTag} />
          ))}
          {solo.map((a) => (
            <AgentCard key={a.tag} agent={a} subs={[]} onSettings={setSettingsTag} />
          ))}
        </div>
      ) : (
        <EmptyTeam companyId={selectedCompanyId} />
      )}

      <footer className="space-y-3 border-t tethr-rule pt-5 text-[13px] text-muted-foreground">
        {sage ? (
          <div className="flex items-center gap-3">
            <Link to={chatOf(sage)} className="flex min-w-0 flex-1 items-center gap-3 transition-colors hover:text-foreground">
              <AgentGlyph icon={sage.icon} className="h-4 w-4 shrink-0" />
              <span className="min-w-0">
                <span className="font-medium text-foreground">Sage</span> learns skills for the team
                {sage.paused ? " (paused)" : ""}
                {map?.sage?.lastSkill ? `. Last learned: ${skillTitle(map.sage.lastSkill.name)}${map.sage.lastSkill.forAgent ? ` for ${map.sage.lastSkill.forAgent}` : ""}, ${formatRelative(map.sage.lastSkill.at)}.` : "."}
              </span>
            </Link>
            <SettingsButton name="Sage" onClick={() => setSettingsTag(sage.tag)} />
          </div>
        ) : null}
        {team.length ? (
          <p className="tabular-nums">
            {spent ? `${dollars(spent)} spent this month, of ${dollars(budget)} the team may spend.` : `Nothing spent this month; the team may spend up to ${dollars(budget)}.`}
          </p>
        ) : null}
        <ArchivedLine companyId={selectedCompanyId} />
      </footer>

      {settingsTag ? <AgentSettingsSheet companyId={selectedCompanyId} tag={settingsTag} onClose={() => setSettingsTag(null)} /> : null}
    </div>
  );
}

function SettingsButton({ name, onClick, className }: { name: string; onClick: () => void; className?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${name}'s settings`}
      title="Settings"
      className={cn("tethr-btn tethr-btn-ghost tethr-touch-sized relative z-10 h-8 w-8 shrink-0 p-0 pointer-coarse:h-10 pointer-coarse:w-10", className)}
    >
      <Settings2 className="h-4 w-4" />
    </button>
  );
}

/**
 * One agent, as a person on the team: who it is, what it last reported, when it works.
 * The card opens its chat; a lead's sub-team sits inside, each opening its own.
 */
function AgentCard({ agent, subs, wide, onSettings }: { agent: TethrTeamAgent; subs: TethrTeamAgent[]; wide?: boolean; onSettings: (tag: string) => void }) {
  const status = notable(agent);
  const lead = reportLead(agent.lastReport?.body);
  return (
    <article className={cn("tethr-panel group relative flex flex-col gap-4 p-5 transition-colors hover:bg-[var(--tethr-frost-strong)]", wide && "md:col-span-2", agent.paused && "opacity-75")}>
      <div className="flex items-start gap-3.5">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-[12px] bg-[var(--tethr-frost)] shadow-[inset_0_0_0_1px_var(--tethr-rim)]">
          <AgentGlyph icon={agent.icon} className="h-[18px] w-[18px]" />
        </span>
        <div className="min-w-0 flex-1 pt-0.5">
          {/* The whole card opens its chat (the link's box covers it); the controls inside sit above. */}
          <Link to={chatOf(agent)} className="text-[16px] font-medium leading-tight tracking-[-0.01em] after:absolute after:inset-0 after:rounded-[inherit] after:content-['']">
            {agent.name}
          </Link>
          <p className="mt-0.5 truncate text-[13px] text-muted-foreground">{agent.title}</p>
        </div>
        {status ? (
          <span className="relative z-10 mt-1 inline-flex shrink-0 items-center gap-1.5 text-[12px]">
            <StatusDot tone={status.tone} />
            <span className="hidden sm:inline">{status.words}</span>
          </span>
        ) : null}
        <SettingsButton name={agent.name} onClick={() => onSettings(agent.tag)} className="-mr-1.5 -mt-1 opacity-60 group-hover:opacity-100 pointer-coarse:opacity-100" />
      </div>

      {lead ? (
        <p className="max-w-[68ch] text-[14px] leading-relaxed">{lead}</p>
      ) : (
        <p className="text-[13.5px] text-muted-foreground">Hasn't reported yet. {agent.leadTag ? "" : "Its first report shows here."}</p>
      )}

      {subs.length ? (
        <ul className="relative z-10 -mx-2 space-y-0.5 border-t tethr-rule pt-3">
          {subs.map((s) => {
            const sStatus = notable(s);
            const sLead = reportLead(s.lastReport?.body);
            return (
              <li key={s.tag}>
                <Link to={chatOf(s)} className={cn("flex items-center gap-3 rounded-[10px] px-2 py-2 transition-colors hover:bg-[var(--tethr-frost)]", s.paused && "opacity-70")}>
                  <AgentGlyph icon={s.icon} className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px] font-medium">{s.name}</span>
                    <span className="block truncate text-[12.5px] text-muted-foreground">{sLead || s.title}</span>
                  </span>
                  {sStatus ? <StatusDot tone={sStatus.tone} title={sStatus.words} /> : null}
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}

      <p className="mt-auto text-[12px] leading-relaxed tethr-text-3">
        {[cadence(agent), agent.lastReport ? `reported ${formatRelative(agent.lastReport.at)}` : null, agent.spentMonthlyCents ? `${dollars(agent.spentMonthlyCents)} this month` : null]
          .filter(Boolean)
          .join(" · ")}
        {/* On a phone the status words move down here (the top shows just the dot). */}
        {status ? <span className="sm:hidden"> · {status.words}</span> : null}
      </p>
    </article>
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
    <div className="tethr-empty flex flex-col items-center gap-3 px-6 py-10 text-center">
      <p className="max-w-[44ch] text-[13.5px] text-muted-foreground">
        No agents yet. tethr proposes one when there's ongoing work that needs an owner, or it can suggest a starting team.
      </p>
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
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[12.5px] tethr-text-3">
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
