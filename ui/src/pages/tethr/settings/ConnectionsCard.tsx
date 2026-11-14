import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { MonoTag } from "@/components/tethr/primitives";
import { tethrApi, tethrKeys, type TethrConnectionLogin, type TethrIntegrations } from "@/api/tethr";
import { groupConnectors, lentWords } from "@/lib/tethr-own-chats";
import { cn } from "@/lib/utils";

// Whose each connection is (phase 33), on the Integrations page. The company's
// own (tethr's tools, what it reaches with a company key) are open to everyone's
// work. A connector from your Claude login is yours: only your own chats use it,
// and an agent only after you lend it by name, here. Admins also see, by name
// only, what each person has connected. A member lends their own, so this card
// sits outside the admin-only settings.

function LendRow({ companyId, label, login, usedBy }: { companyId: string; label: string; login: TethrConnectionLogin; usedBy: string[] }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const lend = useMutation({
    mutationFn: (input: { agentTag: string; lent: boolean }) => tethrApi.lendConnection(companyId, label, { ...input, loginId: login.loginId }),
    onMutate: () => setError(null),
    onError: (e) => setError(e instanceof Error ? e.message : "That didn't save."),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: tethrKeys.integrations(companyId) });
      void queryClient.invalidateQueries({ queryKey: tethrKeys.team(companyId) });
    },
  });
  // Every agent that has it as a tool, and any it is still lent to.
  const agents = [...new Set([...usedBy, ...login.lentTo])].sort();
  return (
    <li className="space-y-1.5 px-4 py-3">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-[13.5px] font-medium">{label}</span>
        <span className="text-[11.5px] tethr-text-3">{login.login}</span>
      </div>
      {agents.length ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[12px] text-muted-foreground">Lend to:</span>
          {agents.map((tag) => {
            const lent = login.lentTo.includes(tag);
            return (
              <button
                key={tag}
                type="button"
                aria-pressed={lent}
                disabled={lend.isPending}
                title={lent ? `${tag} may use your ${label}. Press to take it back.` : `Let ${tag} use your ${label}.`}
                onClick={() => lend.mutate({ agentTag: tag, lent: !lent })}
                className={cn("tethr-btn h-7 px-3 font-mono text-[11.5px]", lent ? "tethr-btn-primary" : "tethr-btn-glass")}
              >
                {tag}
              </button>
            );
          })}
        </div>
      ) : (
        <p className="text-[12px] tethr-text-3">No agent has it as a tool, so there is nobody to lend it to. Only your own chats use it.</p>
      )}
      {error ? <p className="text-[12px] text-[var(--tethr-bad)]">{error}</p> : null}
    </li>
  );
}

export function ConnectionsCard({ companyId, integrations }: { companyId: string; integrations: TethrIntegrations }) {
  const groups = groupConnectors(integrations.connectors);
  // A server that doesn't say whose connections are (an older one) has nothing for this card to show.
  if (!integrations.connectors.some((c) => c.provider)) return null;
  const yours = groups.yours.flatMap((c) => (c.logins ?? []).filter((l) => l.mine).map((login) => ({ connector: c, login })));
  const people = integrations.people ?? [];
  return (
    <section className="space-y-2">
      <div className="px-1">
        <MonoTag>whose connections</MonoTag>
      </div>
      <p className="px-1 text-[12px] leading-snug tethr-text-3">
        The company's connections are open to everyone's work with tethr. A connector from your own Claude login is yours: only your own chats use it, and an agent only after you lend it by name.
      </p>
      <div className="tethr-panel divide-y divide-[var(--tethr-rim)] overflow-hidden">
        <div className="space-y-1 px-4 py-3">
          <p className="tethr-eyebrow text-[10px]">company</p>
          <p className="text-[13px] leading-relaxed">
            {groups.company.length ? groups.company.map((c) => (c.viaCompanyKey ? `${c.label} (the company's own key)` : c.label)).join(" · ") : "None yet."}
          </p>
        </div>
        <div>
          <p className="tethr-eyebrow px-4 pt-3 text-[10px]">yours</p>
          {yours.length ? (
            <ul className="divide-y divide-[var(--tethr-rim)]">
              {yours.map(({ connector, login }) => (
                <LendRow key={`${connector.label}:${login.loginId}`} companyId={companyId} label={connector.label} login={login} usedBy={connector.usedBy ?? []} />
              ))}
            </ul>
          ) : (
            <p className="px-4 pb-3 pt-1 text-[12.5px] text-muted-foreground">Nothing from a Claude login of yours yet. Link your login above; what you connect in Claude shows here once a chat of yours uses it.</p>
          )}
        </div>
        {people.length ? (
          <div className="space-y-1 px-4 py-3">
            <p className="tethr-eyebrow text-[10px]">other people's</p>
            <ul className="space-y-1">
              {people.map((p) => (
                <li key={`${p.memberId}:${p.login}`} className="text-[12.5px] leading-relaxed">
                  <span className="font-medium">{p.name ?? "Someone on the team"}</span> <span className="tethr-text-3">({p.login})</span>: {p.connections.join(", ")}
                  {lentLine(integrations, p.login)}
                </li>
              ))}
            </ul>
            <p className="text-[11.5px] tethr-text-3">Names only. What is in them is theirs.</p>
          </div>
        ) : null}
      </div>
    </section>
  );
}

/** ". Lent to @ads" for another person's login, from what the connectors say. */
function lentLine(integrations: TethrIntegrations, loginLabel: string): string {
  const tags = integrations.connectors.flatMap((c) => (c.logins ?? []).filter((l) => l.login === loginLabel && !l.mine).flatMap((l) => l.lentTo));
  const words = lentWords([...new Set(tags)].sort());
  return words ? `. ${words}.` : "";
}
