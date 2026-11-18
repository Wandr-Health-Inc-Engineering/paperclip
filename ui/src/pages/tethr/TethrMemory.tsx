import { useEffect, useMemo, useState } from "react";
import { Link } from "../../lib/router";
import { NoteAbout } from "./memory/note-about";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Brain, ChevronDown, ChevronRight, Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/EmptyState";
import { TethrMarkdown } from "@/components/tethr/TethrMarkdown";
import { PageSkeleton } from "@/components/PageSkeleton";
import { BudgetBar, MonoTag, StatusDot, formatRelative } from "@/components/tethr/primitives";
import { useBreadcrumbs } from "../../context/BreadcrumbContext";
import { useCompany } from "../../context/CompanyContext";
import { cn } from "@/lib/utils";
import { replacedLine, staleLine } from "@/lib/tethr-memory";
import {
  tethrApi,
  tethrKeys,
  type TethrMemoryEntry,
  type TethrMemoryNote,
  type TethrMemoryOp,
  type TethrMemoryState,
  type TethrMemoryTarget,
  type TethrNoteCounts,
  type TethrRecallHit,
} from "@/api/tethr";

// Memory (phase 25; no ceiling since 2026-11-10). Every note tethr saves is kept
// in the notes table and searchable; the ones in every turn are a curated part,
// in two stores, "Company notes" and "People", held in Hermes (tethr's profile)
// or, without Hermes, in tethr's built-in store. "Kept" lists the rest (search,
// pin, retire, remove), and "Tidy memory" has Sage merge and refresh notes. The chat reads them every turn
// and saves to them with its memory tool; here you see who saved what, edit,
// remove and add. With Hermes, every past conversation is searchable (what the
// chat's recall finds) and the skills tethr learned are listed.
//
// Phase 30: a note that something newer contradicts carries a "may be out of
// date" mark with its reason (and "Still right" to clear it); a retired note
// that a newer one replaced says what replaced it, who did and why.
//
// The old engine's auto-written log (tethr_memories) is folded underneath.

const TARGETS: Array<{ id: TethrMemoryTarget; label: string; hint: string }> = [
  { id: "company", label: "Company notes", hint: "Decisions, how things work, products, partners, who handles what." },
  { id: "people", label: "People", hint: "Each person's preferences and style." },
];

export function TethrMemory() {
  const { selectedCompanyId } = useCompany();
  const { setBreadcrumbs } = useBreadcrumbs();

  useEffect(() => {
    setBreadcrumbs([{ label: "Memory" }]);
  }, [setBreadcrumbs]);

  if (!selectedCompanyId) {
    return <EmptyState icon={Brain} message="Select a company to see what tethr remembers." />;
  }
  return (
    <div className="mx-auto max-w-4xl space-y-8">
      <MemoryStores companyId={selectedCompanyId} />
      <LegacyLog companyId={selectedCompanyId} />
    </div>
  );
}

function MemoryStores({ companyId: c }: { companyId: string }) {
  const { data, isLoading, error } = useQuery({
    queryKey: tethrKeys.memory(c),
    queryFn: () => tethrApi.memory(c),
    // Pick up what the chat saves while you're reading.
    refetchInterval: 15_000,
  });

  if (isLoading) return <PageSkeleton variant="list" />;
  if (error || !data) {
    return <p className="tethr-empty px-4 py-10 text-center text-sm">{error instanceof Error ? error.message : "Memory couldn't be read."}</p>;
  }
  const hermes = data.backend === "hermes";
  return (
    <>
      <header className="space-y-1">
        <h2 className="text-[15px] font-medium">What tethr remembers</h2>
        <p className="flex items-start gap-2 text-[12.5px] tethr-text-3">
          <StatusDot tone={hermes ? "ok" : "idle"} className="mt-[5px] shrink-0" />
          {hermes ? (
            <span>
              In Hermes (profile <span className="font-mono">{data.hermes.profile}</span>) · {data.hermes.indexed.toLocaleString()} past conversation
              {data.hermes.indexed === 1 ? "" : "s"} searchable
            </span>
          ) : (
            <span>
              In tethr's built-in store.{" "}
              {data.hermes.installed ? (
                <Link to="/tethr-settings" className="underline underline-offset-2 hover:text-foreground">
                  Use Hermes
                </Link>
              ) : (
                "Install Hermes"
              )}{" "}
              to search past conversations and keep skills.
            </span>
          )}
        </p>
        <p className="text-[12px] tethr-text-3">
          Every note tethr saves is kept and searchable; memory has no ceiling. The most useful ones are in front of tethr every turn, and the rest come
          back when a message is about them. Tell tethr "remember …" or "forget …" in the chat, or change it here. It never saves passwords or
          anyone's health information.
        </p>
        {data.noteCounts ? <MemoryCounts companyId={c} counts={data.noteCounts} /> : null}
      </header>

      {data.notMoved.length ? <NotMoved companyId={c} notes={data.notMoved} /> : null}

      {TARGETS.map((t) => (
        <StoreSection key={t.id} companyId={c} target={t.id} label={t.label} hint={t.hint} store={data.stores[t.id]} coreNotes={data.coreNotes ?? []} />
      ))}

      <KeptNotes companyId={c} counts={data.noteCounts} />

      {hermes ? <PastConversations companyId={c} state={data} /> : null}
      {hermes ? <Skills companyId={c} skills={data.skills} /> : null}
    </>
  );
}

