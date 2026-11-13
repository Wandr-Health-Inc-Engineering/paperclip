import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { UserRound, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { ChoiceChip } from "@/components/tethr/Chip";
import { tethrApi, tethrKeys, type TethrMember, type TethrPersonInput, type TethrUnplacedUser } from "@/api/tethr";
import { useMe } from "@/components/tethr/useMe";
import { lacksRight, onlyLine } from "@/lib/tethr-rights";
import { ErrorLine, Field, Toggle } from "../setup/controls";

// Someone on the leadership (the Team page's level 1, 2026-11-11, Mark: "add ability to
// change leadership and such"): add them, change their position or Slack ID, make them an
// admin, or take them off. tethr answers to these people, and every agent answers to one
// of them (its cards and questions go there). There's always one admin; the server says
// so in plain words when a change would leave none. Phase 31: only an admin changes people
// (so nobody raises their own role), and the sheet says whether a sign-in is tied to them.

interface Form {
  name: string;
  position: string;
  positionTitle: string;
  email: string;
  slackUserId: string;
  admin: boolean;
}

const formOf = (m: TethrMember | null, signIn?: TethrUnplacedUser | null): Form => ({
  name: m?.name ?? signIn?.name ?? "",
  position: m?.position ?? "",
  positionTitle: m?.position === "other" ? m.title : "",
  email: m?.email ?? signIn?.email ?? "",
  slackUserId: m?.slackUserId ?? "",
  admin: m?.role === "admin",
});

/** Whether a sign-in is tied to this person, in a line. On a single-user install nobody signs in. */
export function signInWords(member: Pick<TethrMember, "signInLinked" | "email">, local: boolean): string {
  if (local) return "Nobody signs in on this install: whoever opens tethr here is the admin.";
  if (member.signInLinked) return "A sign-in is linked: what they do in tethr is recorded under their name.";
  return member.email ? `No sign-in linked yet. It links by itself when they sign in with ${member.email} (an admin's seat is linked by hand).` : "No sign-in linked yet. Add their email, or link their sign-in from the Team page once they've signed in.";
}

/** Refresh what shows the people: the Team page, setup, and agents' "answers to". */
export function useRefreshPeople(companyId: string) {
  const queryClient = useQueryClient();
  return () => {
    for (const key of [tethrKeys.setup(companyId), tethrKeys.team(companyId), tethrKeys.people(companyId), tethrKeys.me(companyId), ["tethr", companyId, "team", "settings"]]) {
      void queryClient.invalidateQueries({ queryKey: key });
    }
  };
}

export function PersonSheet({
  companyId,
  member,
  answering,
  signIn,
  onClose,
}: {
  companyId: string;
  /** null = adding someone new. */
  member: TethrMember | null;
  /** The agents that answer to this person (shown before removing them). */
  answering?: string[];
  /** Adding someone who already signs in: the new person is tied to this sign-in. */
  signIn?: TethrUnplacedUser | null;
  onClose: () => void;
}) {
  const [form, setForm] = useState<Form>(() => formOf(member, signIn));
  const [confirmRemove, setConfirmRemove] = useState(false);
  const refresh = useRefreshPeople(companyId);
  const me = useMe(companyId);
  // Only an admin changes people; anyone else sees the sheet with its controls switched off.
  const readOnly = lacksRight(me, "people");
  const { data } = useQuery({ queryKey: tethrKeys.people(companyId), queryFn: () => tethrApi.people(companyId) });
  // The server's own row says whether a sign-in is linked (the Team page's copy comes from setup).
  const linked = member ? (data?.people.find((p) => p.id === member.id) ?? member) : null;
  const positions = data?.positions ?? [];
  const focus = positions.find((p) => p.key === form.position)?.focus;
  const update = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);

  const body = (): TethrPersonInput => ({
    name: form.name.trim(),
    position: form.position,
    positionTitle: form.position === "other" ? form.positionTitle.trim() : undefined,
    email: form.email.trim() || null,
    slackUserId: form.slackUserId.trim() || null,
    role: form.admin ? "admin" : "member",
    ...(!member && signIn ? { userId: signIn.userId } : {}),
  });
  const save = useMutation({
    mutationFn: () => (member ? tethrApi.updatePerson(companyId, member.id, body()) : tethrApi.addPerson(companyId, body())),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  const remove = useMutation({
    mutationFn: () => tethrApi.removePerson(companyId, member!.id),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  const unlink = useMutation({ mutationFn: () => tethrApi.unlinkSignIn(companyId, member!.id), onSuccess: refresh });
  const ready = !!form.name.trim() && !!form.position && (form.position !== "other" || !!form.positionTitle.trim());
  const title = member ? member.name : "Add someone to the leadership";

  return createPortal(
    <div className="tethr-scrim fixed inset-0 z-[70] flex justify-end" onClick={onClose}>
      <aside
        role="dialog"
        aria-label={title}
        className="tethr-glass-heavy flex h-full w-full max-w-[30rem] flex-col rounded-none sm:rounded-l-[18px]"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-center gap-2.5 border-b border-[var(--tethr-rim)] px-5 py-4">
          <UserRound className="h-4 w-4 text-muted-foreground" />
          <h2 className="min-w-0 flex-1 truncate text-[15px] font-medium tracking-[-0.01em]">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="tethr-btn tethr-btn-ghost tethr-touch-sized h-8 w-8">
            <X className="h-4 w-4" />
          </button>
        </header>

        <form
          className="min-h-0 flex-1 overflow-y-auto px-5 py-5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))]"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !save.isPending && !readOnly) save.mutate();
          }}
        >
          <fieldset disabled={readOnly} className="m-0 min-w-0 space-y-5 border-0 p-0">
          {readOnly ? <p className="tethr-inset px-3 py-2.5 text-[12.5px] leading-relaxed" role="status">{onlyLine("people", "change who is on the team")}</p> : null}
          {signIn && !member ? (
            <p className="tethr-inset px-3 py-2.5 text-[12.5px] leading-relaxed">
              {signIn.name} ({signIn.email}) already signs in. Saving puts them on the team under this sign-in.
            </p>
          ) : null}
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            tethr answers to the leadership, and each agent answers to one of them: its approval cards and questions go to that person.
          </p>
          <Field label="Name">
            <Input aria-label="Name" value={form.name} onChange={(e) => update("name", e.target.value)} placeholder="Full name" className="h-9 text-[13.5px]" autoFocus={!member} />
          </Field>
          <Field label="Position" help={focus ? `tethr helps them with ${focus}.` : "tethr helps each person through their position, and gives them the agents whose work fits it."}>
            <div className="flex flex-wrap gap-1.5">
              {positions.map((p) => (
                <ChoiceChip key={p.key} selected={form.position === p.key} onClick={() => update("position", p.key)}>
                  {p.title}
                </ChoiceChip>
              ))}
            </div>
          </Field>
          {form.position === "other" ? (
            <Field label="Their position, in a few words">
              <Input aria-label="Their position" value={form.positionTitle} onChange={(e) => update("positionTitle", e.target.value)} placeholder="e.g. Head of partnerships" className="h-9 text-[13.5px]" />
            </Field>
          ) : null}
          <Field label="Slack member ID" help="With it, the cards and questions of the agents that answer to them reach them on Slack. Profile → ⋯ → Copy member ID.">
            <Input aria-label="Slack member ID" value={form.slackUserId} onChange={(e) => update("slackUserId", e.target.value)} placeholder="U0123ABCD" className="h-9 font-mono text-[13px]" />
          </Field>
          <Field label="Email" help="Optional.">
            <Input aria-label="Email" type="email" value={form.email} onChange={(e) => update("email", e.target.value)} placeholder="name@company.com" className="h-9 text-[13.5px]" />
          </Field>
          <div className="flex items-start justify-between gap-4">
            <span className="min-w-0">
              <span className="block text-[12.5px] font-medium">Admin</span>
              <span className="block text-[11.5px] tethr-text-3">
                Changes tethr's setup, Integrations and the leadership, and may decide any card. A member uses the chat and decides what belongs to their own agents. There's always at least one admin.
              </span>
            </span>
            <Toggle on={form.admin} onChange={(on) => update("admin", on)} label="Admin" />
          </div>
          {linked ? (
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
              <span className="min-w-0 flex-1">
                <span className="block text-[12.5px] font-medium">Sign-in</span>
                <span className="block text-[11.5px] tethr-text-3">{signInWords(linked, me?.local === true)}</span>
              </span>
              {linked.signInLinked && !me?.local ? (
                <button type="button" onClick={() => unlink.mutate()} disabled={unlink.isPending} className="tethr-btn tethr-btn-ghost h-8 px-3 text-[12.5px]">
                  {unlink.isPending ? "Unlinking…" : "Unlink"}
                </button>
              ) : null}
            </div>
          ) : null}

          <ErrorLine error={save.error ?? remove.error ?? unlink.error} />
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button type="submit" disabled={!ready || save.isPending} className="tethr-btn tethr-btn-primary h-9 px-4 text-[13px]">
              {save.isPending ? "Saving…" : member ? "Save" : "Add"}
            </button>
            <button type="button" onClick={onClose} className="tethr-btn tethr-btn-ghost h-9 px-4 text-[13px]">
              Cancel
            </button>
            {member ? (
              confirmRemove ? (
                <span className="ml-auto flex flex-wrap items-center justify-end gap-2 text-[12.5px]">
                  <span className="text-muted-foreground">
                    {answering?.length ? `Take them off? ${answering.join(", ")} will answer to whoever fits their job.` : "Take them off the leadership?"}
                  </span>
                  <button type="button" onClick={() => remove.mutate()} disabled={remove.isPending} className="tethr-btn tethr-btn-danger h-8 px-3 text-[12.5px]">
                    {remove.isPending ? "Removing…" : "Remove"}
                  </button>
                  <button type="button" onClick={() => setConfirmRemove(false)} className="tethr-btn tethr-btn-ghost h-8 px-3 text-[12.5px]">
                    Keep
                  </button>
                </span>
              ) : (
                <button type="button" onClick={() => setConfirmRemove(true)} className="ml-auto text-[12.5px] tethr-text-3 underline-offset-2 transition-colors hover:text-foreground hover:underline">
                  Remove from the leadership
                </button>
              )
            ) : null}
          </div>
          </fieldset>
        </form>
      </aside>
    </div>,
    document.body,
  );
}
