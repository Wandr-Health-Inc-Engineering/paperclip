import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, ChevronDown, Eye, EyeOff, FileText, X } from "lucide-react";
import { MarkdownBody } from "@/components/MarkdownBody";
import { PageSkeleton } from "@/components/PageSkeleton";
import { OutputPanel } from "@/components/tethr/OutputPanel";
import { StatusDot } from "@/components/tethr/primitives";
import { useLevelUpsSeen } from "@/components/tethr/SkillsNavItem";
import { cn } from "@/lib/utils";
import { tethrApi, tethrKeys, type TethrAreaId, type TethrGrowthArea, type TethrGrowthMap, type TethrSkillUse } from "@/api/tethr";
import {
  AREA_GROUPS,
  MAX_LEVEL,
  areaFacts,
  areasOf,
  earnedUnlocks,
  newUnlocks,
  nextStepText,
  readSeenUnlocks,
  readableSkillBody,
  sageLine,
  skillCount,
  skillCountWords,
  skillTitle,
  skillUseWords,
  skillsSummary,
  writeSeenUnlocks,
  type EarnedUnlocks,
} from "@/lib/tethr-skills";
import { useBreadcrumbs } from "../../context/BreadcrumbContext";
import { useCompany } from "../../context/CompanyContext";
import { Link, useNavigate, useSearchParams } from "../../lib/router";

// Skills (2026-11-11): the growth map as a short list, nested with the skills
// tethr has. Mark: the galaxy was "an overwhelming bunch of dots and content
// which is useless", and skills shown as plain names weren't helpful. Twelve
// rows in two halves, each with its level (six steps) and how many skills tethr
// has there; one tap opens an area: its skills (each opens to read), the one
// next step with Explore, and a line of facts. Nothing runs from here except an
// audit a person starts with Explore.

type Reading = { kind: "learned" | "playbook"; name: string };
/** Who works with each skill, keyed `learned:<name>` / `playbook:<name>` (phase 28). */
type SkillUseMap = Record<string, TethrSkillUse>;

/** One page per company: switching company starts fresh (what's new, the open area). */
export function TethrSkills() {
  const { selectedCompanyId } = useCompany();
  return <SkillsPage key={selectedCompanyId ?? "none"} companyId={selectedCompanyId ?? null} />;
}

/** Unlocks earned since this person last opened the page. */
function useFreshUnlocks(companyId: string | null, map: TethrGrowthMap | undefined): EarnedUnlocks {
  const [fresh, setFresh] = useState<EarnedUnlocks>({});
  const seen = useRef<EarnedUnlocks | null | undefined>(undefined);
  useEffect(() => {
    if (!companyId || !map) return;
    if (seen.current === undefined) seen.current = readSeenUnlocks(companyId);
    const now = earnedUnlocks(map.areas);
    const added = newUnlocks(seen.current, now);
    if (Object.keys(added).length) {
      setFresh((prev) => {
        const next = { ...prev };
        for (const [area, keys] of Object.entries(added)) next[area] = [...new Set([...(next[area] ?? []), ...keys])];
        return next;
      });
    }
    seen.current = now;
    writeSeenUnlocks(companyId, now);
  }, [companyId, map]);
  return fresh;
}

