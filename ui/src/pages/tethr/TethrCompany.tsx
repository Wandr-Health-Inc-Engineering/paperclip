import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, Pencil, Settings2, Sparkles, UserPlus, X } from "lucide-react";
import { PageSkeleton } from "@/components/PageSkeleton";
import { Nebula } from "@/components/tethr/Nebula";
import { AgentGlyph, StatusDot, formatRelative } from "@/components/tethr/primitives";
import { useBreadcrumbs } from "../../context/BreadcrumbContext";
import { useCompany } from "../../context/CompanyContext";
import { Link, useNavigate, useSearchParams } from "../../lib/router";
import { cn } from "@/lib/utils";
import { cadenceWords, reportLead } from "@/lib/tethr-cards";
import { skillTitle } from "@/lib/tethr-skills";
import { dollars } from "@/lib/tethr-team";
import { LEVEL_NAMES, edgeOf, initials, liveLine, orgChart, orgLine, orgStatus, ownerWords, type Edge, type OrgChart, type OrgLevel } from "@/lib/tethr-org";
import { demoTeamSize } from "@/lib/tethr-live-demo";
import type { TeamView } from "@/lib/tethr-live-events";
import { AgentSettingsSheet } from "./chat/agent-settings";
import { TeamLive } from "./team/LiveView";
import { PersonSheet } from "./team/person-sheet";
import { TeamViewSwitch, useTeamView } from "./team/view-switch";
import { UnplacedSignIns } from "./team/unplaced-sign-ins";
import { IfRight } from "@/components/tethr/IfRight";
import { TETHR_ARCHIVE_PAUSE_REASON, tethrApi, tethrKeys, type TethrMember, type TethrTeamAgent } from "@/api/tethr";

// The Team page is an org chart (Mark, 2026-11-11: "formatted as an org structure and
// even show levels", and "tethr answers to us so it should have like the board / c-suite
// above tethr and a proper mapping"). Level 1 is the company's leadership, level 2 tethr,
// level 3 tethr's agents, level 4 each lead's sub-agents. Lines join each level to the
// one it answers to. Tap anyone to see what they do; their chat and settings are there.
// Wide screens get the chart with the levels down the side and the details under it;
// phones the same tree, indented, with the details in a sheet.

/** The line joining one level to the next. */
const GAP = "1.25rem";
// Stronger than a panel's rim: on this page the lines are the information.
const LINE = "bg-foreground/25";
/** The chart's columns: the level names, then one per agent on level 3. */
const LABEL_REM = 6.5;
const COLUMN_REM = 11;

type Selected = { kind: "person"; member: TethrMember } | { kind: "tethr" } | { kind: "agent"; agent: TethrTeamAgent; level: OrgLevel } | null;
type SelectKey = string | null;

const chatOf = (a: Pick<TethrTeamAgent, "threadId">) => `/chat?chat=${a.threadId}`;

