import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { UserPlus } from "lucide-react";
import { tethrApi, tethrKeys, type TethrMember, type TethrUnplacedUser } from "@/api/tethr";
import { useMe } from "@/components/tethr/useMe";
import { ErrorLine } from "../setup/controls";
import { PersonSheet, useRefreshPeople } from "./person-sheet";

// Phase 31: people who can sign in to this company and aren't anyone on the team
// yet. Until an admin places them they only read. Placing ties the sign-in to a
// person: someone already on the team who has no sign-in, or a new person.
// Shown to admins only, and only where people sign in (never on a single-user
// local install).

/** People on the team an admin could tie a sign-in to: those with none yet. */
export function linkable(people: TethrMember[]): TethrMember[] {
  return people.filter((p) => !p.signInLinked);
}

function UnplacedRow({ companyId, user, people, onAdd }: { companyId: string; user: TethrUnplacedUser; people: TethrMember[]; onAdd: () => void }) {
  const refresh = useRefreshPeople(companyId);
  const [memberId, setMemberId] = useState("");
  const link = useMutation({ mutationFn: () => tethrApi.linkSignIn(companyId, memberId, user.userId), onSuccess: refresh });
  const options = linkable(people);
  return (
    <li className="flex flex-col gap-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13.5px] font-medium">{user.name}</span>
          <span className="block truncate text-[12px] tethr-text-3">
            {user.email}
            {user.viewer ? " · read-only access" : ""}
          </span>
        </span>
        {options.length ? (
          <span className="flex items-center gap-1.5">
            <select
              aria-label={`Who ${user.name} is on the team`}
              value={memberId}
              onChange={(e) => setMemberId(e.target.value)}
              className="tethr-field h-9 max-w-[11rem] rounded-[10px] px-2.5 text-[12.5px]"
            >
              <option value="">This is…</option>
              {options.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <button type="button" disabled={!memberId || link.isPending} onClick={() => link.mutate()} className="tethr-btn tethr-btn-glass h-9 px-3.5 text-[12.5px]">
              {link.isPending ? "Linking…" : "Link"}
            </button>
          </span>
        ) : null}
        <button type="button" onClick={onAdd} className="tethr-btn tethr-btn-ghost h-9 px-3.5 text-[12.5px]">
          <UserPlus className="h-3.5 w-3.5" />
          Add to the team
        </button>
      </div>
      <ErrorLine error={link.error} />
    </li>
  );
}

export function UnplacedSignIns({ companyId }: { companyId: string }) {
  const me = useMe(companyId);
  const admin = !!me?.rights.people && !me.local;
  const { data } = useQuery({ queryKey: tethrKeys.people(companyId), queryFn: () => tethrApi.people(companyId), enabled: admin });
  const [adding, setAdding] = useState<TethrUnplacedUser | null>(null);
  const unplaced = data?.unplaced ?? [];
  if (!admin || !unplaced.length) return null;
  return (
    <section className="space-y-2" aria-label="Signed in, not on the team yet">
      <div className="px-1">
        <h2 className="tethr-eyebrow">Signed in, not on the team yet</h2>
        <p className="mt-1 text-[12.5px] leading-snug text-muted-foreground">They can read tethr and nothing more until you say who they are. A name is never enough: link each sign-in yourself.</p>
      </div>
      <ul className="tethr-panel divide-y divide-[var(--tethr-rim)] overflow-hidden">
        {unplaced.map((user) => (
          <UnplacedRow key={user.userId} companyId={companyId} user={user} people={data?.people ?? []} onAdd={() => setAdding(user)} />
        ))}
      </ul>
      {adding ? <PersonSheet companyId={companyId} member={null} signIn={adding} onClose={() => setAdding(null)} /> : null}
    </section>
  );
}