function SkillsPage({ companyId }: { companyId: string | null }) {
  const { setBreadcrumbs } = useBreadcrumbs();
  const [searchParams, setSearchParams] = useSearchParams();
  const [reading, setReading] = useState<Reading | null>(null);
  const [file, setFile] = useState<string | null>(null);

  useEffect(() => {
    setBreadcrumbs([{ label: "Skills" }]);
  }, [setBreadcrumbs]);

  const { data, isLoading, isError } = useQuery({
    queryKey: tethrKeys.growthMap(companyId!),
    queryFn: () => tethrApi.growthMap(companyId!),
    enabled: !!companyId,
    refetchInterval: 30_000,
  });
  const fresh = useFreshUnlocks(companyId, data);
  // The sidebar's "level up" clears once you've looked.
  useLevelUpsSeen(companyId ?? "");

  const openId = (searchParams.get("area") as TethrAreaId | null) ?? null;
  const toggle = useCallback(
    (id: TethrAreaId) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (prev.get("area") === id) next.delete("area");
          else next.set("area", id);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  // A link to one area (a level-up notification) opens it in view.
  const scrolled = useRef(false);
  useEffect(() => {
    if (!data || !openId || scrolled.current) return;
    scrolled.current = true;
    document.getElementById(`skills-area-${openId}`)?.scrollIntoView({ block: "nearest" });
  }, [data, openId]);

  if (isLoading) return <PageSkeleton />;
  if (isError || !data || !companyId) {
    return <div className="tethr-empty px-6 py-10 text-center text-[13px]">Skills didn't load. It retries on its own.</div>;
  }
  const hidden = data.areas.filter((a) => a.hidden);
  const skillUse: SkillUseMap = data.skillUse ?? {};
  const sage = sageLine(data.sage);

  return (
    <div className="mx-auto max-w-3xl space-y-6 pb-8">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 max-w-[60ch] space-y-1">
          <p className="text-[13.5px] leading-relaxed">What tethr knows how to do, by area.</p>
          <p className="text-[13px] leading-relaxed text-muted-foreground">{skillsSummary(data)}</p>
          {sage ? (
            <p className="flex items-start gap-2 pt-1 text-[12.5px] leading-relaxed text-muted-foreground">
              <StatusDot tone={sage.tone} className="mt-[0.5em]" />
              <span className="min-w-0">
                {sage.text}{" "}
                <Link to="/learning" className="whitespace-nowrap text-foreground underline-offset-2 hover:underline">
                  Learning
                </Link>
              </span>
            </p>
          ) : null}
        </div>
        <p className="flex shrink-0 items-baseline gap-1.5" aria-label={`Level ${data.company.level} of ${data.company.max}`}>
          <span className="tethr-eyebrow">level</span>
          <span className="tethr-figure text-[26px] leading-none">{data.company.level}</span>
          <span className="text-[12px] text-muted-foreground">of {data.company.max}</span>
        </p>
      </header>

      {data.focus ? (
        <p className="flex items-start gap-2 text-[13px]">
          <StatusDot tone="live" className="mt-[0.45em]" />
          <span>
            Focus this week: <span className="font-medium">{data.focus.name}</span>
            {data.focus.why ? <span className="text-muted-foreground"> · {data.focus.why}</span> : null}
          </span>
        </p>
      ) : null}

      {AREA_GROUPS.map((group) => {
        const areas = areasOf(data, group.arm);
        if (!areas.length) return null;
        return (
          <section key={group.arm} className="space-y-2" aria-label={group.title}>
            <h2 className="tethr-eyebrow px-1">{group.title}</h2>
            <div className="tethr-panel overflow-hidden">
              {areas.map((area) => (
                <AreaRow
                  key={area.id}
                  area={area}
                  companyId={companyId}
                  open={openId === area.id}
                  isNew={(fresh[area.id] ?? []).length > 0}
                  skillUse={skillUse}
                  onToggle={() => toggle(area.id)}
                  onRead={setReading}
                  onOpenFile={setFile}
                />
              ))}
            </div>
          </section>
        );
      })}

      {hidden.length ? <HiddenAreas areas={hidden} companyId={companyId} /> : null}

      <footer className="border-t tethr-rule pt-4">
        <Link to="/skills" className="inline-flex items-center gap-1.5 text-[12.5px] text-muted-foreground transition-colors hover:text-foreground">
          Paperclip's built-in agent skills
          <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </footer>

      {reading ? <SkillReader companyId={companyId} reading={reading} use={skillUse[`${reading.kind}:${reading.name}`]} onClose={() => setReading(null)} /> : null}
      {file ? (
        <div className="pointer-events-none fixed inset-0 z-50 [&>aside]:pointer-events-auto">
          <OutputPanel
            companyId={companyId}
            files={[{ path: file, version: file }]}
            current={{ path: file, version: file }}
            onSelect={setFile}
            onClose={() => setFile(null)}
          />
        </div>
      ) : null}
    </div>
  );
}

/** Six steps, one per unlock, filled up to the level. */
export function LevelBar({ level, className }: { level: number; className?: string }) {
  return (
    <span className={cn("flex shrink-0 gap-[3px]", className)} role="img" aria-label={`Level ${level} of ${MAX_LEVEL}`}>
      {Array.from({ length: MAX_LEVEL }, (_, i) => (
        <span key={i} className={cn("h-1.5 flex-1 rounded-full", i < level ? "bg-foreground" : "bg-[var(--tethr-rim-strong)]")} />
      ))}
    </span>
  );
}

function AreaRow({
  area,
  companyId,
  open,
  isNew,
  skillUse,
  onToggle,
  onRead,
  onOpenFile,
}: {
  area: TethrGrowthArea;
  companyId: string;
  open: boolean;
  isNew: boolean;
  skillUse: SkillUseMap;
  onToggle: () => void;
  onRead: (reading: Reading) => void;
  onOpenFile: (panelPath: string) => void;
}) {
  const detailId = `skills-area-${area.id}-detail`;
  return (
    <div id={`skills-area-${area.id}`} className={cn("scroll-mt-24 border-b tethr-rule last:border-b-0", open && "bg-[var(--tethr-frost)]")}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={detailId}
        className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-[var(--tethr-frost)] sm:gap-4"
      >
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <span className="truncate text-[14px] font-medium">{area.name}</span>
          {area.active ? <StatusDot tone="live" title="An agent is working here now" /> : null}
          {area.focus ? <span className="tethr-eyebrow shrink-0">focus</span> : null}
          {isNew ? (
            <span className="shrink-0 rounded-full bg-foreground px-1.5 py-px font-mono text-[10px] leading-[1.4] text-background">level up</span>
          ) : null}
        </span>
        <LevelBar level={area.level} className="w-[66px] sm:w-[96px]" />
        <span className="hidden w-[92px] shrink-0 text-[12.5px] text-muted-foreground sm:block">{area.levelName}</span>
        <span className="w-[50px] shrink-0 text-right text-[12.5px] tabular-nums text-muted-foreground">{skillCountWords(skillCount(area))}</span>
        <ChevronDown className={cn("h-4 w-4 shrink-0 tethr-text-3 transition-transform", open && "rotate-180")} aria-hidden="true" />
      </button>
      {open ? <AreaDetail id={detailId} area={area} companyId={companyId} skillUse={skillUse} onRead={onRead} onOpenFile={onOpenFile} /> : null}
    </div>
  );
}

const shortDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

function AreaDetail({
  id,
  area,
  companyId,
  skillUse,
  onRead,
  onOpenFile,
}: {
  id: string;
  area: TethrGrowthArea;
  companyId: string;
  skillUse: SkillUseMap;
  onRead: (reading: Reading) => void;
  onOpenFile: (panelPath: string) => void;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const explore = useMutation({
    mutationFn: () => tethrApi.exploreArea(companyId, area.id),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: tethrKeys.chatRuns(companyId, res.threadId) });
      navigate("/chat");
    },
  });
  const hide = useMutation({
    mutationFn: () => tethrApi.setAreaHidden(companyId, area.id, true),
    onSuccess: (map) => queryClient.setQueryData(tethrKeys.growthMap(companyId), map),
  });
  const learned = area.knowledge.skills;
  const facts = areaFacts(area).join(" · ");
  const audit = area.lastAudit;
  // Explore (an audit) sits beside the next step only when an audit is that step; otherwise the
  // step is something else (a setting, a goal number) and Explore waits in the bottom row.
  const exploreIsNext = !area.next || area.next.key === "mapped";
  const exploreButton = (
    <button
      type="button"
      className={cn("tethr-btn h-8 shrink-0 px-3.5 text-[12.5px]", exploreIsNext ? "tethr-btn-primary" : "tethr-btn-glass")}
      disabled={explore.isPending}
      onClick={() => explore.mutate()}
    >
      {explore.isPending ? "Starting…" : audit ? "Explore again" : "Explore with tethr"}
      <ArrowRight className="h-3.5 w-3.5" />
    </button>
  );

  return (
    <div id={id} className="space-y-4 px-4 pb-4 pt-0.5">
      <p className="text-[13px] leading-relaxed text-muted-foreground">
        <span className="sm:hidden">
          Level {area.level}, {area.levelName.toLowerCase()}.{" "}
        </span>
        {area.blurb}
      </p>

      {learned.length || area.playbooks.length ? (
        <div className="space-y-3">
          {learned.length ? (
            <SkillChips title="Learned" kind="learned" items={learned.map((s) => ({ name: s.name, hint: s.description, use: skillUse[`learned:${s.name}`] }))} onRead={onRead} />
          ) : null}
          {area.playbooks.length ? (
            <SkillChips title="Playbooks" kind="playbook" items={area.playbooks.map((p) => ({ name: p, use: skillUse[`playbook:${p}`] }))} onRead={onRead} />
          ) : null}
        </div>
      ) : (
        <p className="text-[12.5px] text-muted-foreground">No skills here yet. Sage learns them as it studies, and Explore puts tethr to work on it.</p>
      )}

      <div className="tethr-inset flex flex-wrap items-center gap-x-3 gap-y-2.5 rounded-[12px] px-3.5 py-3">
        <p className="min-w-0 flex-1 basis-56 text-[13px] leading-snug">
          {area.next ? (
            <>
              <span className="font-medium">Next: {area.next.label}.</span> <span className="text-muted-foreground">{nextStepText(area.next.detail)}</span>
            </>
          ) : (
            <span className="font-medium">All six steps are done here.</span>
          )}
        </p>
        {exploreIsNext ? exploreButton : null}
      </div>

      {audit ? (
        <div className="space-y-1">
          <p className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
            <span className="font-medium">Last audit {audit.score}/100</span>
            <span className="font-mono text-[11px] tethr-text-3">
              {shortDate(audit.at)}
              {area.scoreChange ? ` · ${area.scoreChange > 0 ? "+" : ""}${area.scoreChange} since the first` : ""}
            </span>
            {audit.panelPath ? (
              <button type="button" onClick={() => onOpenFile(audit.panelPath!)} className="inline-flex items-center gap-1 text-[12.5px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
                <FileText className="h-3.5 w-3.5" />
                Read it
              </button>
            ) : null}
          </p>
          <p className="line-clamp-2 text-[12.5px] leading-relaxed text-muted-foreground">{audit.summary}</p>
        </div>
      ) : null}

      {facts ? <p className="text-[12px] leading-relaxed tethr-text-3">{facts.charAt(0).toUpperCase() + facts.slice(1)}</p> : null}

      <div className="flex flex-wrap items-center gap-2">
        {exploreIsNext ? null : exploreButton}
        <button type="button" className="tethr-btn tethr-btn-ghost ml-auto h-8 px-2.5 text-[12px]" disabled={hide.isPending} onClick={() => hide.mutate()}>
          <EyeOff className="h-3.5 w-3.5" />
          Doesn't apply to us
        </button>
      </div>
      {explore.isError ? <p className="text-[12px] text-[var(--tethr-bad)]">Couldn't start it: {(explore.error as Error).message}</p> : null}
    </div>
  );
}

