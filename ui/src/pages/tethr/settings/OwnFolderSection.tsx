import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown } from "lucide-react";
import { tethrApi, tethrKeys, type TethrConnectorsReading, type TethrOwnFolderView } from "@/api/tethr";
import { CopyLine } from "@/components/tethr/CopyLine";
import { StatusDot } from "@/components/tethr/primitives";
import { accountLine, connectorTone, connectorWords, currentStep, missingLines, ownFolderLine, ownFolderSteps, switchConfirm } from "@/lib/tethr-own-folder";
import { cn } from "@/lib/utils";

// Integrations → Logins and usage → This computer's login → "Give tethr its own
// sign-in" (phase 36). tethr used to think on the same Claude sign-in as the
// person's own Claude Code. Here it gets a folder of its own: make it, run the
// sign-in command (picking the Team organization in the browser), Check, compare
// connectors with the computer's own sign-in, and Switch. The person's own Claude
// Code keeps its own folder and sign-in throughout.

const GHOST = "tethr-btn tethr-btn-ghost tethr-touch-sized h-7 px-3 text-[12px]";
const GLASS = "tethr-btn tethr-btn-glass tethr-touch-sized h-7 px-3 text-[12px]";
const PRIMARY = "tethr-btn tethr-btn-primary h-8 px-4 text-[12.5px]";

