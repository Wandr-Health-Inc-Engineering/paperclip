import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { StatusDot } from "@/components/tethr/primitives";
import { tethrApi, tethrKeys, type TethrLostStore } from "@/api/tethr";
import { ApiError } from "@/api/client";
import { backupTone, lastBackupLine, lastCopyLine, lostStoreLine } from "@/lib/tethr-backup";

// Backups on the Integrations page (phase 34): when and where tethr's own files
// (its stores, memory files and learned skills) were last backed up, a plain
// warning while nothing has been copied off this computer, and any store that
// couldn't be read and still fails safe. Instance admins only: for anyone else
// the routes answer 403 and the card isn't shown. Any other failure says so.

const FAILED = "text-[12px] text-[var(--tethr-bad)]";

/** The routes answer 403 to anyone who isn't an instance admin: the card isn't theirs, so it isn't shown. */
const notAnAdmin = (error: unknown) => error instanceof ApiError && error.status === 403;

function LostStoreRow({ companyId, store }: { companyId: string; store: TethrLostStore }) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const clear = useMutation({
    mutationFn: () => tethrApi.clearLostStore(companyId, store.name),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: tethrKeys.lostStores(companyId) });
      void queryClient.invalidateQueries({ queryKey: tethrKeys.throttle(companyId) });
    },
  });
  return (
    <li className="tethr-inset space-y-2 rounded-[10px] px-3 py-2.5">
      <p className="text-[13px] leading-relaxed">{lostStoreLine(store)}</p>
      {confirming ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[12.5px] text-muted-foreground">Carry on without it?</span>
          <button type="button" onClick={() => clear.mutate()} disabled={clear.isPending} className="tethr-btn tethr-btn-primary h-8 px-3.5 text-[12.5px]">
            Yes, carry on
          </button>
          <button type="button" onClick={() => setConfirming(false)} className="tethr-btn tethr-btn-ghost h-8 px-3.5 text-[12.5px]">
            Not yet
          </button>
        </div>
      ) : (
        <button type="button" onClick={() => setConfirming(true)} className="tethr-btn tethr-btn-glass h-8 px-3.5 text-[12.5px]">
          I've checked, carry on
        </button>
      )}
      {clear.isError ? <p className={FAILED}>That didn't clear: {clear.error.message}</p> : null}
    </li>
  );
}

export function BackupCard({ companyId }: { companyId: string }) {
  const queryClient = useQueryClient();
  const { data: status, error: statusError } = useQuery({ queryKey: tethrKeys.backup(), queryFn: () => tethrApi.backupStatus(), retry: false });
  const { data: lostData, error: lostError } = useQuery({ queryKey: tethrKeys.lostStores(companyId), queryFn: () => tethrApi.lostStores(companyId), retry: false });
  const run = useMutation({
    mutationFn: () => tethrApi.runBackup(),
    onSuccess: (next) => queryClient.setQueryData(tethrKeys.backup(), next),
  });
  if (!status) {
    if (!statusError || notAnAdmin(statusError)) return null;
    return (
      <section className="tethr-panel p-4">
        <p className="flex items-center gap-2 text-[15px] font-medium tracking-[-0.01em]">
          <StatusDot tone="bad" />
          Backups
        </p>
        <p className="mt-1.5 text-sm text-muted-foreground">When tethr last backed up couldn't be read. The page tries again when it opens.</p>
      </section>
    );
  }
  const lost = lostData?.lost ?? [];
  const copied = lastCopyLine(status);
  return (
    <section className="tethr-panel space-y-3 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-[15px] font-medium tracking-[-0.01em]">
            <StatusDot tone={backupTone(status, lost)} />
            Backups
          </p>
          <p className="mt-1.5 break-words text-sm text-muted-foreground">{lastBackupLine(status)}</p>
          {copied ? <p className="mt-1 break-words text-sm text-muted-foreground">{copied}</p> : null}
          {status.warning ? <p className="mt-1.5 break-words text-sm">{status.warning}</p> : null}
        </div>
        <button type="button" onClick={() => run.mutate()} disabled={run.isPending} className="tethr-btn tethr-btn-glass h-8 shrink-0 px-3.5 text-[12.5px]">
          {run.isPending ? "Backing up" : "Back up now"}
        </button>
      </div>
      {run.isError ? <p className={FAILED}>The backup didn't run: {(run.error as Error).message}</p> : null}
      {lostError && !lostData && !notAnAdmin(lostError) ? <p className={FAILED}>Couldn't check for a store tethr failed to read.</p> : null}
      {lost.length ? (
        <ul className="space-y-2">
          {lost.map((store) => (
            <LostStoreRow key={store.name} companyId={companyId} store={store} />
          ))}
        </ul>
      ) : null}
      <p className="tethr-eyebrow text-[10px]">every hour · the database and tethr's own files · kept seven days</p>
    </section>
  );
}
