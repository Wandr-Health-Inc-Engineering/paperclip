import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronUp } from "lucide-react";
import type { TethrEffort } from "@paperclipai/shared";
import { tethrApi, tethrKeys, type TethrChatModelChoice } from "@/api/tethr";
import { ModelEffortFields } from "@/components/tethr/ModelEffort";
import { choiceLabel, followsSettings, whyLine } from "@/lib/tethr-model-choice";

// What this chat runs on, as a quiet chip in the composer's hint row
// ("Sonnet · Auto"). It opens a glass popover above the composer: the model,
// the effort, and Reset. The pick applies from the next message. In an agent's
// chat there is no pick of the chat's own: the chip edits the agent's setting.

type Change = { model?: string | null; effort?: TethrEffort | null };

export function ModelChip({ companyId, threadId }: { companyId: string; threadId: string }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const key = tethrKeys.chatModelChoice(companyId, threadId);
  const { data } = useQuery({ queryKey: key, queryFn: () => tethrApi.chatModelChoice(companyId, threadId) });

  const save = useMutation({
    mutationFn: async (change: Change): Promise<TethrChatModelChoice> => {
      if (!data?.agentTag) return tethrApi.setChatModelChoice(companyId, threadId, change);
      await tethrApi.updateAgentSettings(companyId, data.agentTag, change);
      return tethrApi.chatModelChoice(companyId, threadId);
    },
    onSuccess: (next) => {
      queryClient.setQueryData(key, next);
      if (!next.agentTag) return;
      void queryClient.invalidateQueries({ queryKey: tethrKeys.agentSettings(companyId, next.agentTag) });
      void queryClient.invalidateQueries({ queryKey: tethrKeys.team(companyId) });
    },
  });

  const close = (returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) chip.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    // The keyboard lands on the chosen model.
    panel.current?.querySelector<HTMLElement>('[role="radio"][tabindex="0"]')?.focus();
    const down = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) close(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close(true);
    };
    window.addEventListener("mousedown", down);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", down);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!data) return null;
  const { choice, pick, follows, agentTag } = data;
  const following = followsSettings(pick);
  return (
    <span ref={wrap} className="inline-flex shrink-0">
      <button
        ref={chip}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${agentTag ?? "This chat"} runs on ${choiceLabel(choice)}. Change the model and effort`}
        title="Model and effort"
        className="tethr-touch-sized -ml-2 inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11.5px] tethr-text-3 transition-colors hover:bg-[var(--tethr-frost)] hover:text-foreground aria-expanded:bg-[var(--tethr-frost)] aria-expanded:text-foreground pointer-coarse:h-8"
      >
        {choiceLabel(choice)}
        <ChevronUp className="h-3 w-3 opacity-60" />
      </button>
      {open ? (
        <div
          ref={panel}
          role="dialog"
          aria-label="Model and effort"
          className="tethr-glass tethr-fix-panel absolute bottom-full left-0 right-0 z-30 mb-2 max-h-[min(30rem,calc(100dvh-11rem))] space-y-3 overflow-y-auto rounded-[14px] p-3.5 text-left sm:left-[50px] sm:right-auto sm:w-[23rem]"
        >
          <ModelEffortFields model={choice.model} effort={choice.effort} onChange={(change) => save.mutate(change)} disabled={save.isPending} />
          <p className="text-[12px] leading-snug text-muted-foreground">
            {agentTag ? `Applies to ${agentTag} from its next turn.` : "Applies to this chat from your next message."} A different model starts the conversation fresh, with a recap of what was
            said.
          </p>
          <div className="flex items-center justify-between gap-3">
            <p className="min-w-0 text-[11.5px] leading-snug tethr-text-3">{following ? `Now: ${whyLine(choice)}` : `Reset goes back to ${choiceLabel(follows)}.`}</p>
            <button
              type="button"
              onClick={() => save.mutate({ model: null, effort: null })}
              disabled={following || save.isPending}
              className="tethr-btn tethr-btn-ghost h-8 shrink-0 px-3 text-[12.5px] disabled:opacity-40"
            >
              Reset
            </button>
          </div>
          {save.isError ? (
            <p role="alert" className="text-[12px] text-[var(--tethr-bad)]">
              {save.error instanceof Error ? save.error.message : "Couldn't save that."}
            </p>
          ) : null}
        </div>
      ) : null}
    </span>
  );
}