export function OwnFolderSection({ companyId, view }: { companyId: string; view: TethrOwnFolderView }) {
  const queryClient = useQueryClient();
  // Open while it's being set up; a quiet line otherwise.
  const [open, setOpen] = useState(view.made && !view.on);
  const [confirming, setConfirming] = useState(false);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: tethrKeys.usage(companyId) });
    void queryClient.invalidateQueries({ queryKey: tethrKeys.usageHold(companyId) });
    void queryClient.invalidateQueries({ queryKey: tethrKeys.setup(companyId) });
  };
  const make = useMutation({ mutationFn: () => tethrApi.makeOwnFolder(companyId), onSettled: refresh });
  const check = useMutation({ mutationFn: () => tethrApi.checkOwnFolder(companyId), onSettled: refresh });
  const read = useMutation({ mutationFn: () => tethrApi.readOwnFolderConnectors(companyId), onSettled: refresh });
  const flip = useMutation({
    mutationFn: (on: boolean) => tethrApi.switchOwnFolder(companyId, on),
    onSuccess: () => setConfirming(false),
    onSettled: refresh,
  });
  const failed = [make, check, read, flip].find((m) => m.error)?.error;
  const step = currentStep(view);
  const signedIn = view.status?.signedIn === true;
  const missing = missingLines(view);

  return (
    <div className="rounded-[10px] bg-[var(--tethr-frost)] shadow-[inset_0_0_0_1px_var(--tethr-rim)]">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-center gap-2 px-3 py-2 text-left">
        <span className="min-w-0 flex-1">
          <span className="block text-[12.5px]">{view.on ? "tethr's own sign-in" : "Give tethr its own sign-in"}</span>
          <span className="block text-[12px] leading-snug text-muted-foreground">{ownFolderLine(view)}</span>
        </span>
        <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
      </button>
      {open ? (
        <div className="space-y-3 border-t border-[var(--tethr-rim)] px-3 pb-3 pt-2.5">
          <ol className="space-y-1" aria-label="Steps">
            {ownFolderSteps(view).map((s, i) => (
              <li key={s.key} className={cn("flex items-center gap-2 text-[12px]", s.key === step ? "text-foreground" : "tethr-text-3")} aria-current={s.key === step ? "step" : undefined}>
                <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full font-mono text-[10px] shadow-[inset_0_0_0_1px_var(--tethr-rim)]">
                  {s.done ? <Check className="h-3 w-3" aria-label="done" /> : i + 1}
                </span>
                {s.label}
              </li>
            ))}
          </ol>

          {!view.made ? (
            <div className="space-y-1.5">
              <p className="text-[12px] leading-snug text-muted-foreground">
                tethr makes a Claude folder of its own on this computer. Nothing changes until you switch: your own Claude Code keeps its folder and its sign-in.
              </p>
              <button type="button" onClick={() => make.mutate()} disabled={make.isPending} className={PRIMARY}>
                {make.isPending ? "Making it…" : "Make tethr's folder"}
              </button>
            </div>
          ) : (
            <>
              {!signedIn || !view.on ? (
                <div className="space-y-1.5">
                  <p className="text-[12px] leading-snug text-muted-foreground">{view.note}</p>
                  {view.command ? <CopyLine text={view.command} /> : null}
                </div>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => check.mutate()} disabled={check.isPending} className={step === "check" || step === "command" ? PRIMARY : GLASS}>
                  {check.isPending ? "Checking…" : "Check"}
                </button>
                <span className="flex min-w-0 items-center gap-2 text-[12px] [overflow-wrap:anywhere]">
                  <StatusDot tone={!view.status ? "idle" : signedIn ? "ok" : "bad"} />
                  {!view.status ? "Not checked yet" : signedIn ? `Signed in: ${[view.status.email, accountLine(view.status)].filter(Boolean).join(" · ")}` : (view.status.error ?? "Not signed in yet")}
                </span>
              </div>

              {signedIn ? (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" onClick={() => read.mutate()} disabled={read.isPending || view.connectors.pending} className={step === "connectors" ? PRIMARY : GLASS}>
                      {view.connectors.pending ? "Reading connectors…" : "Check connectors"}
                    </button>
                    {view.connectors.pending ? <span className="text-[12px] tethr-text-3">Claude asks each one; this takes up to a minute.</span> : null}
                  </div>
                  {view.connectors.own || view.connectors.computer ? (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <ConnectorList title="Your own Claude Code" reading={view.connectors.computer} />
                      <ConnectorList title={`tethr's sign-in${view.status?.organization ? ` (${view.status.organization})` : ""}`} reading={view.connectors.own} />
                    </div>
                  ) : null}
                  {missing.map((line) => (
                    <p key={line} className="flex items-start gap-2 text-[12px] leading-snug [overflow-wrap:anywhere]">
                      <StatusDot tone="warn" className="mt-1" />
                      <span>{line}</span>
                    </p>
                  ))}
                </div>
              ) : null}

              {signedIn || view.on ? (
                confirming ? (
                  <div role="group" aria-label="Confirm the switch" className="space-y-2 rounded-[10px] px-3 py-2.5 shadow-[inset_0_0_0_1px_var(--tethr-rim)]">
                    <p className="text-[12.5px] leading-snug">{switchConfirm(!view.on)}</p>
                    <div className="flex flex-wrap items-center gap-2">
                      <button type="button" onClick={() => flip.mutate(!view.on)} disabled={flip.isPending} className={PRIMARY}>
                        {flip.isPending ? "Switching…" : view.on ? "Switch back" : "Switch"}
                      </button>
                      <button type="button" onClick={() => setConfirming(false)} className={GHOST}>
                        Not now
                      </button>
                    </div>
                  </div>
                ) : (
                  <button type="button" onClick={() => setConfirming(true)} className={view.on ? GHOST : step === "switch" ? PRIMARY : GLASS}>
                    {view.on ? "Switch back to your own sign-in" : "Switch tethr to its own sign-in"}
                  </button>
                )
              ) : null}
            </>
          )}
          {failed ? <p className="text-[12px] text-[var(--tethr-bad)]">{failed instanceof Error && failed.message ? failed.message : "That didn't work. Try again."}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

/** One folder's connectors: each one's name and whether it answered. */
function ConnectorList({ title, reading }: { title: string; reading: TethrConnectorsReading | null }) {
  return (
    <div className="min-w-0 space-y-1">
      <p className="tethr-eyebrow text-[10px]">{title}</p>
      {!reading ? (
        <p className="text-[12px] tethr-text-3">Not read yet.</p>
      ) : !reading.servers ? (
        <p className="text-[12px] tethr-text-3">{reading.error ?? "Couldn't be read."}</p>
      ) : !reading.servers.length ? (
        <p className="text-[12px] tethr-text-3">No connectors.</p>
      ) : (
        <ul className="space-y-0.5">
          {reading.servers.map((server) => (
            <li key={server.name} className="flex items-center gap-2 text-[12px]">
              <StatusDot tone={connectorTone(server.state)} />
              <span className="min-w-0 flex-1 truncate">{server.label}</span>
              <span className="shrink-0 tethr-text-3">{connectorWords(server.state)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