function SkillChips({
  title,
  kind,
  items,
  onRead,
}: {
  title: string;
  kind: Reading["kind"];
  items: Array<{ name: string; hint?: string; use?: TethrSkillUse }>;
  onRead: (reading: Reading) => void;
}) {
  return (
    <div className="space-y-1.5">
      <p className="tethr-eyebrow">{title}</p>
      <div className="flex flex-wrap gap-1.5">
        {items.map((item) => (
          <button
            key={item.name}
            type="button"
            title={[item.hint, skillUseWords(item.use)].filter(Boolean).join("\n")}
            onClick={() => onRead({ kind, name: item.name })}
            className="tethr-touch-sized inline-flex max-w-full items-center gap-1.5 rounded-full bg-[var(--tethr-frost)] px-3 py-1 text-left text-[12.5px] shadow-[inset_0_0_0_1px_var(--tethr-rim)] transition-colors hover:bg-[var(--tethr-frost-strong)] pointer-coarse:py-1.5"
          >
            <span className="truncate">{skillTitle(item.name)}</span>
            {item.use?.uses ? (
              <span className="shrink-0 font-mono text-[10.5px] tabular-nums tethr-text-3" aria-label={`loaded ${item.use.uses} times this week`}>
                {item.use.uses}×
              </span>
            ) : null}
          </button>
        ))}
      </div>
    </div>
  );
}

