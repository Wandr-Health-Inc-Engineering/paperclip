import { useEffect, useState, type ReactNode } from "react";
import { ArrowRight, ChevronDown, Clock, Users } from "lucide-react";
import { TethrMarkdown } from "@/components/tethr/TethrMarkdown";
import { AgentGlyph, formatRelative, StatusDot } from "@/components/tethr/primitives";
import type { TethrChatRun, TethrTeamAgent } from "@/api/tethr";
import { cadenceWords, reportHasMore, reportLead, waitingCount } from "@/lib/tethr-cards";
import { cn } from "@/lib/utils";
import { UrgencyRow } from "./cards";
import { CardShell } from "./card-shell";
import { ApprovalCard, QuestionCard } from "./decision-cards";
import { ChecklistCard } from "./checklist-card";
import { FileChips } from "./file-chip";

// What tethr's agents report, the way an assistant would bring it to you (Mark,
// 2026-11-10: "if my assistant brought me all this I'd say this isn't helpful").
// Each report is its headline and one line; what needs you sits right under it;
// the full report and its files open on tap. Reports that land one after
// another come as one "updates from your team" card.

interface ReportProps {
  companyId: string;
  agentFor: (run: TethrChatRun) => TethrTeamAgent | undefined;
  onOpenFile: (path: string) => void;
  onOpenChat: (threadId: string) => void;
  /** The card a notification opened the chat on: it opens in full. */
  focusId?: string | null;
}