/** Notes that couldn't be moved when memory changed stores (or from the old
 * Memory.md), with the reason. Nothing is dropped silently: each one stays here
 * until it's been reworded and added, or dismissed. */
function NotMoved({ companyId: c, notes }: { companyId: string; notes: TethrMemoryState["notMoved"] }) {
  const queryClient = useQueryClient();
  const dismiss = useMutation({
    mutationFn: (index: number | "all") => tethrApi.dismissNotMoved(c, index),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: tethrKeys.memory(c) }),
  });
  return (
    <section className="space-y-2.5">
      <div className="flex items-end gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="flex items-center gap-2 text-[13.5px] font-medium">
            <StatusDot tone="warn" />
            Not moved ({notes.length})
          </h3>
          <p className="text-[12px] tethr-text-3">
            These notes couldn't be saved where memory lives now. Reword one and add it below, or dismiss it. The original file is backed up either way.
          </p>
        </div>
        <button type="button" disabled={dismiss.isPending} onClick={() => dismiss.mutate("all")} className="tethr-btn tethr-btn-ghost h-7 shrink-0 px-2.5 text-[12px]">
          Dismiss all
        </button>
      </div>
      <div className="tethr-panel overflow-hidden">
        {notes.map((n, i) => (
          <div key={`${n.at}-${i}`} className={cn("flex items-start gap-3 px-4 py-3", i < notes.length - 1 && "tethr-rule border-b")}>
            <div className="min-w-0 flex-1 space-y-1">
              <p className="whitespace-pre-wrap text-[13px] leading-relaxed">{n.text}</p>
              <p className="text-[12px] tethr-text-3">
                {n.target === "people" ? "People" : "Company notes"} · {n.reason}
              </p>
            </div>
            <button type="button" disabled={dismiss.isPending} onClick={() => dismiss.mutate(i)} className="tethr-btn tethr-btn-ghost h-7 shrink-0 px-2.5 text-[12px]">
              Dismiss
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}

function useMemoryChange(c: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (args: { target: TethrMemoryTarget; operations: TethrMemoryOp[] }) => tethrApi.changeMemory(c, args.target, args.operations),
    onSuccess: (snapshot) => {
      queryClient.setQueryData(tethrKeys.memory(c), (old: TethrMemoryState | undefined) => (old ? { ...old, ...snapshot } : old));
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: tethrKeys.memory(c) }),
  });
}

