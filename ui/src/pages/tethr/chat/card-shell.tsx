import { useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, X } from "lucide-react";
import { tethrApi, tethrKeys, type TethrChatRun } from "@/api/tethr";
import { cn } from "@/lib/utils";

// A card in the chat that a person can fold and dismiss (Mark, 2026-11-10: "in
// the main chat it seems like I can't dismiss these or collapse these updates").
// Folding is a view preference, remembered on this device. Dismissing is kept on
// the server, so it's gone on the phone too; what the card asked for (approvals,
// questions, checklists) still waits in Needs you. A card dismissed just now
// stays as a one-line Undo until the page reloads.

const COLLAPSED_KEPT = 300;
const collapsedKey = (companyId: string) => `tethr.chat.collapsed.${companyId}`;

function readCollapsed(companyId: string): string[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(collapsedKey(companyId)) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function writeCollapsed(companyId: string, keys: string[]): void {
  try {
    window.localStorage.setItem(collapsedKey(companyId), JSON.stringify(keys.slice(-COLLAPSED_KEPT)));
  } catch {
    // Private window or blocked storage: the fold just isn't remembered.
  }
}

/** Cards dismissed while this page has been open: they show an Undo line instead of vanishing. */
const dismissedHere = new Set<string>();

/** A card the chat leaves out: dismissed before this page opened. */
export function hiddenCard(run: Pick<TethrChatRun, "id" | "dismissed">): boolean {
  return !!run.dismissed && !dismissedHere.has(run.id);
}

/** Folded or not, keyed by the card's newest run (a report joining a folded group opens it again). */
function useCollapsed(companyId: string, key: string): [boolean, () => void] {
  const [state, setState] = useState(() => ({ key, collapsed: readCollapsed(companyId).includes(key) }));
  // The card stays mounted when a report joins its group, so a new newest run is read again here
  // (it was never folded, so the group opens for it).
  let current = state;
  if (state.key !== key) {
    current = { key, collapsed: readCollapsed(companyId).includes(key) };
    setState(current);
  }
  const toggle = () => {
    const keys = readCollapsed(companyId).filter((k) => k !== key);
    writeCollapsed(companyId, current.collapsed ? keys : [...keys, key]);
    setState({ key, collapsed: !current.collapsed });
  };
  return [current.collapsed, toggle];
}

function useDismiss(companyId: string, runs: Pick<TethrChatRun, "id" | "threadId">[]) {
  const queryClient = useQueryClient();
  const threads = [...new Set(runs.map((r) => r.threadId ?? ""))];
  const mark = (dismissed: boolean) => {
    const ids = new Set(runs.map((r) => r.id));
    for (const t of threads) {
      queryClient.setQueriesData<TethrChatRun[]>({ queryKey: tethrKeys.chatRuns(companyId, t) }, (old) =>
        old?.map((r) => (ids.has(r.id) ? { ...r, dismissed } : r)),
      );
    }
  };
  /** This page's own record (the Undo line) and the cached runs, together. */
  const remember = (dismissed: boolean) => {
    for (const r of runs) {
      if (dismissed) dismissedHere.add(r.id);
      else dismissedHere.delete(r.id);
    }
    mark(dismissed);
  };
  return useMutation({
    mutationFn: async (dismissed: boolean) => {
      // All or nothing: if one run of a group fails, the ones that went through are put back.
      const done: string[] = [];
      try {
        for (const r of runs) {
          await tethrApi.dismissCard(companyId, r.id, dismissed);
          done.push(r.id);
        }
      } catch (err) {
        await Promise.allSettled(done.map((id) => tethrApi.dismissCard(companyId, id, !dismissed)));
        throw err;
      }
    },
    onMutate: (dismissed) => remember(dismissed),
    onError: (_e, dismissed) => remember(!dismissed),
    onSettled: () => {
      for (const t of threads) void queryClient.invalidateQueries({ queryKey: tethrKeys.chatRuns(companyId, t) });
    },
  });
}

const ICON_BTN =
  "tethr-touch-sized grid h-7 w-7 shrink-0 place-items-center rounded-full tethr-text-3 transition-colors hover:bg-[var(--tethr-select-blur)] hover:text-foreground pointer-coarse:h-9 pointer-coarse:w-9";

/**
 * The card's frame: its top row (or, folded, its one-line summary) with fold and
 * dismiss buttons, then its body. `label` names it for the buttons and the Undo line.
 */
export function CardShell({
  companyId,
  runs,
  label,
  header,
  folded,
  children,
}: {
  companyId: string;
  runs: Pick<TethrChatRun, "id" | "threadId" | "dismissed">[];
  label: string;
  /** The top row when open. */
  header: ReactNode;
  /** The one line shown when folded. */
  folded: ReactNode;
  children: ReactNode;
}) {
  const key = runs[runs.length - 1]?.id ?? "";
  const [collapsed, toggle] = useCollapsed(companyId, key);
  const dismiss = useDismiss(companyId, runs);
  if (runs.length && runs.every((r) => r.dismissed)) {
    return (
      <p role="status" className="flex items-center gap-2 px-1 text-[12.5px] tethr-text-3">
        <span className="min-w-0 truncate">Dismissed: {label}</span>
        <button type="button" onClick={() => dismiss.mutate(false)} disabled={dismiss.isPending} className="tethr-btn tethr-btn-ghost h-7 shrink-0 px-2.5 text-[12px]">
          Undo
        </button>
      </p>
    );
  }
  return (
    <div className="tethr-glass rounded-[16px] px-4 py-3.5">
      <div className="flex items-center gap-1">
        {collapsed ? (
          <button type="button" onClick={toggle} className="min-w-0 flex-1 text-left" aria-label={`Open: ${label}`}>
            {folded}
          </button>
        ) : (
          <div className="min-w-0 flex-1">{header}</div>
        )}
        <button type="button" onClick={toggle} aria-expanded={!collapsed} aria-label={collapsed ? `Open: ${label}` : `Fold: ${label}`} title={collapsed ? "Open" : "Fold"} className={ICON_BTN}>
          <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", !collapsed && "rotate-180")} />
        </button>
        <button type="button" onClick={() => dismiss.mutate(true)} disabled={dismiss.isPending} aria-label={`Dismiss: ${label}`} title="Dismiss" className={ICON_BTN}>
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      {collapsed ? null : <div className="pt-2">{children}</div>}
    </div>
  );
}
