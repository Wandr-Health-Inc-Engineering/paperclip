import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { TETHR_EFFORT_LABELS, TETHR_EFFORTS, type TethrEffort } from "@paperclipai/shared";
import { CHIP_HOVER, CHIP_SURFACE } from "@/components/tethr/Chip";
import { effortHint, modelIdProblem, modelOptions } from "@/lib/tethr-model-choice";
import { cn } from "@/lib/utils";

// The model and effort controls (phase 29.1), shared by the chat's chip, an
// agent's settings sheet and the rows on Integrations.

/** The "Same as …" option's value. */
const FOLLOW = "";

interface Option {
  value: string;
  label: string;
  title?: string;
}

/** A row of options where one is chosen. A radio group: Tab reaches the chosen one, the arrow keys move the choice. */
export function OptionRow({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: Option[];
  onChange: (value: string) => void;
}) {
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const chosen = options.findIndex((o) => o.value === value);
  const onKey = (e: KeyboardEvent, index: number) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (index + step + options.length) % options.length;
    buttons.current[next]?.focus();
    onChange(options[next]!.value);
  };
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1">
      {options.map((o, i) => {
        const selected = i === chosen;
        return (
          <button
            key={o.value}
            ref={(el) => {
              buttons.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected || (chosen < 0 && i === 0) ? 0 : -1}
            title={o.title}
            onClick={() => !selected && onChange(o.value)}
            onKeyDown={(e) => onKey(e, i)}
            className={cn(
              "tethr-touch-sized h-8 rounded-full px-3 text-[12.5px] transition-colors pointer-coarse:h-9",
              selected ? "bg-foreground text-background" : cn("text-muted-foreground hover:text-foreground", CHIP_SURFACE, CHIP_HOVER),
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Pick a model and an effort. With `follow` ("Same as chat"), each row leads
 * with that option and its value is null; without it a value is always chosen.
 */
export function ModelEffortFields({
  model,
  effort,
  onChange,
  follow,
}: {
  model: string | null;
  effort: TethrEffort | null;
  onChange: (change: { model?: string | null; effort?: TethrEffort | null }) => void;
  follow?: string;
}) {
  const followOption: Option[] = follow ? [{ value: FOLLOW, label: follow }] : [];
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <p className="tethr-eyebrow">Model</p>
        <OptionRow
          label="Model"
          value={model ?? FOLLOW}
          options={[...followOption, ...modelOptions(model).map((m) => ({ value: m.id, label: m.label, title: m.hint }))]}
          onChange={(v) => onChange({ model: v === FOLLOW ? null : v })}
        />
        <TypedModel onUse={(id) => onChange({ model: id })} />
      </div>
      <div className="space-y-1.5">
        <p className="tethr-eyebrow">Effort</p>
        <OptionRow
          label="Effort"
          value={effort ?? FOLLOW}
          options={[...followOption, ...TETHR_EFFORTS.map((e) => ({ value: e as string, label: TETHR_EFFORT_LABELS[e] }))]}
          onChange={(v) => onChange({ effort: v === FOLLOW ? null : (v as TethrEffort) })}
        />
        {effort ? <p className="text-[12px] leading-snug text-muted-foreground">{effortHint(effort)}</p> : null}
      </div>
    </div>
  );
}

/** A model that isn't on the list: type its id. Folded away until asked for. */
function TypedModel({ onUse }: { onUse: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  // Use folds the field away: the keyboard goes back to the button that opened it.
  const opener = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (open || !refocus.current) return;
    refocus.current = false;
    opener.current?.focus();
  }, [open]);
  if (!open) {
    return (
      <button ref={opener} type="button" onClick={() => setOpen(true)} className="text-[11.5px] tethr-text-3 underline-offset-2 transition-colors hover:text-foreground hover:underline">
        Another model
      </button>
    );
  }
  const use = () => {
    const found = modelIdProblem(text);
    setProblem(found);
    if (found) return;
    onUse(text.trim());
    setText("");
    refocus.current = true;
    setOpen(false);
  };
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5">
        <input
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              use();
            }
          }}
          placeholder="claude-sonnet-5-5"
          aria-label="Model id"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          className="tethr-inset h-8 min-w-0 flex-1 rounded-[10px] px-2.5 font-mono text-[12px] outline-none placeholder:text-[var(--tethr-text-3)]"
        />
        <button type="button" onClick={use} className="tethr-btn tethr-btn-glass h-8 px-3 text-[12px]">
          Use
        </button>
      </div>
      {problem ? <p className="text-[11.5px] text-[var(--tethr-bad)]">{problem}</p> : null}
    </div>
  );
}