/** "@writer finished WD-8: Drafts" under the writer's own name reads "Finished WD-8: Drafts". */
export function withoutTag(headline: string, tag: string | undefined): string {
  if (!tag || !headline.startsWith(`${tag} `)) return headline;
  const rest = headline.slice(tag.length + 1);
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

const filesOf = (run: TethrChatRun) => [...new Set(run.hops.filter((h) => h.layer === "tool" && h.file && h.status === "ok").map((h) => h.file as string))];

/** One report: who, the headline, its first line, what needs you; the rest on tap. */
function ReportItem({
  run,
  companyId,
  agent,
  onOpenFile,
  onOpenChat,
  focusId,
  showHeader = true,
}: Omit<ReportProps, "agentFor"> & { run: TethrChatRun; agent?: TethrTeamAgent; showHeader?: boolean }) {
  const [open, setOpen] = useState(false);
  const focused = focusId === run.id;
  useEffect(() => {
    if (focused) setOpen(true);
  }, [focused]);
  const files = filesOf(run);
  const lead = reportLead(run.resultText);
  const more = reportHasMore(run.resultText) || files.length > 0;
  const needs = run.needsYou;
  return (
    <div className="space-y-2" data-run-id={run.id}>
      {showHeader ? <ReportHeader run={run} agent={agent} /> : null}
      <p className="text-[14px] font-medium leading-snug [overflow-wrap:anywhere]">{withoutTag(run.requestText, agent?.tag)}</p>
      {lead && !open ? <p className="line-clamp-2 text-[13px] leading-relaxed text-muted-foreground">{lead}</p> : null}
      {open ? (
        <div className="space-y-2.5">
          {run.resultText ? <TethrMarkdown linkIssueReferences={false} className="tethr-chat-md">{run.resultText}</TethrMarkdown> : null}
          <FileChips files={files} onOpen={onOpenFile} />
          {run.urgency ? <UrgencyRow run={run} companyId={companyId} /> : null}
        </div>
      ) : null}
      {needs ? (
        <div className="space-y-2.5 pt-1">
          {needs.questions.map((q) => (
            <QuestionCard key={q.id} question={q} companyId={companyId} />
          ))}
          {needs.approvals.map((o) => (
            <ApprovalCard key={o.id} output={o} companyId={companyId} threadId={typeof o.meta?.threadId === "string" ? o.meta.threadId : ""} />
          ))}
          {(needs.checklists ?? []).map((l) => (
            <ChecklistCard key={l.id} checklist={l} companyId={companyId} />
          ))}
        </div>
      ) : null}
      {more || agent ? (
        <div className="-ml-2 flex flex-wrap items-center gap-x-1 gap-y-1.5">
          {more ? (
            <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="tethr-btn tethr-btn-ghost h-8 px-2.5 text-[12.5px]">
              {open ? "Show less" : files.length ? `Read the report · ${files.length} ${files.length === 1 ? "file" : "files"}` : "Read the report"}
              <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", open && "rotate-180")} />
            </button>
          ) : null}
          {agent ? (
            <button type="button" onClick={() => onOpenChat(agent.threadId)} title={`Open ${agent.tag}'s chat`} className="tethr-btn tethr-btn-ghost h-8 px-2.5 text-[12.5px]">
              Open chat
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Who reported, how often it runs, and when: the top row of a report. */
function ReportHeader({ run, agent }: { run: TethrChatRun; agent?: TethrTeamAgent }) {
  const cadence = agent ? cadenceWords(agent) : null;
  return (
    <div className="flex min-w-0 items-center gap-2 text-[11.5px] tethr-text-3">
      {agent ? <AgentGlyph icon={agent.icon} className="h-3.5 w-3.5 shrink-0" /> : <Users className="h-3.5 w-3.5 shrink-0" />}
      <span className="min-w-0 truncate">{agent?.name ?? "An agent"}</span>
      {cadence ? <span className="hidden shrink-0 sm:inline">· {cadence}</span> : null}
      <span className="ml-auto shrink-0 font-mono text-[10.5px]">{formatRelative(run.createdAt)}</span>
    </div>
  );
}

/** One line for a folded card: what it is, and whether anything in it waits on you. */
function FoldedLine({ icon, text, waiting }: { icon: ReactNode; text: string; waiting: number }) {
  return (
    <span className="flex min-w-0 items-center gap-2 text-[13px]">
      {icon}
      <span className="min-w-0 truncate">{text}</span>
      {waiting ? (
        <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 text-[11.5px] tethr-text-3">
          <StatusDot tone="warn" />
          {waiting} waiting on you
        </span>
      ) : null}
    </span>
  );
}

/** Reports that landed together: one card, newest last, each item calm until tapped. Folds and dismisses as one. */
export function TeamUpdates({ runs, ...props }: ReportProps & { runs: TethrChatRun[] }) {
  const waiting = runs.reduce((n, r) => n + waitingCount(r.needsYou), 0);
  if (runs.length === 1) {
    const run = runs[0]!;
    const agent = props.agentFor(run);
    const headline = withoutTag(run.requestText, agent?.tag);
    return (
      <CardShell
        companyId={props.companyId}
        runs={runs}
        label={`${agent?.name ?? "An agent"}: ${headline}`}
        header={<ReportHeader run={run} agent={agent} />}
        folded={
          <FoldedLine
            icon={agent ? <AgentGlyph icon={agent.icon} className="h-3.5 w-3.5 shrink-0 tethr-text-3" /> : <Users className="h-3.5 w-3.5 shrink-0 tethr-text-3" />}
            text={`${agent?.name ?? "An agent"} · ${headline}`}
            waiting={waiting}
          />
        }
      >
        <ReportItem run={run} agent={agent} companyId={props.companyId} onOpenFile={props.onOpenFile} onOpenChat={props.onOpenChat} focusId={props.focusId} showHeader={false} />
      </CardShell>
    );
  }
  const names = [...new Set(runs.map((r) => props.agentFor(r)?.name ?? "An agent"))];
  return (
    <CardShell
      companyId={props.companyId}
      runs={runs}
      label={`${runs.length} updates from your team`}
      header={<p className="tethr-eyebrow">updates from your team · {runs.length}</p>}
      folded={<FoldedLine icon={<Users className="h-3.5 w-3.5 shrink-0 tethr-text-3" />} text={`${runs.length} updates from ${names.join(", ")}`} waiting={waiting} />}
    >
      <div className="divide-y divide-[var(--tethr-rim)]">
        {runs.map((run) => (
          <div key={run.id} className="py-3 first:pt-1 last:pb-0.5">
            <ReportItem run={run} agent={props.agentFor(run)} companyId={props.companyId} onOpenFile={props.onOpenFile} onOpenChat={props.onOpenChat} focusId={props.focusId} />
          </div>
        ))}
      </div>
    </CardShell>
  );
}

export const AGENT_JOINED_SOURCE = "tethr-agent-joined";

/**
 * An agent joined the team (Mark: "I don't know if it's running daily, hourly or
 * what's happening"): when it runs and when next, what happens first and where
 * its reports land, at a glance; what it does and its limits on tap.
 */
export function JoinedCard({ run, agent, companyId, onOpenChat }: { run: TethrChatRun; agent?: TethrTeamAgent; companyId: string; onOpenChat: (threadId: string) => void }) {
  const [more, setMore] = useState(false);
  const [lead, ...rest] = (run.resultText ?? "").split(/\n\s*\n/);
  const name = agent?.name ?? run.requestText.split(" ")[0] ?? "An agent";
  const joined = run.requestText.replace(/^@\S+\s/, "");
  const cadence = agent ? cadenceWords(agent, { next: true }) : null;
  const icon = agent ? <AgentGlyph icon={agent.icon} className="h-3.5 w-3.5 text-foreground/80" /> : <Users className="h-3.5 w-3.5" />;
  return (
    <div data-run-id={run.id}>
      <CardShell
        companyId={companyId}
        runs={[run]}
        label={`${name} ${joined}`}
        header={
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[var(--tethr-frost-strong)] shadow-[inset_0_0_0_1px_var(--tethr-rim)]">{icon}</span>
            <span className="min-w-0">
              <span className="block truncate text-[14px] font-medium leading-snug">
                {name} {joined}
              </span>
              <span className="block font-mono text-[10.5px] tethr-text-3">{formatRelative(run.createdAt)}</span>
            </span>
          </div>
        }
        folded={<FoldedLine icon={<span className="grid h-5 w-5 shrink-0 place-items-center">{icon}</span>} text={`${name} ${joined}${cadence ? ` · ${cadence}` : ""}`} waiting={0} />}
      >
        <div className="space-y-2.5">
          {cadence ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--tethr-frost)] px-2.5 py-1 text-[12px] shadow-[inset_0_0_0_1px_var(--tethr-rim)]">
              <Clock className="h-3 w-3 tethr-text-3" />
              {cadence}
            </span>
          ) : null}
          {lead ? <p className="text-[13.5px] leading-relaxed">{lead}</p> : null}
          {more ? rest.map((p, i) => <p key={i} className="text-[13px] leading-relaxed text-muted-foreground">{p}</p>) : null}
          <div className="-ml-2 flex flex-wrap items-center gap-x-1 gap-y-1.5">
            {rest.length ? (
              <button type="button" onClick={() => setMore((v) => !v)} aria-expanded={more} className="tethr-btn tethr-btn-ghost h-8 px-2.5 text-[12.5px]">
                {more ? "Show less" : "What it does"}
                <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", more && "rotate-180")} />
              </button>
            ) : null}
            {agent ? (
              <button type="button" onClick={() => onOpenChat(agent.threadId)} title={`Open ${agent.tag}'s chat`} className="tethr-btn tethr-btn-ghost h-8 px-2.5 text-[12.5px]">
                Open chat
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>
        </div>
      </CardShell>
    </div>
  );
}