export function TethrCompany() {
  const { selectedCompanyId } = useCompany();
  const { setBreadcrumbs } = useBreadcrumbs();
  const [settingsTag, setSettingsTag] = useState<string | null>(null);
  // The people editor: someone to change, or null to add someone.
  const [personSheet, setPersonSheet] = useState<{ member: TethrMember | null } | null>(null);
  const [chosenView, setView] = useTeamView();
  // `?demo`: the live map plays a scripted preview (made-up events; nothing is read or saved).
  const [params] = useSearchParams();
  const preview = params.has("demo");
  const view: TeamView = preview ? "live" : chosenView;

  useEffect(() => {
    setBreadcrumbs([{ label: "Team" }]);
  }, [setBreadcrumbs]);

  const { data, isLoading, isError } = useQuery({
    queryKey: tethrKeys.team(selectedCompanyId!),
    queryFn: () => tethrApi.team(selectedCompanyId!),
    enabled: !!selectedCompanyId,
    refetchInterval: 15_000,
  });
  // The people (setup step 1) and what each position looks after.
  const { data: setup } = useQuery({
    queryKey: tethrKeys.setup(selectedCompanyId!),
    queryFn: () => tethrApi.setup(selectedCompanyId!),
    enabled: !!selectedCompanyId,
  });
  // What Sage last learned (the Skills page's data, usually already loaded).
  const { data: map } = useQuery({
    queryKey: tethrKeys.growthMap(selectedCompanyId!),
    queryFn: () => tethrApi.growthMap(selectedCompanyId!),
    enabled: !!selectedCompanyId,
  });

  if (!selectedCompanyId || isLoading) return <PageSkeleton />;
  if (isError || !data) return <div className="tethr-empty px-6 py-10 text-center text-[13px]">The team didn't load. It retries on its own.</div>;

  const people = setup?.profile?.members.filter((m) => m.status === "active") ?? [];
  const agents = data.agents;
  const working = agents.filter((a) => !a.sandbox);
  const spent = working.reduce((n, a) => n + a.spentMonthlyCents, 0);
  const budget = working.reduce((n, a) => n + (a.paused ? 0 : a.budgetMonthlyCents), 0);
  const focusOf = (position: string) => setup?.positions.find((p) => p.key === position)?.focus ?? null;

  return (
    <div className="mx-auto max-w-6xl space-y-6 pb-10">
      {/* The words give way before the controls do: the switch stays at the top right, and the line under the title wraps. */}
      <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        {view === "live" ? (
          <div className="min-w-0 flex-1 basis-80 space-y-1">
            <h1 className="text-[19px] font-medium leading-tight tracking-[-0.015em]">What the team is doing now</h1>
            <p className="max-w-[68ch] text-[13.5px] leading-snug text-muted-foreground">{liveLine(working.length, preview ? demoTeamSize() : null)}</p>
          </div>
        ) : (
          <div className="min-w-0 flex-1 basis-80 space-y-1">
            <h1 className="text-[19px] font-medium leading-tight tracking-[-0.015em]">How the team is organized</h1>
            <p className="text-[13.5px] leading-snug text-muted-foreground">
              tethr answers to your leadership and runs {working.length === 1 ? "one agent" : `${working.length} agents`}
              {agents.some((a) => a.sandbox) ? ", with Sage learning skills for them" : ""}. Each agent answers to one person. Tap anyone to see what they do.
            </p>
          </div>
        )}
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <TeamViewSwitch view={view} onChange={setView} />
          <IfRight right="people">
            <button type="button" onClick={() => setPersonSheet({ member: null })} className="tethr-btn tethr-btn-glass h-9 shrink-0 px-4 text-[13px]">
              <UserPlus className="h-3.5 w-3.5" />
              Add someone
            </button>
          </IfRight>
        </div>
      </header>

      <UnplacedSignIns companyId={selectedCompanyId} />

      {view === "live" ? (
        <TeamLive
          companyId={selectedCompanyId}
          preview={preview}
          reportOf={(tag) => reportLead(agents.find((a) => a.tag === tag)?.lastReport?.body) || null}
          onSettings={setSettingsTag}
          onEditPerson={(memberId) => {
            const member = people.find((m) => m.id === memberId);
            if (member) setPersonSheet({ member });
          }}
        />
      ) : (
        <OrgView
          people={people}
          agents={agents}
          companyName={setup?.profile?.name ?? null}
          detail={(selected, onClose, inSheet) => (
            <Detail
              selected={selected}
              inSheet={inSheet}
              agents={agents}
              focusOf={focusOf}
              lastLearned={map?.sage?.lastSkill ?? null}
              onSettings={setSettingsTag}
              onEditPerson={(member) => setPersonSheet({ member })}
              onClose={onClose}
            />
          )}
        />
      )}

      {/* The preview's map shows a made-up team: nothing under it speaks for the real one. */}
      {preview || working.length ? null : <EmptyTeam companyId={selectedCompanyId} />}

      {preview ? null : (
        <footer className="space-y-3 border-t tethr-rule pt-5 text-[13px] text-muted-foreground">
          {working.length ? (
            <p className="tabular-nums">
              {spent ? `${dollars(spent)} spent this month, of ${dollars(budget)} the team may spend.` : `Nothing spent this month; the team may spend up to ${dollars(budget)}.`}
            </p>
          ) : null}
          <ArchivedLine companyId={selectedCompanyId} />
        </footer>
      )}

      {settingsTag ? <AgentSettingsSheet companyId={selectedCompanyId} tag={settingsTag} onClose={() => setSettingsTag(null)} /> : null}
      {personSheet ? (
        <PersonSheet
          companyId={selectedCompanyId}
          member={personSheet.member}
          answering={personSheet.member ? agents.filter((a) => !a.leadTag && !a.sandbox && a.owner?.memberId === personSheet.member!.id).map((a) => a.tag) : []}
          onClose={() => setPersonSheet(null)}
        />
      ) : null}
    </div>
  );
}