function StoreSection({
  companyId: c,
  target,
  label,
  hint,
  store,
  coreNotes,
}: {
  companyId: string;
  target: TethrMemoryTarget;
  label: string;
  hint: string;
  store: TethrMemoryState["stores"][TethrMemoryTarget];
  coreNotes: TethrMemoryNote[];
}) {
  const change = useMemoryChange(c);
  const [adding, setAdding] = useState("");
  const pct = store.limit ? Math.round((store.used / store.limit) * 100) : 0;

  const add = () => {
    const content = adding.trim();
    if (!content) return;
    change.mutate({ target, operations: [{ action: "add", content }] }, { onSuccess: () => setAdding("") });
  };

  return (
    <section className="space-y-2.5">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-1">
        <div className="min-w-0 flex-1">
          <h3 className="text-[13.5px] font-medium">{label} · in every turn</h3>
          <p className="text-[12px] tethr-text-3">{hint}</p>
        </div>
        <div className="w-44 space-y-1">
          <p className="text-right font-mono text-[10.5px] tethr-text-3" title="When this passes 85%, the least useful notes move to the kept list (never deleted).">
            every-turn space {pct}%
          </p>
          <BudgetBar spentCents={store.used} capCents={store.limit} warnPercent={85} />
        </div>
      </div>
      <div className="tethr-panel overflow-hidden">
        {store.entries.length ? (
          store.entries.map((entry, i) => (
            <EntryRow
              key={entry.text}
              companyId={c}
              target={target}
              entry={entry}
              note={coreNotes.find((n) => n.text === entry.text) ?? null}
              last={i === store.entries.length - 1}
              change={change}
            />
          ))
        ) : (
          <p className="px-4 py-5 text-[13px] tethr-text-3">Nothing saved yet.</p>
        )}
      </div>
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <Input
          value={adding}
          onChange={(e) => setAdding(e.target.value)}
          placeholder={target === "people" ? "e.g. Alec handles partnerships and prefers Slack" : "e.g. Partner payouts go out on the 15th"}
          aria-label={`Add to ${label}`}
          className="h-9 min-w-0 flex-1 text-[13px]"
        />
        <button type="submit" disabled={!adding.trim() || change.isPending} className="tethr-btn tethr-btn-glass h-9 px-4 text-[12.5px] disabled:opacity-50">
          Add
        </button>
      </form>
      {change.error ? <p className="text-[12.5px] text-[var(--tethr-bad)]">{change.error.message}</p> : null}
    </section>
  );
}

function savedLine(entry: TethrMemoryEntry, companyId: string): React.ReactNode {
  if (!entry.savedBy) return null;
  const chat = entry.threadId ? (entry.threadId === companyId ? "/chat" : `/chat?chat=${entry.threadId}`) : null;
  return (
    <span className="font-mono text-[10.5px] tethr-text-3">
      {entry.savedBy}
      {entry.savedAt ? ` · ${formatRelative(entry.savedAt)}` : ""}
      {chat ? (
        <>
          {" · "}
          <Link to={chat} className="underline-offset-2 hover:text-foreground hover:underline">
            chat
          </Link>
        </>
      ) : null}
    </span>
  );
}

