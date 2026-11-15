import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RotateCw } from "lucide-react";
import { tethrApi, tethrKeys, type TethrChatRun } from "../../../api/tethr";

/**
 * Phase 34: a message tethr was working on when the server restarted. It says so
 * plainly and offers to send the same words (and files) again, once.
 */
export function SendAgain({ companyId, run }: { companyId: string; run: TethrChatRun }) {
  const queryClient = useQueryClient();
  const resend = useMutation({
    mutationFn: () => tethrApi.resendChatTurn(companyId, run.id),
    onSettled: () => queryClient.invalidateQueries({ queryKey: tethrKeys.chatRuns(companyId, run.threadId ?? "") }),
  });
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <p className="min-w-0 flex-1 basis-56 text-[13.5px] text-muted-foreground">
        tethr restarted while it was working on this, so it was cut off.
      </p>
      <button
        type="button"
        onClick={() => resend.mutate()}
        disabled={resend.isPending || resend.isSuccess}
        className="tethr-btn tethr-btn-glass h-8 shrink-0 gap-1.5 px-3.5 text-[12.5px]"
      >
        <RotateCw className="h-3.5 w-3.5" aria-hidden />
        {resend.isPending ? "Sending" : "Send again"}
      </button>
      {resend.isError ? <p className="basis-full text-[12.5px] text-[var(--tethr-bad)]">{resend.error instanceof Error ? resend.error.message : "That didn't send."}</p> : null}
    </div>
  );
}
