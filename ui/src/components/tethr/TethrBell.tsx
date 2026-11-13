import { useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Check, ChevronRight, ExternalLink, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useCompany } from "../../context/CompanyContext";
import { useNavigate } from "../../lib/router";
import { cn } from "@/lib/utils";
import { refreshAfterDecision, tethrApi, tethrKeys, type TethrNotification } from "@/api/tethr";
import { pillWords, stillOut } from "@/lib/tethr-limits";
import { MonoTag, StatusDot, formatRelative } from "./primitives";

// The notification bell: the in-app channel of the Notifier interface. A
// notification is a pointer: tapping it opens what it's about (an agent's
// report card in the chat, opened; an idea or question card; the Needs you
// page). Only a staged item that still waits on a decision opens a popup, to
// approve or reject it right there. (Mark, 2026-11-10: the old "Ask tethr to
// handle this" pasted the alert into the chat and got a vague answer back.)

/** Queue statuses that still wait on a person. */
const PENDING_STATUSES = new Set(["gated", "changes_requested"]);

/** What a notification lets you do, derived from its kind + href. */
export function actionsFor(n: TethrNotification): { pendingOutputId?: string; viewLabel?: string; viewTo?: string } {
  // A staged item awaiting review carries /queue/<outputId> and a "for review" title.
  // It asks for a decision only while the item is still open (the server says its status
  // now; an item decided, withdrawn or gone just links to the Queue).
  const stillOpen = n.outputStatus === undefined || (n.outputStatus !== null && PENDING_STATUSES.has(n.outputStatus));
  if (n.href?.startsWith("/queue/") && /for review|staged/i.test(n.title) && stillOpen) {
    return { pendingOutputId: n.href.slice("/queue/".length) };
  }
  if (n.href?.startsWith("/queue/")) return { viewLabel: "Open Needs you", viewTo: "/queue" };
  if (n.href === "/company-view") return { viewLabel: "View on the Company page", viewTo: "/company-view" };
  if (n.href) return { viewLabel: "Open", viewTo: n.href };
  return {};
}

/** What tapping a notification does: decide it in a popup, go to what it's about, or (no link) read it. */
export function tapAction(n: TethrNotification): { kind: "decide" } | { kind: "go"; to: string } | { kind: "read" } {
  const { pendingOutputId, viewTo } = actionsFor(n);
  if (pendingOutputId) return { kind: "decide" };
  if (viewTo) return { kind: "go", to: viewTo };
  return { kind: "read" };
}

const KIND_WORDS: Record<string, string> = { run: "report", approval: "approval", idea: "idea", goal: "goal", inbox: "inbox", budget: "budget", system: "tethr", level: "level up" };

/** A notification's kind, in a word a person would use. */
export function kindWord(kind: string): string {
  return KIND_WORDS[kind] ?? kind;
}