function HiddenAreas({ areas, companyId }: { areas: TethrGrowthArea[]; companyId: string }) {
  const queryClient = useQueryClient();
  const show = useMutation({
    mutationFn: (area: TethrAreaId) => tethrApi.setAreaHidden(companyId, area, false),
    onSuccess: (map) => queryClient.setQueryData(tethrKeys.growthMap(companyId), map),
  });
  return (
    <section className="space-y-2" aria-label="Hidden areas">
      <h2 className="tethr-eyebrow px-1">Hidden · they don't apply</h2>
      <div className="flex flex-wrap gap-1.5">
        {areas.map((a) => (
          <button
            key={a.id}
            type="button"
            disabled={show.isPending}
            onClick={() => show.mutate(a.id)}
            className="tethr-btn tethr-btn-ghost h-8 px-3 text-[12.5px]"
            title={`Show ${a.name} again`}
          >
            <Eye className="h-3.5 w-3.5" />
            {a.name}
          </button>
        ))}
      </div>
    </section>
  );
}

/** A skill's text, to read: a learned skill or an installed playbook. */
function SkillReader({ companyId, reading, use, onClose }: { companyId: string; reading: Reading; use?: TethrSkillUse; onClose: () => void }) {
  const { data, isLoading, isError } = useQuery({
    queryKey: reading.kind === "learned" ? tethrKeys.memorySkill(companyId, reading.name) : tethrKeys.playbook(companyId, reading.name),
    queryFn: () => (reading.kind === "learned" ? tethrApi.memorySkill(companyId, reading.name) : tethrApi.playbook(companyId, reading.name)),
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const body = data ? readableSkillBody(data.content) : "";
  return createPortal(
    <div className="tethr-scrim fixed inset-0 z-[70] flex justify-end" onClick={onClose}>
      <aside
        role="dialog"
        aria-label={skillTitle(reading.name)}
        className="tethr-window flex h-full w-full max-w-[40rem] flex-col rounded-none sm:rounded-l-[18px]"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-start gap-3 border-b border-[var(--tethr-rim)] px-5 py-4">
          <div className="min-w-0 flex-1">
            <p className="tethr-eyebrow">{reading.kind === "learned" ? "learned skill" : "playbook"}</p>
            <h2 className="mt-1 text-[17px] font-medium leading-snug tracking-[-0.01em]">{skillTitle(reading.name)}</h2>
            {/* A playbook's description is written for Claude (when to load it) and runs long: two lines. */}
            {data?.description ? (
              <p className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-muted-foreground" title={data.description}>
                {data.description}
              </p>
            ) : null}
            <p className="mt-1.5 font-mono text-[11px] tethr-text-3">{skillUseWords(use)}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="tethr-btn tethr-btn-ghost tethr-touch-sized h-8 w-8 shrink-0">
            <X className="h-4 w-4" />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))]">
          {isLoading ? <p className="text-[12.5px] tethr-text-3">Loading…</p> : null}
          {isError ? <p className="text-[13px] text-[var(--tethr-bad)]">This skill didn't open.</p> : null}
          {body ? <MarkdownBody className="tethr-doc-md">{body}</MarkdownBody> : null}
        </div>
      </aside>
    </div>,
    document.body,
  );
}