/** The chart when it fits across, else the tree; one selection for both. */
function OrgView({
  people,
  agents,
  companyName,
  detail,
}: {
  people: TethrMember[];
  agents: TethrTeamAgent[];
  companyName: string | null;
  detail: (selected: Selected, onClose: () => void, inSheet: boolean) => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const width = useWidth(ref);
  const [key, setKey] = useState<SelectKey>(null);
  const org = orgChart(agents);
  const columns = Math.max(1, org.top.length);
  const fits = width >= (LABEL_REM + columns * COLUMN_REM) * 16;

  const levelOf = (a: TethrTeamAgent): OrgLevel => (org.top.includes(a) ? 3 : 4);
  const selected: Selected = (() => {
    if (!key) return null;
    if (key === "tethr") return { kind: "tethr" };
    if (key.startsWith("p:")) {
      const member = people.find((m) => m.id === key.slice(2));
      return member ? { kind: "person", member } : null;
    }
    const agent = agents.find((a) => a.tag === key.slice(2));
    return agent ? { kind: "agent", agent, level: levelOf(agent) } : null;
  })();
  const toggle = (next: string) => setKey((k) => (k === next ? null : next));
  const close = () => setKey(null);
  const props: TreeProps = { people, org, companyName, selectedKey: selected ? key : null, toggle };
  // The details sit under the chart: bring them into view when someone is picked.
  useEffect(() => {
    if (key && fits) detailRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [key, fits]);

  return (
    <div ref={ref} style={{ "--org-gap": GAP } as CSSProperties}>
      {fits ? (
        <div className="space-y-5">
          <Chart {...props} columns={columns} />
          <div ref={detailRef}>
            {selected ? detail(selected, close, false) : <p className="text-center text-[12.5px] tethr-text-3">Select anyone on the chart to see what they do.</p>}
          </div>
        </div>
      ) : (
        <>
          <Tree {...props} />
          {selected ? <Sheet onClose={close}>{detail(selected, close, true)}</Sheet> : null}
        </>
      )}
    </div>
  );
}

/** A narrow screen's details: a sheet from the bottom (Esc or a tap outside closes it). */
function Sheet({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  return createPortal(
    <div className="tethr-scrim fixed inset-0 z-[60] flex items-end justify-center" onClick={onClose}>
      <div
        role="dialog"
        aria-label="Details"
        className="tethr-glass-heavy max-h-[85vh] w-full max-w-xl overflow-y-auto rounded-t-[18px] pb-[env(safe-area-inset-bottom,0px)]"
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

function useWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

interface TreeProps {
  people: TethrMember[];
  org: OrgChart<TethrTeamAgent>;
  companyName: string | null;
  selectedKey: SelectKey;
  toggle: (key: string) => void;
}

// ---- the chart (wide screens) ---------------------------------------------------------

function Chart({ people, org, companyName, selectedKey, toggle, columns }: TreeProps & { columns: number }) {
  const span = { gridColumn: `2 / span ${columns}` };
  return (
    <div className="overflow-x-auto pb-1">
      <div className="grid" style={{ gridTemplateColumns: `${LABEL_REM}rem repeat(${columns}, minmax(${COLUMN_REM}rem, 1fr))` }}>
        {/* Level 1: the people tethr answers to, joined below them into one line down to tethr. */}
        <LevelLabel level={1} row={1} />
        <div className="flex justify-center" style={{ ...span, gridRow: 1 }}>
          {(people.length ? people : [null]).map((m, i, all) => (
            <div key={m?.id ?? "none"} className="relative w-56 px-2" style={{ paddingBottom: GAP }}>
              <Bus at="bottom" edge={edgeOf(i, all.length)} />
              <Stem at="bottom" />
              {m ? <PersonNode member={m} selected={selectedKey === `p:${m.id}`} onSelect={() => toggle(`p:${m.id}`)} /> : <NoLeadership companyName={companyName} />}
            </div>
          ))}
        </div>

        {/* Level 2: tethr. */}
        <LevelLabel level={2} row={2} />
        <div className="flex justify-center" style={{ ...span, gridRow: 2 }}>
          <div className="relative w-56 px-2" style={{ paddingTop: GAP, paddingBottom: org.top.length ? GAP : 0 }}>
            <Stem at="top" />
            {org.top.length ? <Stem at="bottom" /> : null}
            <TethrNode agents={org.top.length} selected={selectedKey === "tethr"} onSelect={() => toggle("tethr")} />
          </div>
        </div>

        {/* Level 3: tethr's agents, each hanging from one line across. */}
        {org.top.length ? <LevelLabel level={3} row={3} /> : null}
        {org.top.map((a, i) => (
          <div key={a.tag} className="relative flex flex-col px-2" style={{ gridColumn: i + 2, gridRow: 3, paddingTop: GAP }}>
            <Bus at="top" edge={edgeOf(i, org.top.length)} />
            <Stem at="top" />
            <AgentNode agent={a} selected={selectedKey === `a:${a.tag}`} onSelect={() => toggle(`a:${a.tag}`)} className="flex-1" />
          </div>
        ))}

        {/* Level 4: a lead's sub-agents, hanging from it. */}
        {org.hasSubs ? <LevelLabel level={4} row={4} /> : null}
        {org.top.map((a, i) =>
          org.subs[a.tag]?.length ? (
            <div key={a.tag} className="px-2" style={{ gridColumn: i + 2, gridRow: 4 }}>
              <Branch
                items={org.subs[a.tag]!}
                keyOf={(s) => s.tag}
                node={(s) => <AgentNode agent={s} compact selected={selectedKey === `a:${s.tag}`} onSelect={() => toggle(`a:${s.tag}`)} />}
              />
            </div>
          ) : null,
        )}
      </div>
    </div>
  );
}

/** The level's name down the side, level with the top of its row's nodes. */
function LevelLabel({ level, row }: { level: OrgLevel; row: number }) {
  return (
    <div className="pr-3" style={{ gridColumn: 1, gridRow: row, paddingTop: level === 1 ? "0.6rem" : `calc(${GAP} + 0.6rem)` }}>
      <p className="text-[12px] font-medium leading-tight text-foreground/80">Level {level}</p>
      <p className="text-[12px] leading-tight tethr-text-3">{LEVEL_NAMES[level]}</p>
    </div>
  );
}

/** The line across a row, from the first node's centre to the last's. */
function Bus({ at, edge }: { at: "top" | "bottom"; edge: Edge }) {
  if (edge === "only") return null;
  return <span aria-hidden className={cn("absolute h-px", LINE)} style={{ [at]: 0, left: edge === "first" ? "50%" : 0, right: edge === "last" ? "50%" : 0 }} />;
}

/** The short line from a node to the row's line. */
function Stem({ at }: { at: "top" | "bottom" }) {
  return <span aria-hidden className={cn("absolute left-1/2 w-px", LINE)} style={{ [at]: 0, height: GAP }} />;
}

/**
 * Nodes hanging from the one above them, one under another, on a line down the left:
 * through each node to the next, and into the last one's middle.
 */
function Branch<T>({ items, keyOf, node, below }: { items: T[]; keyOf: (item: T) => string; node: (item: T) => ReactNode; below?: (item: T) => ReactNode }) {
  return (
    <ul className="pl-8 pt-3">
      {items.map((item, i) => {
        const last = i === items.length - 1;
        // What the line crosses above this node: the list's top space, or the space between nodes.
        const above = i === 0 ? "0.75rem" : "0.5rem";
        return (
          <li key={keyOf(item)} className={cn("relative", i > 0 && "mt-2")}>
            {last ? null : <span aria-hidden className={cn("absolute w-px", LINE)} style={{ left: "-1rem", top: `-${above}`, bottom: 0 }} />}
            <div className="relative">
              {last ? <span aria-hidden className={cn("absolute w-px", LINE)} style={{ left: "-1rem", top: `-${above}`, bottom: "50%" }} /> : null}
              <span aria-hidden className={cn("absolute h-px w-4", LINE)} style={{ left: "-1rem", top: "50%" }} />
              {node(item)}
            </div>
            {below?.(item)}
          </li>
        );
      })}
    </ul>
  );
}

// ---- the tree (phones and narrow windows) ---------------------------------------------

function Tree({ people, org, companyName, selectedKey, toggle }: TreeProps) {
  return (
    <div>
      {/* Level 1: the people, on a line down into tethr. */}
      <ul className="pl-8 pb-3">
        {(people.length ? people : [null]).map((m, i, all) => {
          const first = i === 0;
          const last = i === all.length - 1;
          return (
            <li key={m?.id ?? "none"} className={cn("relative", i > 0 && "mt-2")}>
              {/* From the first one's middle, down past the last into tethr. */}
              <span aria-hidden className={cn("absolute w-px", LINE)} style={{ left: "-1rem", top: first ? "50%" : "-0.5rem", bottom: last ? "-0.75rem" : 0 }} />
              <span aria-hidden className={cn("absolute h-px w-4", LINE)} style={{ left: "-1rem", top: "50%" }} />
              {m ? <PersonNode member={m} level={1} selected={selectedKey === `p:${m.id}`} onSelect={() => toggle(`p:${m.id}`)} /> : <NoLeadership companyName={companyName} />}
            </li>
          );
        })}
      </ul>

      {/* Level 2: tethr; its agents hang from it. */}
      <TethrNode agents={org.top.length} level={2} selected={selectedKey === "tethr"} onSelect={() => toggle("tethr")} />
      {org.top.length ? (
        <Branch
          items={org.top}
          keyOf={(a) => a.tag}
          node={(a) => <AgentNode agent={a} level={3} selected={selectedKey === `a:${a.tag}`} onSelect={() => toggle(`a:${a.tag}`)} />}
          below={(a) =>
            org.subs[a.tag]?.length ? (
              <Branch
                items={org.subs[a.tag]!}
                keyOf={(s) => s.tag}
                node={(s) => <AgentNode agent={s} level={4} compact selected={selectedKey === `a:${s.tag}`} onSelect={() => toggle(`a:${s.tag}`)} />}
              />
            ) : null
          }
        />
      ) : null}
    </div>
  );
}

// ---- nodes ----------------------------------------------------------------------------

const NODE =
  "tethr-panel flex w-full items-center gap-3 p-3 text-left transition-colors hover:bg-[var(--tethr-frost-strong)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--tethr-rim-strong)]";
const NODE_SELECTED = "bg-[var(--tethr-frost-strong)] shadow-[inset_0_0_0_1px_var(--tethr-rim-strong)]";
const TILE = "grid shrink-0 place-items-center rounded-[10px] bg-[var(--tethr-frost)] shadow-[inset_0_0_0_1px_var(--tethr-rim)]";

/** A node's text: name, a second line, and a quiet third (on phones, led by its level). */
function NodeText({ name, second, third, tone, level }: { name: string; second?: string | null; third: string; tone?: Parameters<typeof StatusDot>[0]["tone"] | null; level?: OrgLevel }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate text-[13.5px] font-medium leading-snug">{name}</span>
      {second ? <span className="block truncate text-[12px] leading-snug text-muted-foreground">{second}</span> : null}
      <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11.5px] leading-snug tethr-text-3">
        {tone ? <StatusDot tone={tone} /> : null}
        <span className="truncate">{level ? `Level ${level} · ${third}` : third}</span>
      </span>
    </span>
  );
}

function PersonNode({ member, selected, onSelect, level }: { member: TethrMember; selected: boolean; onSelect: () => void; level?: OrgLevel }) {
  return (
    <button type="button" onClick={onSelect} aria-pressed={selected} className={cn(NODE, selected && NODE_SELECTED)}>
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[var(--tethr-select)] text-[11.5px] font-medium tracking-[0.02em] text-[var(--tethr-select-fg)]">
        {initials(member.name)}
      </span>
      <NodeText name={member.name} second={member.title} third={member.role === "admin" ? "Admin" : "Member"} level={level} />
    </button>
  );
}

/** Before setup's first step names anyone: where the leadership goes. */
function NoLeadership({ companyName }: { companyName: string | null }) {
  return (
    <Link to="/setup?step=company" className="tethr-empty flex w-full items-center gap-3 p-3 text-left text-[12.5px] text-muted-foreground transition-colors hover:text-foreground">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-dashed border-[var(--tethr-rim-strong)]">?</span>
      <span>Add {companyName ? `${companyName}'s` : "your"} leadership in setup</span>
    </Link>
  );
}

function TethrNode({ agents, selected, onSelect, level }: { agents: number; selected: boolean; onSelect: () => void; level?: OrgLevel }) {
  return (
    <button type="button" onClick={onSelect} aria-pressed={selected} className={cn(NODE, selected && NODE_SELECTED)}>
      <span className={cn(TILE, "h-8 w-8")}>
        <Nebula still className="text-[20px] text-foreground" />
      </span>
      <NodeText name="tethr" second="Runs the team" third={agents === 1 ? "1 reports to it" : `${agents} report to it`} level={level} />
    </button>
  );
}

function AgentNode({ agent, selected, onSelect, compact, level, className }: { agent: TethrTeamAgent; selected: boolean; onSelect: () => void; compact?: boolean; level?: OrgLevel; className?: string }) {
  const line = orgLine(agent);
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cn(NODE, compact && "gap-2.5 p-2.5", selected && NODE_SELECTED, agent.paused && "opacity-60", className)}
    >
      <span className={cn(TILE, compact ? "h-7 w-7 rounded-[9px]" : "h-8 w-8")}>
        <AgentGlyph icon={agent.icon} className={compact ? "h-3.5 w-3.5" : "h-4 w-4"} />
      </span>
      <NodeText name={agent.name} second={compact ? null : agent.sandbox ? "Learns skills for the team" : agent.title} third={line.words} tone={line.tone} level={level} />
      {/* Whom it answers to, at a glance (a sub-agent's is its lead's, so it isn't repeated). */}
      {!compact && !agent.sandbox && agent.owner ? (
        <span
          title={`Answers to ${agent.owner.name}`}
          aria-label={`Answers to ${agent.owner.name}`}
          className="grid h-6 w-6 shrink-0 self-start place-items-center rounded-full bg-[var(--tethr-select)] text-[9.5px] font-medium tracking-[0.02em] text-[var(--tethr-select-fg)] opacity-80"
        >
          {initials(agent.owner.name)}
        </span>
      ) : null}
    </button>
  );
}

// ---- what a selected node shows -------------------------------------------------------

function Detail({
  selected,
  inSheet,
  agents,
  focusOf,
  lastLearned,
  onSettings,
  onEditPerson,
  onClose,
}: {
  selected: Selected;
  inSheet: boolean;
  agents: TethrTeamAgent[];
  focusOf: (position: string) => string | null;
  lastLearned: { name: string; forAgent?: string | null; at: string } | null;
  onSettings: (tag: string) => void;
  onEditPerson: (member: TethrMember) => void;
  onClose: () => void;
}) {
  if (!selected) return null;
  const close = (
    <button type="button" onClick={onClose} aria-label="Close" title="Close" className="tethr-btn tethr-btn-ghost tethr-touch-sized -mr-1.5 -mt-1.5 h-8 w-8 shrink-0 p-0 pointer-coarse:h-10 pointer-coarse:w-10">
      <X className="h-4 w-4" />
    </button>
  );

  if (selected.kind === "person") {
    const m = selected.member;
    const focus = focusOf(m.position);
    const theirs = agents.filter((a) => a.owner?.memberId === m.id && !a.sandbox);
    return (
      <DetailFrame inSheet={inSheet} close={close} head={<DetailHead tile={<span className="grid h-10 w-10 place-items-center rounded-full bg-[var(--tethr-select)] text-[13px] font-medium text-[var(--tethr-select-fg)]">{initials(m.name)}</span>} name={m.name} sub={`Level 1 · ${m.title}${m.role === "admin" ? " · admin" : ""}`} />}>
        <p>
          {m.role === "admin"
            ? "tethr answers to them. It brings them what needs a decision (approvals, questions, reports) and works toward the goals they set."
            : "On the leadership tethr answers to. tethr knows what this role looks after and plans with it in mind."}
        </p>
        {focus ? <Fact label="Looks after">{focus.charAt(0).toUpperCase() + focus.slice(1)}</Fact> : null}
        <Fact label="Agents">
          {theirs.length ? theirs.map((a) => a.name).join(", ") : "None answer to them yet"}
        </Fact>
        <Fact label="On Slack">{m.slackUserId ? <span className="font-mono text-[12.5px]">{m.slackUserId}</span> : m.slackLinked ? "Linked" : m.role === "admin" ? "Not linked yet" : "Not linked: their agents' Slack notes go to the admin instead"}</Fact>
        <IfRight right="people">
        <Actions>
          <button type="button" onClick={() => onEditPerson(m)} className="tethr-btn tethr-btn-glass h-9 px-4 text-[13px]">
            <Pencil className="h-3.5 w-3.5" />
            Edit
          </button>
        </Actions>
        </IfRight>
      </DetailFrame>
    );
  }

  if (selected.kind === "tethr") {
    const working = agents.filter((a) => !a.sandbox).length;
    return (
      <DetailFrame inSheet={inSheet} close={close} head={<DetailHead tile={<span className={cn(TILE, "h-10 w-10")}><Nebula still className="text-[24px] text-foreground" /></span>} name="tethr" sub="Level 2 · runs the team" />}>
        <p>
          You talk to tethr. It answers to the leadership, hands work to {working === 1 ? "its agent" : `its ${working} agents`} (and proposes new ones when ongoing work needs an owner), and
          brings back what they found and what needs a decision.
        </p>
        <Actions>
          <Link to="/chat" className="tethr-btn tethr-btn-glass h-9 px-4 text-[13px]">
            Open chat
          </Link>
          <Link to="/tethr-settings" className="tethr-btn tethr-btn-ghost h-9 px-4 text-[13px]">
            Integrations
          </Link>
        </Actions>
      </DetailFrame>
    );
  }

  const a = selected.agent;
  const status = orgStatus(a);
  const lead = reportLead(a.lastReport?.body);
  const subs = agents.filter((s) => s.leadTag === a.tag).length;
  const learned = a.sandbox && lastLearned ? `${skillTitle(lastLearned.name)}${lastLearned.forAgent ? ` for ${lastLearned.forAgent}` : ""}, ${formatRelative(lastLearned.at)}` : null;
  return (
    <DetailFrame
      inSheet={inSheet}
      close={close}
      head={
        <DetailHead
          tile={
            <span className={cn(TILE, "h-10 w-10")}>
              <AgentGlyph icon={a.icon} className="h-[18px] w-[18px]" />
            </span>
          }
          name={a.name}
          sub={`Level ${selected.level} · ${a.sandbox ? "learns skills for the team" : a.title}`}
          status={status}
        />
      }
    >
      {a.mission ? <p>{a.mission}</p> : null}
      <Fact label="Reports to">
        {a.leadTag && selected.level === 4 ? a.leadTag : "tethr"}
        {subs ? ` · leads ${subs === 1 ? "1 sub-agent" : `${subs} sub-agents`}` : ""}
      </Fact>
      <Fact label="Answers to">
        {a.owner ? `${a.owner.name}${a.owner.title ? `, ${a.owner.title}` : ""}` : ownerWords(a)}
        <span className="tethr-text-3">
          {selected.level === 4 && a.leadTag ? ` (through ${a.leadTag})` : a.owner && !a.owner.chosen ? " (fits its job; pick someone in Settings)" : ""}
        </span>
      </Fact>
      <Fact label="Works">{cadenceWords(a, { next: true })}</Fact>
      {learned ? <Fact label="Last learned">{learned}</Fact> : null}
      {lead ? (
        <Fact label="Last report">
          {lead} <span className="tethr-text-3">{a.lastReport ? formatRelative(a.lastReport.at) : ""}</span>
        </Fact>
      ) : a.sandbox ? null : (
        <Fact label="Last report">None yet</Fact>
      )}
      {a.budgetMonthlyCents ? (
        <Fact label="This month">
          <span className="tabular-nums">
            {dollars(a.spentMonthlyCents)} of {dollars(a.budgetMonthlyCents)}
          </span>
        </Fact>
      ) : null}
      <Actions>
        <Link to={chatOf(a)} className="tethr-btn tethr-btn-glass h-9 px-4 text-[13px]">
          Open chat
        </Link>
        <button type="button" onClick={() => onSettings(a.tag)} className="tethr-btn tethr-btn-ghost h-9 px-4 text-[13px]">
          <Settings2 className="h-3.5 w-3.5" />
          Settings
        </button>
      </Actions>
    </DetailFrame>
  );
}

function DetailFrame({ head, close, children, inSheet }: { head: ReactNode; close: ReactNode; children: ReactNode; inSheet: boolean }) {
  return (
    <section aria-label="Details" className={cn("space-y-3 p-5 text-[13.5px] leading-relaxed", !inSheet && "tethr-panel mx-auto max-w-2xl")}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">{head}</div>
        {close}
      </div>
      {children}
    </section>
  );
}

function DetailHead({ tile, name, sub, status }: { tile: ReactNode; name: string; sub: string; status?: ReturnType<typeof orgStatus> }) {
  return (
    <div className="flex items-center gap-3">
      {tile}
      <div className="min-w-0">
        <h2 className="truncate text-[16px] font-medium leading-tight tracking-[-0.01em]">{name}</h2>
        <p className="mt-0.5 truncate text-[12.5px] text-muted-foreground">{sub}</p>
        {status ? (
          <p className="mt-1 flex items-center gap-1.5 text-[12.5px]">
            <StatusDot tone={status.tone} /> {status.words}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <p className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
      <span className="shrink-0 text-[12.5px] tethr-text-3 sm:w-32 sm:pt-px">{label}</span>
      <span className="min-w-0">{children}</span>
    </p>
  );
}

function Actions({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap gap-2 pt-1">{children}</div>;
}

// ---- around the chart -----------------------------------------------------------------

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
