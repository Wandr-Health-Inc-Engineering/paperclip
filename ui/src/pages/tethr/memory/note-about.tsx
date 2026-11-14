import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { tethrApi, tethrKeys, type TethrMemoryNote } from "@/api/tethr";
import { useMe } from "@/components/tethr/useMe";

// Phase 33: a note about one person is theirs. It comes with their own turns
// only, and only they and the admins see it here. The line says whose it is; an
// admin's "is about" control makes a shared note one person's, or shares it again.

const SHARED = "";

/** "About you" / "About Alec Rivera", or nothing for a shared note. */
export function aboutLine(note: Pick<TethrMemoryNote, "about">): string | null {
  if (!note.about) return null;
  return note.about.you ? "About you: it comes with your own chats only" : `About ${note.about.name ?? "someone who left the team"}: it comes with their own chats only`;
}

export function NoteAbout({ companyId, note, onChanged }: { companyId: string; note: TethrMemoryNote; onChanged: () => void }) {
  const queryClient = useQueryClient();
  const isAdmin = useMe(companyId)?.role === "admin";
  const { data } = useQuery({ queryKey: tethrKeys.people(companyId), queryFn: () => tethrApi.people(companyId), enabled: isAdmin, staleTime: 60_000 });
  const set = useMutation({
    mutationFn: (memberId: string | null) => tethrApi.editMemoryNote(companyId, note.id, { aboutMemberId: memberId }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["tethr", companyId, "memory"] });
      onChanged();
    },
  });
  const line = aboutLine(note);
  const people = (data?.people ?? []).filter((p) => p.status === "active");
  if (!isAdmin || !people.length) return line ? <p className="text-[11.5px] tethr-text-3">{line}</p> : null;
  return (
    <label className="flex flex-wrap items-center gap-1.5 text-[11.5px] tethr-text-3">
      <span>Is about</span>
      <select
        value={note.about?.memberId ?? SHARED}
        disabled={set.isPending}
        onChange={(e) => set.mutate(e.target.value === SHARED ? null : e.target.value)}
        aria-label="Who this note is about"
        className="tethr-touch-sized h-7 rounded-[8px] border border-[var(--tethr-rim-strong)] bg-transparent px-2 text-[12px] text-foreground"
      >
        <option value={SHARED}>the whole team (shared)</option>
        {people.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      {note.about ? <span>It comes with their own chats only.</span> : null}
    </label>
  );
}