function EntryRow({
  companyId: c,
  target,
  entry,
  note,
  last,
  change,
}: {
  companyId: string;
  target: TethrMemoryTarget;
  entry: TethrMemoryEntry;
  note: TethrMemoryNote | null;
  last: boolean;
  change: ReturnType<typeof useMemoryChange>;
}) {
  const [mode, setMode] = useState<"read" | "edit" | "remove">("read");
  const [draft, setDraft] = useState(entry.text);
  const busy = change.isPending;

  return (
    <div className={cn("group px-4 py-3", !last && "tethr-rule border-b")}>
      {mode === "edit" ? (
        <div className="space-y-2">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={Math.min(8, Math.max(2, draft.split("\n").length))}
            aria-label="Edit entry"
            className="tethr-inset block w-full resize-y px-3 py-2 text-[13px] leading-relaxed outline-none focus-visible:shadow-[inset_0_0_0_1px_var(--tethr-rim-strong)]"
          />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setMode("read")} className="tethr-btn tethr-btn-ghost h-7 px-3 text-[12px]">
              Cancel
            </button>
            <button
              type="button"
              disabled={busy || !draft.trim() || draft.trim() === entry.text}
              onClick={() =>
                change.mutate(
                  { target, operations: [{ action: "patch", old_text: entry.text, content: draft.trim() }] },
                  { onSuccess: () => setMode("read") },
                )
              }
              className="tethr-btn tethr-btn-primary h-7 px-3 text-[12px] disabled:opacity-50"
            >
              Save
            </button>
          </div>
        </div>
      ) : (
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <p className="whitespace-pre-wrap text-[13px] leading-relaxed">{entry.text}</p>
            {savedLine(entry, c)}
            {note ? <StaleMark companyId={c} note={note} /> : null}
          </div>
          {mode === "remove" ? (
            <div className="flex shrink-0 items-center gap-1.5">
              <span className="text-[12px] tethr-text-3">Remove?</span>
              <button type="button" onClick={() => setMode("read")} className="tethr-btn tethr-btn-ghost h-7 px-2.5 text-[12px]">
                Keep
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => change.mutate({ target, operations: [{ action: "remove", old_text: entry.text }] }, { onSettled: () => setMode("read") })}
                className="tethr-btn tethr-btn-danger h-7 px-2.5 text-[12px]"
              >
                Remove
              </button>
            </div>
          ) : (
            <div className="flex shrink-0 gap-1 opacity-100 transition-opacity md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100">
              {note ? <PinButton companyId={c} note={note} /> : null}
              <button
                type="button"
                onClick={() => {
                  setDraft(entry.text);
                  setMode("edit");
                }}
                className="tethr-btn tethr-btn-ghost h-7 px-2.5 text-[12px]"
              >
                Edit
              </button>
              <button type="button" onClick={() => setMode("remove")} className="tethr-btn tethr-btn-ghost h-7 px-2.5 text-[12px]">
                Remove
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ---- every note kept -------------------------------------------------------------

/** "12 in every turn · 340 more kept · 3 retired", and Sage's tidy. */
function MemoryCounts({ companyId: c, counts }: { companyId: string; counts: TethrNoteCounts }) {
  const queryClient = useQueryClient();
  const tidy = useMutation({
    mutationFn: () => tethrApi.tidyMemory(c),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: tethrKeys.memory(c) }),
  });
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-1">
      <p className="font-mono text-[11px] tethr-text-3">
        {counts.core} in every turn · {counts.kept} more kept{counts.retired ? ` · ${counts.retired} retired` : ""}
      </p>
      <button type="button" disabled={tidy.isPending} onClick={() => tidy.mutate()} className="tethr-btn tethr-btn-ghost h-7 px-2.5 text-[12px]">
        {tidy.isPending ? "Starting…" : "Tidy memory"}
      </button>
      {tidy.isSuccess ? <span className="text-[12px] tethr-text-3">Sage is tidying: it merges repeats and refreshes stale notes. Its card is in Sage's chat.</span> : null}
      {tidy.isError ? <span className="text-[12px] text-[var(--tethr-bad)]">{(tidy.error as Error).message}</span> : null}
    </div>
  );
}

function refreshMemory(queryClient: ReturnType<typeof useQueryClient>, c: string) {
  void queryClient.invalidateQueries({ queryKey: tethrKeys.memory(c) });
}

/** "May be out of date since …: why", and a way for a person to say the note is still right. */
function StaleMark({ companyId: c, note }: { companyId: string; note: TethrMemoryNote }) {
  const queryClient = useQueryClient();
  const confirm = useMutation({ mutationFn: () => tethrApi.editMemoryNote(c, note.id, { current: true }), onSettled: () => refreshMemory(queryClient, c) });
  const line = staleLine(note);
  if (!line) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-foreground/80">
      <StatusDot tone="warn" className="shrink-0" />
      <span className="min-w-0 break-words">{line}</span>
      <button type="button" disabled={confirm.isPending} onClick={() => confirm.mutate()} className="tethr-btn tethr-btn-ghost h-7 px-2.5 text-[12px]">
        Still right
      </button>
    </div>
  );
}

/** A retired note: what it said, and what replaced it when a newer note did. */
function RetiredRow({ note, last }: { note: TethrMemoryNote; last: boolean }) {
  const replaced = replacedLine(note);
  return (
    <div className={cn("space-y-1 px-4 py-3 text-[13px] tethr-text-3", !last && "tethr-rule border-b")}>
      <p className="whitespace-pre-wrap leading-relaxed">{note.text}</p>
      {replaced ? <p className="text-[12px]">{replaced}</p> : null}
      {note.replacedWith ? <p className="text-[12px] text-foreground/80">Now: {note.replacedWith}</p> : null}
    </div>
  );
}

/** Keep a note in every turn, or let tethr decide again. */
function PinButton({ companyId: c, note }: { companyId: string; note: TethrMemoryNote }) {
  const queryClient = useQueryClient();
  const pin = useMutation({ mutationFn: () => tethrApi.editMemoryNote(c, note.id, { pinned: !note.pinned }), onSettled: () => refreshMemory(queryClient, c) });
  return (
    <button
      type="button"
      disabled={pin.isPending}
      onClick={() => pin.mutate()}
      aria-pressed={note.pinned}
      title={note.pinned ? "Pinned: always in every turn. Click to let tethr decide." : "Keep this in every turn"}
      className={cn("tethr-btn h-7 px-2.5 text-[12px]", note.pinned ? "tethr-btn-glass" : "tethr-btn-ghost")}
    >
      {note.pinned ? "Pinned" : "Pin"}
    </button>
  );
}

const PAGE = 30;

/** Everything else tethr keeps: searchable, paged, with pin, retire and remove. Retired notes fold underneath. */
function KeptNotes({ companyId: c, counts }: { companyId: string; counts?: TethrNoteCounts }) {
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [shown, setShown] = useState(PAGE);
  const [showRetired, setShowRetired] = useState(false);
  const { data } = useQuery({
    queryKey: [...tethrKeys.memoryNotes(c, "kept", submitted), shown],
    queryFn: () => tethrApi.memoryNotes(c, { where: "kept", q: submitted || undefined, limit: shown }),
  });
  const { data: retired } = useQuery({
    queryKey: tethrKeys.memoryNotes(c, "retired", ""),
    queryFn: () => tethrApi.memoryNotes(c, { where: "retired", limit: 50 }),
    enabled: showRetired,
  });
  const kept = data?.notes ?? [];
  return (
    <section className="space-y-2.5">
      <div>
        <h3 className="text-[13.5px] font-medium">Kept · {counts?.kept ?? kept.length}</h3>
        <p className="text-[12px] tethr-text-3">Notes not in every turn. tethr adds the ones about a message to it, and finds any of them with recall.</p>
      </div>
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setSubmitted(query.trim());
          setShown(PAGE);
        }}
      >
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search what tethr keeps" aria-label="Search kept notes" className="h-9 min-w-0 flex-1 text-[13px]" />
        <button type="submit" className="tethr-btn tethr-btn-glass h-9 px-4 text-[12.5px]">
          <Search className="h-3.5 w-3.5" />
          Search
        </button>
      </form>
      <div className="tethr-panel overflow-hidden">
        {kept.length ? (
          kept.map((n, i) => <KeptRow key={n.id} companyId={c} note={n} last={i === kept.length - 1} />)
        ) : (
          <p className="px-4 py-5 text-[13px] tethr-text-3">{submitted ? "Nothing kept matches that." : "Nothing beyond the notes in every turn yet."}</p>
        )}
      </div>
      {!submitted && counts && kept.length < counts.kept ? (
        <button type="button" onClick={() => setShown((v) => v + PAGE)} className="tethr-btn tethr-btn-ghost h-8 px-3 text-[12.5px]">
          Show more
        </button>
      ) : null}
      {counts?.retired ? (
        <div className="space-y-2">
          <button type="button" onClick={() => setShowRetired((v) => !v)} aria-expanded={showRetired} className="inline-flex items-center gap-1 text-[12.5px] tethr-text-3 hover:text-foreground">
            {showRetired ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            Retired · {counts.retired}
          </button>
          {showRetired ? (
            <div className="tethr-panel overflow-hidden">
              {(retired?.notes ?? []).map((n, i, all) => (
                <RetiredRow key={n.id} note={n} last={i === all.length - 1} />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function KeptRow({ companyId: c, note, last }: { companyId: string; note: TethrMemoryNote; last: boolean }) {
  const queryClient = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const act = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSettled: () => refreshMemory(queryClient, c),
  });
  return (
    <div className={cn("group flex items-start gap-3 px-4 py-3", !last && "tethr-rule border-b")}>
      <div className="min-w-0 flex-1 space-y-1">
        <p className="whitespace-pre-wrap text-[13px] leading-relaxed">{note.text}</p>
        <span className="font-mono text-[10.5px] tethr-text-3">
          {note.savedBy} · {formatRelative(note.updatedAt)}
          {note.recallCount ? ` · recalled ${note.recallCount}×` : ""}
        </span>
        <StaleMark companyId={c} note={note} />
        <NoteAbout companyId={c} note={note} onChanged={() => refreshMemory(queryClient, c)} />
      </div>
      {confirm ? (
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="text-[12px] tethr-text-3">Remove for good?</span>
          <button type="button" onClick={() => setConfirm(false)} className="tethr-btn tethr-btn-ghost h-7 px-2.5 text-[12px]">
            Keep
          </button>
          <button type="button" disabled={act.isPending} onClick={() => act.mutate(() => tethrApi.removeMemoryNote(c, note.id))} className="tethr-btn tethr-btn-danger h-7 px-2.5 text-[12px]">
            Remove
          </button>
        </div>
      ) : (
        <div className="flex shrink-0 gap-1 opacity-100 transition-opacity md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100">
          {note.about ? null : <PinButton companyId={c} note={note} />}
          <button type="button" disabled={act.isPending} onClick={() => act.mutate(() => tethrApi.retireMemoryNote(c, note.id))} className="tethr-btn tethr-btn-ghost h-7 px-2.5 text-[12px]">
            Retire
          </button>
          <button type="button" onClick={() => setConfirm(true)} className="tethr-btn tethr-btn-ghost h-7 px-2.5 text-[12px]">
            Remove
          </button>
        </div>
      )}
    </div>
  );
}

// ---- past conversations (Hermes) ------------------------------------------------

function hitDate(h: TethrRecallHit): string {
  return h.startedAt ? new Date(h.startedAt * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";
}

function hitChat(h: TethrRecallHit): string {
  return (h.title ?? "chat").split(" · ").slice(0, -2).join(" · ") || "chat";
}

function PastConversations({ companyId: c, state }: { companyId: string; state: TethrMemoryState }) {
  const [q, setQ] = useState("");
  const [asked, setAsked] = useState("");
  const { data, isFetching, error, refetch } = useQuery({
    queryKey: tethrKeys.memorySearch(c, asked),
    queryFn: () => tethrApi.searchMemory(c, asked),
    enabled: asked.length > 0,
  });
  return (
    <section className="space-y-2.5">
      <div>
        <h3 className="text-[13.5px] font-medium">Past conversations</h3>
        <p className="text-[12px] tethr-text-3">
          Every finished chat turn goes into Hermes, so tethr can look it up later (what its recall finds).{" "}
          {state.hermes.lastImportAt ? `Last added ${formatRelative(state.hermes.lastImportAt)}.` : ""}
          {state.hermes.lastImportError ? ` The last import had a problem: ${state.hermes.lastImportError}` : ""}
        </p>
      </div>
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          // The same words again: search again (new conversations may have been added).
          if (q.trim() === asked) void refetch();
          else setAsked(q.trim());
        }}
      >
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 tethr-text-3" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search past conversations" aria-label="Search past conversations" className="h-9 pl-8 text-[13px]" />
        </div>
        <button type="submit" disabled={!q.trim()} className="tethr-btn tethr-btn-glass h-9 px-4 text-[12.5px] disabled:opacity-50">
          Search
        </button>
      </form>
      {error ? <p className="text-[12.5px] text-[var(--tethr-bad)]">{error.message}</p> : null}
      {asked && data ? (
        data.hits.length ? (
          <div className="tethr-panel overflow-hidden">
            {data.hits.map((h, i) => (
              <div key={h.sessionId} className={cn("space-y-1 px-4 py-3", i < data.hits.length - 1 && "tethr-rule border-b")}>
                <p className="font-mono text-[10.5px] tethr-text-3">
                  {hitDate(h)} · {hitChat(h)}
                </p>
                <p className="text-[13px] leading-relaxed">
                  <span className="tethr-text-3">Asked: </span>
                  {h.user}
                </p>
                <p className="line-clamp-4 text-[13px] leading-relaxed">
                  <span className="tethr-text-3">tethr: </span>
                  {h.assistant}
                </p>
              </div>
            ))}
          </div>
        ) : (
          <p className="tethr-empty px-4 py-5 text-center text-[13px]">{isFetching ? "Searching…" : `Nothing matches "${asked}".`}</p>
        )
      ) : null}
    </section>
  );
}

// ---- skills (Hermes) --------------------------------------------------------------

function Skills({ companyId: c, skills }: { companyId: string; skills: TethrMemoryState["skills"] }) {
  const [open, setOpen] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const { data: skill } = useQuery({
    queryKey: tethrKeys.memorySkill(c, open ?? ""),
    queryFn: () => tethrApi.memorySkill(c, open!),
    enabled: open !== null,
  });
  const remove = useMutation({
    mutationFn: (name: string) => tethrApi.deleteMemorySkill(c, name),
    onSuccess: () => {
      setRemoving(null);
      setOpen(null);
      void queryClient.invalidateQueries({ queryKey: tethrKeys.memory(c) });
    },
  });
  return (
    <section className="space-y-2.5">
      <div>
        <h3 className="text-[13.5px] font-medium">Skills</h3>
        <p className="text-[12px] tethr-text-3">Procedures that worked, saved by tethr so it does them the same way next time. Ask it in the chat to save one.</p>
      </div>
      <div className="tethr-panel overflow-hidden">
        {skills.length ? (
          skills.map((s, i) => (
            <div key={s.name} className={cn("px-4 py-3", i < skills.length - 1 && "tethr-rule border-b")}>
              <div className="flex items-start gap-3">
                <button type="button" onClick={() => setOpen(open === s.name ? null : s.name)} aria-expanded={open === s.name} className="min-w-0 flex-1 text-left">
                  <span className="flex items-center gap-1.5 text-[13px] font-medium">
                    {open === s.name ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                    <span className="font-mono">{s.name}</span>
                  </span>
                  <span className="mt-0.5 block pl-5 text-[12.5px] tethr-text-3">{s.description}</span>
                </button>
                {removing === s.name ? (
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button type="button" onClick={() => setRemoving(null)} className="tethr-btn tethr-btn-ghost h-7 px-2.5 text-[12px]">
                      Keep
                    </button>
                    <button type="button" disabled={remove.isPending} onClick={() => remove.mutate(s.name)} className="tethr-btn tethr-btn-danger h-7 px-2.5 text-[12px]">
                      Remove
                    </button>
                  </div>
                ) : (
                  <button type="button" onClick={() => setRemoving(s.name)} className="tethr-btn tethr-btn-ghost h-7 shrink-0 px-2.5 text-[12px]">
                    Remove
                  </button>
                )}
              </div>
              {open === s.name ? (
                <div className="tethr-inset mt-3 px-4 py-3">
                  {skill ? <TethrMarkdown className="tethr-doc-md">{skill.content}</TethrMarkdown> : <p className="text-[12.5px] tethr-text-3">Loading…</p>}
                </div>
              ) : null}
            </div>
          ))
        ) : (
          <p className="px-4 py-5 text-[13px] tethr-text-3">No skills yet.</p>
        )}
      </div>
      {remove.error ? <p className="text-[12.5px] text-[var(--tethr-bad)]">{remove.error.message}</p> : null}
    </section>
  );
}

// ---- the old engine's log --------------------------------------------------------

function LegacyLog({ companyId: c }: { companyId: string }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const { data: memories } = useQuery({
    queryKey: tethrKeys.memories(c),
    queryFn: () => tethrApi.memories(c),
    enabled: open,
  });
  const { data: overview } = useQuery({
    queryKey: tethrKeys.overview(c),
    queryFn: () => tethrApi.overview(c),
    enabled: open,
  });
  const tagById = useMemo(() => new Map((overview?.agents ?? []).map((a) => [a.agent.id, a.profile.tag])), [overview]);
  const rows = useMemo(() => {
    const all = memories ?? [];
    const q = query.trim().toLowerCase();
    return q ? all.filter((m) => m.content.toLowerCase().includes(q)) : all;
  }, [memories, query]);

  return (
    <section className="space-y-3">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex items-center gap-1.5 text-[13px] text-muted-foreground transition-colors hover:text-foreground"
      >
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        Older agent log
        <MonoTag className="ml-1">classic engine</MonoTag>
      </button>
      {open ? (
        <>
          <div className="flex items-center gap-2">
            <p className="min-w-0 flex-1 text-[12px] tethr-text-3">Notes the classic multi-agent engine wrote on its own. The chat doesn't read these.</p>
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="search…" className="h-8 w-48 font-mono text-xs" />
          </div>
          {rows.length ? (
            <div className="tethr-panel overflow-hidden">
              {rows.map((m, i) => (
                <div
                  key={m.id}
                  className={cn(
                    "grid grid-cols-[7rem_minmax(0,1fr)_auto] items-baseline gap-3 px-4 py-2.5 max-md:grid-cols-1 max-md:gap-1",
                    i < rows.length - 1 && "tethr-rule border-b",
                  )}
                >
                  <span className="font-mono text-[10.5px] tethr-text-3">{m.kind}</span>
                  <span className="min-w-0 text-[13px] leading-relaxed">{m.content}</span>
                  <span className="shrink-0 font-mono text-[10.5px] tethr-text-3">
                    {m.agentId ? (tagById.get(m.agentId) ?? "agent") : "company"} · {formatRelative(m.createdAt)}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="tethr-empty px-4 py-6 text-center text-sm">{memories ? "Nothing here." : "Loading…"}</p>
          )}
        </>
      ) : null}
    </section>
  );
}