export function TethrBell() {
  const { selectedCompanyId } = useCompany();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<TethrNotification | null>(null);

  const { data: notifications } = useQuery({
    queryKey: tethrKeys.notifications(selectedCompanyId!),
    queryFn: () => tethrApi.notifications(selectedCompanyId!),
    enabled: !!selectedCompanyId,
    refetchInterval: 20_000,
  });

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: tethrKeys.notifications(selectedCompanyId!) });

  const markAllRead = useMutation({
    mutationFn: () => tethrApi.markAllNotificationsRead(selectedCompanyId!),
    onSuccess: invalidate,
  });
  const markRead = useMutation({
    mutationFn: (id: string) => tethrApi.markNotificationRead(selectedCompanyId!, id),
    onSuccess: invalidate,
  });

  const navigate = useNavigate();
  const { data: throttle } = useQuery({
    queryKey: tethrKeys.throttle(selectedCompanyId!),
    queryFn: () => tethrApi.throttle(selectedCompanyId!),
    enabled: !!selectedCompanyId,
    refetchInterval: 30_000,
  });

  // Phase 32: while every Claude login and the company key are out of usage.
  const { data: limit } = useQuery({
    queryKey: tethrKeys.usageHold(selectedCompanyId!),
    queryFn: () => tethrApi.usageHold(selectedCompanyId!),
    enabled: !!selectedCompanyId,
    refetchInterval: 60_000,
  });

  if (!selectedCompanyId) return null;
  const unread = notifications?.filter((n) => !n.readAt) ?? [];

  const openNotification = (n: TethrNotification) => {
    if (!n.readAt) markRead.mutate(n.id);
    setOpen(false);
    const action = tapAction(n);
    if (action.kind === "go") navigate(action.to);
    else setActive(n);
  };

  return (
    <>
      {throttle?.paused ? (
        <button
          onClick={() => navigate("/tethr-settings")}
          title="Agents are paused (usage throttle) — click to manage"
          className="tethr-pill tethr-pill-solid mr-1 h-6 px-2.5 text-[10px]"
        >
          <span className="tethr-dot bg-primary-foreground" />
          agents paused
        </button>
      ) : null}
      {limit?.out && stillOut(limit.out.until) ? (
        <button
          onClick={() => navigate("/tethr-settings")}
          title="Every Claude login tethr can use is out of usage until then. Click to see accounts and usage."
          className="tethr-pill tethr-pill-solid mr-1 h-6 px-2.5 text-[10px]"
        >
          <span className="tethr-dot bg-primary-foreground" />
          {pillWords(limit.out.until)}
        </button>
      ) : null}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Notifications${unread.length ? ` (${unread.length} unread)` : ""}`}
            className="relative text-muted-foreground"
          >
            <Bell className="h-4 w-4" />
            {unread.length > 0 ? (
              <span className="absolute right-0.5 top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-0.5 font-mono text-[8px] font-medium text-primary-foreground">
                {unread.length > 9 ? "9+" : unread.length}
              </span>
            ) : null}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          collisionPadding={8}
          // Never wider than the phone, and nothing in it scrolls sideways (long links wrap).
          className="w-[min(24rem,calc(100vw-1rem))] overflow-hidden p-0"
        >
          <div className="tethr-rule flex items-center justify-between border-b px-4 py-2.5">
            <MonoTag>notifications</MonoTag>
            {unread.length > 0 ? (
              <button
                onClick={() => markAllRead.mutate()}
                className="tethr-eyebrow transition-colors hover:text-foreground"
              >
                mark all read
              </button>
            ) : null}
          </div>
          <div className="max-h-[min(24rem,65dvh)] overflow-y-auto overflow-x-hidden overscroll-contain [overflow-wrap:anywhere]">
            {notifications?.length ? (
              notifications.slice(0, 25).map((n) => {
                const { pendingOutputId } = actionsFor(n);
                const goes = tapAction(n).kind === "go";
                return (
                  <button
                    key={n.id}
                    onClick={() => openNotification(n)}
                    className={cn(
                      "tethr-rule block w-full border-b px-4 py-3 text-left transition-colors hover:bg-accent",
                      !n.readAt && "bg-[var(--tethr-frost-strong)]",
                    )}
                  >
                    <p className="flex items-start gap-2.5">
                      {!n.readAt ? (
                        <StatusDot tone={pendingOutputId ? "warn" : "live"} className="mt-[7px] animate-none" />
                      ) : (
                        <span className="mt-[7px] h-1.5 w-1.5 shrink-0" />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className="block flex-1 text-sm font-medium leading-snug">{n.title}</span>
                          {pendingOutputId ? (
                            <span className="tethr-pill shrink-0 px-2 py-0.5 text-[10px]">
                              needs you
                            </span>
                          ) : null}
                        </span>
                        {n.body ? (
                          <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                            {n.body}
                          </span>
                        ) : null}
                        <span className="tethr-eyebrow mt-1.5 block text-[10px] tracking-[0.14em]">
                          {n.agentTag ? `${n.agentTag} · ` : ""}
                          {kindWord(n.kind)} · {formatRelative(n.createdAt)}
                        </span>
                      </span>
                      {goes ? <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground/60" aria-hidden="true" /> : null}
                    </p>
                  </button>
                );
              })
            ) : (
              <p className="px-4 py-10 text-center text-sm text-muted-foreground">
                Nothing yet. tethr lets you know here when something needs you or an agent reports back.
              </p>
            )}
          </div>
        </PopoverContent>
      </Popover>

      {active ? (
        <NotificationDetail
          notification={active}
          companyId={selectedCompanyId}
          onClose={() => setActive(null)}
          onActed={invalidate}
        />
      ) : null}
    </>
  );
}

export function NotificationDetail({
  notification: n,
  companyId,
  onClose,
  onActed,
}: {
  notification: TethrNotification;
  companyId: string;
  onClose: () => void;
  onActed: () => void;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");
  const [result, setResult] = useState<string | null>(null);
  const { pendingOutputId, viewLabel, viewTo } = actionsFor(n);

  const decide = useMutation({
    mutationFn: (decision: "approve" | "reject") =>
      tethrApi.decide(companyId, pendingOutputId!, decision, note.trim() || undefined),
    onSuccess: (_r, decision) => {
      setResult(decision === "approve" ? "Approved — it's applied now." : "Rejected — nothing was applied.");
      refreshAfterDecision(queryClient, companyId);
      onActed();
    },
    onError: (e) => setResult(e instanceof Error ? e.message : "This may have already been handled."),
  });

  const go = (to: string) => {
    onClose();
    navigate(to);
  };

  // On the page, not inside the top bar: the bar has a backdrop blur, which makes it the
  // box a fixed child is laid out in (48px tall) and stops the card's own blur. Drawn
  // there, the card was cut off above the screen and see-through on phones.
  return createPortal(
    <div
      className="tethr-scrim fixed inset-0 z-[60] flex items-center justify-center p-4"
      data-testid="notification-detail"
      onClick={onClose}
    >
      <div
        className="tethr-glass-heavy max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto overflow-x-hidden [overflow-wrap:anywhere]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="tethr-rule flex items-start justify-between gap-3 border-b px-5 py-4">
          <div className="min-w-0">
            <h3 className="text-[15px] font-medium leading-snug tracking-[-0.01em]">{n.title}</h3>
            <p className="tethr-eyebrow mt-1 text-[10px] tracking-[0.14em]">
              {n.agentTag ? `${n.agentTag} · ` : ""}
              {kindWord(n.kind)} · {formatRelative(n.createdAt)}
            </p>
          </div>
          <button onClick={onClose} aria-label="Close" className="tethr-btn tethr-btn-ghost h-7 w-7 shrink-0">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="px-5 py-4">
          {n.body ? <p className="text-sm leading-relaxed text-muted-foreground">{n.body}</p> : null}

          {result ? (
            <p className="tethr-inset mt-3 px-3 py-2 text-sm font-medium">{result}</p>
          ) : pendingOutputId ? (
            <div className="mt-4 space-y-2">
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Optional note (e.g. why you're rejecting, or a tweak to make)…"
                rows={2}
                className="tethr-field w-full resize-none px-3 py-2 text-sm"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  className="tethr-btn tethr-btn-primary h-9 flex-1 px-4 text-[13px]"
                  disabled={decide.isPending}
                  onClick={() => decide.mutate("approve")}
                >
                  <Check className="h-3.5 w-3.5" />
                  Approve
                </button>
                <button
                  type="button"
                  className="tethr-btn tethr-btn-glass h-9 flex-1 px-4 text-[13px]"
                  disabled={decide.isPending}
                  onClick={() => decide.mutate("reject")}
                >
                  <X className="h-3.5 w-3.5" />
                  Reject
                </button>
              </div>
              <button
                onClick={() => go("/queue")}
                className="tethr-eyebrow flex w-full items-center justify-center gap-1.5 py-1.5 transition-colors hover:text-foreground"
              >
                Open Needs you <ExternalLink className="h-3 w-3" />
              </button>
            </div>
          ) : null}
        </div>

        {/* Footer: secondary navigation + dismiss (hidden when it would be empty). */}
        {result || viewTo || !pendingOutputId ? (
        <div className="tethr-rule flex items-center justify-end gap-2 border-t px-5 py-3">
          {result ? (
            <button type="button" className="tethr-btn tethr-btn-primary h-8 px-3.5 text-[13px]" onClick={onClose}>
              Done
            </button>
          ) : (
            <>
              {viewTo ? (
                <button type="button" className="tethr-btn tethr-btn-glass h-8 px-3.5 text-[13px]" onClick={() => go(viewTo)}>
                  <ExternalLink className="h-3.5 w-3.5" />
                  {viewLabel}
                </button>
              ) : null}
              {!pendingOutputId ? (
                <button type="button" className="tethr-btn tethr-btn-ghost h-8 px-3.5 text-[13px]" onClick={onClose}>
                  Dismiss
                </button>
              ) : null}
            </>
          )}
        </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
