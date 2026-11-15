import { useState } from "react";
import { TETHR_JOB_LABELS, TETHR_MODEL_JOBS, type TethrModelJob } from "@paperclipai/shared";
import type { TethrBrain, TethrCompanyJob, TethrIntegrations, TethrIntegrationsPatch, TethrRunsOnRow } from "@/api/tethr";
import { ChoiceChip } from "@/components/tethr/Chip";
import { ModelEffortFields } from "@/components/tethr/ModelEffort";
import { MonoTag } from "@/components/tethr/primitives";
import { brainId, KEY_ROW_NOTE } from "@/lib/tethr-limits";
import { jobRowSummary, nextJobRow } from "@/lib/tethr-model-choice";

// Integrations → what tethr thinks on (phase 29.1): the chats' default model
// and effort, then "Where tethr thinks": one row per kind of work, the same as
// the chat or its own. Each chat and each agent can still have its own.
// Phase 32: each row also says which brain that kind of work runs on (a Claude
// login or the company key), and an admin can move it.

type Assistant = TethrIntegrations["assistant"];
type AssistantPatch = NonNullable<TethrIntegrationsPatch["assistant"]>;

/** Kinds of work with a row of their own (the chat's is the default above). */
const ROW_JOBS = TETHR_MODEL_JOBS.filter((job) => job !== "chat");

/** What a person should know before giving a kind of work another model. */
const ROW_NOTES: Partial<Record<TethrModelJob, string>> = {
  scheduled: "This model is for the Monday plan, the Friday scorecard and the daily brief. Check-ins and the daily review run in the main chat and use that chat's model.",
  agents: "An agent with its own setting keeps it. Change one agent in its settings (tap its avatar in its chat).",
};

/** Where each kind of work runs, and the brains it can be moved to (admins only; absent while it loads). */
export interface RunsOn {
  rows: TethrRunsOnRow[];
  brains: Array<{ brain: TethrBrain; label: string }>;
  /** null puts the kind of work back on this computer's login. */
  onChange: (job: TethrCompanyJob, brain: TethrBrain | null) => void;
}

export function ThinkingCard({ assistant, onChange, runsOn }: { assistant: Assistant; onChange: (patch: AssistantPatch) => void; runsOn?: RunsOn | null }) {
  return (
    <section className="space-y-2">
      <div className="px-1">
        <MonoTag>model and effort</MonoTag>
      </div>
      <p className="px-1 text-[12px] leading-snug tethr-text-3">
        What tethr thinks on. A lighter model and lower effort answer sooner and make your limit last longer. Each chat can have its own (the chip under the message box), and so can each agent.
      </p>
      <div className="tethr-panel divide-y divide-[var(--tethr-rim)] overflow-hidden">
        <div className="space-y-3 px-4 py-3.5">
          <div>
            <p className="text-[14px] font-medium">Chats</p>
            <p className="mt-0.5 text-[12px] text-muted-foreground">The default for the main chat and side chats, and for everything below that follows the chat.</p>
          </div>
          <ModelEffortFields model={assistant.model} effort={assistant.effort} onChange={(change) => onChange({ ...(change.model ? { model: change.model } : {}), ...(change.effort ? { effort: change.effort } : {}) })} />
        </div>
        <div className="px-4 py-3">
          <p className="text-[14px] font-medium">Where tethr thinks</p>
          <p className="mt-0.5 text-[12px] text-muted-foreground">Each kind of work runs on the chat's setting unless it has its own.</p>
        </div>
        {ROW_JOBS.map((job) => (
          <JobRow key={job} job={job} assistant={assistant} onChange={(row) => onChange({ jobs: { [job]: row } })} runsOn={runsOn ?? null} />
        ))}
      </div>
    </section>
  );
}

function JobRow({
  job,
  assistant,
  onChange,
  runsOn,
}: {
  job: TethrModelJob;
  assistant: Assistant;
  onChange: (row: Assistant["jobs"][TethrModelJob] | null) => void;
  runsOn: RunsOn | null;
}) {
  const [open, setOpen] = useState(false);
  const row = assistant.jobs[job];
  const { label, hint } = TETHR_JOB_LABELS[job];
  const where = runsOn?.rows.find((r) => r.job === job) ?? null;
  return (
    <div className="space-y-3 px-4 py-3">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-[13.5px]">{label}</p>
          <p className="mt-0.5 text-[12px] leading-snug text-muted-foreground">{hint}</p>
        </div>
        <span className="shrink-0 text-right text-[12.5px] tethr-text-3">
          {jobRowSummary(row, assistant)}
          {where ? <span className="block text-[11.5px]">on {where.brainLabel}</span> : null}
        </span>
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-label={`${open ? "Close" : "Change"} ${label}`} className="tethr-btn tethr-btn-ghost h-8 shrink-0 px-3 text-[12.5px]">
          {open ? "Done" : "Change"}
        </button>
      </div>
      {open ? (
        <div className="tethr-inset space-y-2.5 px-3 py-3">
          <ModelEffortFields model={row?.model ?? null} effort={row?.effort ?? null} follow="Same as chat" onChange={(change) => onChange(nextJobRow(row, change))} />
          {ROW_NOTES[job] ? <p className="text-[11.5px] leading-snug tethr-text-3">{ROW_NOTES[job]}</p> : null}
          {where && runsOn ? <RunsOnPicker where={where} brains={runsOn.brains} onPick={(brain) => runsOn.onChange(where.job, brain)} /> : null}
        </div>
      ) : null}
    </div>
  );
}

/** What a kind of work runs on: this computer's login, an added login, or the company key. */
function RunsOnPicker({ where, brains, onPick }: { where: TethrRunsOnRow; brains: RunsOn["brains"]; onPick: (brain: TethrBrain | null) => void }) {
  const onKey = where.brain.kind === "company_key";
  return (
    <div className="space-y-2 border-t border-[var(--tethr-rim)] pt-2.5">
      <p className="text-[12.5px]">Runs on</p>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={`Where ${where.label} runs`}>
        {brains.map(({ brain, label }) => (
          <ChoiceChip key={brainId(brain)} selected={brainId(brain) === brainId(where.brain)} onClick={() => onPick(brain.kind === "login" && brain.loginId === "mac" ? null : brain)}>
            {label}
          </ChoiceChip>
        ))}
      </div>
      {onKey ? <p className="text-[11.5px] leading-snug tethr-text-3">{KEY_ROW_NOTE}</p> : null}
      {where.staying.map((agent) => (
        <p key={agent.tag} className="text-[11.5px] leading-snug tethr-text-3">
          {agent.tag} {agent.why}.
        </p>
      ))}
      {where.job === "scheduled" ? (
        <p className="text-[11.5px] leading-snug tethr-text-3">Check-ins and the daily review run in the main chat. When they run on another login or key than that chat, each one starts its conversation fresh, with a recap.</p>
      ) : null}
    </div>
  );
}
