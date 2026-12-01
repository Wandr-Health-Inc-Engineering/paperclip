import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { tethrApi, tethrKeys, type TethrBrainSettingsPatch, type TethrKeyUsage, type TethrLoginView, type TethrUsageView, type TethrUsageWindow } from "@/api/tethr";
import { CopyLine } from "@/components/tethr/CopyLine";
import { MonoTag, StatusDot, formatRelative } from "@/components/tethr/primitives";
import { holdLine, keyLine, keyPercent, loginLine, loginTone, mainWindows, meterTone, meterWidth, meterWords, stillOut } from "@/lib/tethr-limits";
import { bucketAmount, bucketDetail } from "@/lib/tethr-model-choice";
import { macSignInLine } from "@/lib/tethr-own-folder";
import { cn } from "@/lib/utils";
import { Segmented } from "../setup/controls";
import { OwnFolderSection } from "./OwnFolderSection";

// Integrations → Logins and usage (phase 32): the Claude logins tethr can
// think on (this computer's, and each person's own in its own folder), how much of
// each one's session and week is used, the company's own API key with this
// month against its limit, and what happens when one runs out.
//
// A member sees their own login and the company key's totals; an admin sees
// and changes everything. tethr never takes a password: adding a login shows
// the one command to run in a terminal.

const FIVE_MINUTES = 5 * 60_000;
/** While a login's limits are being read (the server asks Claude, which takes a few seconds). */
const READING_POLL_MS = 6_000;
const GHOST = "tethr-btn tethr-btn-ghost tethr-touch-sized h-7 px-3 text-[12px]";
const GLASS = "tethr-btn tethr-btn-glass tethr-touch-sized h-7 px-3 text-[12px]";
const PRIMARY = "tethr-btn tethr-btn-primary h-8 px-4 text-[12.5px]";

function useUsage(companyId: string) {
  return useQuery({
    queryKey: tethrKeys.usage(companyId),
    queryFn: () => tethrApi.usage(companyId),
    // While a login's limits or tethr's own connectors are being read (the server asks Claude), ask again soon.
    refetchInterval: (query) => (query.state.data?.logins.some((l) => l.usage.pending || l.ownFolder?.connectors.pending) ? READING_POLL_MS : FIVE_MINUTES),
  });
}

/** Refresh everything that shows a login or a limit. */
function useRefresh(companyId: string) {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: tethrKeys.usage(companyId) });
    void queryClient.invalidateQueries({ queryKey: tethrKeys.usageHold(companyId) });
    void queryClient.invalidateQueries({ queryKey: tethrKeys.setup(companyId) });
  };
}

/** A login tethr just forgot: its sign-out command stays on screen until the person is done with it. */
interface Forgotten {
  id: string;
  label: string;
  signOut: string;
}

export function AccountsCard({ companyId }: { companyId: string }) {
  const { data, isError, dataUpdatedAt } = useUsage(companyId);
  const refresh = useRefresh(companyId);
  const save = useMutation({ mutationFn: (patch: TethrBrainSettingsPatch) => tethrApi.updateBrainSettings(companyId, patch), onSettled: refresh });
  const [forgotten, setForgotten] = useState<Forgotten[]>([]);
  const panel = useRef<HTMLDivElement>(null);
  if (!data) {
    return isError ? <p className="px-1 text-[12px] text-[var(--tethr-bad)]">Claude logins and usage couldn't be read. The page tries again on its own.</p> : null;
  }
  const gone = new Set(forgotten.map((f) => f.id));
  const dismiss = (id: string, next: HTMLElement | null) => {
    setForgotten((all) => all.filter((f) => f.id !== id));
    (next ?? panel.current)?.focus();
  };
  return (
    <section className="space-y-2">
      <div className="px-1">
        <MonoTag>{data.admin ? "logins and usage" : "your claude login"}</MonoTag>
      </div>
      <p className="px-1 text-[12px] leading-snug tethr-text-3">{intro(data)}</p>
      {isError ? <p className="px-1 text-[12px] text-[var(--tethr-bad)]">Couldn't refresh just now. This is what was read {formatRelative(new Date(dataUpdatedAt))}.</p> : null}
      <div ref={panel} tabIndex={-1} className="tethr-panel divide-y divide-[var(--tethr-rim)] overflow-hidden outline-none">
        {data.logins
          .filter((login) => !gone.has(login.id))
          .map((login) => (
            <LoginRow key={login.id} login={login} companyId={companyId} admin={data.admin} onForgotten={(signOut) => setForgotten((all) => [...all, { id: login.id, label: login.label, signOut }])} />
          ))}
        {forgotten.map((f) => (
          <ForgottenNotice key={f.id} login={f} onDone={(next) => dismiss(f.id, next)} />
        ))}
        <AddLogin companyId={companyId} admin={data.admin} hasOwn={data.logins.some((l) => l.mine && !l.mac)} />
        <KeyRow usage={data.key} admin={data.admin} onSave={(patch) => save.mutate(patch)} />
        {data.admin ? (
          <div className="flex flex-wrap items-center gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-[13.5px]">When one runs out</p>
              <p className="mt-0.5 text-[12px] leading-snug text-muted-foreground">
                Ask me shows a card with what ran out and a button to switch. Switch to the next sends the message again by itself on the next login or the company key that person may use.
              </p>
            </div>
            <Segmented
              value={data.onLimit}
              onChange={(onLimit) => save.mutate({ onLimit })}
              options={[
                { value: "ask", label: "Ask me" },
                { value: "switch", label: "Switch to the next" },
              ]}
            />
          </div>
        ) : null}
        {data.byJob?.length ? (
          <div className="space-y-2 px-4 py-3">
            <p className="text-[13.5px]">This week by job</p>
            <ul className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
              {data.byJob.map((bucket) => (
                <li key={bucket.key} className="flex items-baseline justify-between gap-2">
                  <span className="min-w-0">
                    <span className="block truncate text-[12.5px]">{bucket.label}</span>
                    <span className="block truncate text-[11px] tethr-text-3">{bucketDetail(bucket)}</span>
                  </span>
                  <span className="shrink-0 font-mono text-[12px] tabular-nums">{bucketAmount(bucket)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
      {save.error ? <p className="px-1 text-[12px] text-[var(--tethr-bad)]">That didn't save. Try again.</p> : null}
    </section>
  );
}

function intro(data: TethrUsageView): string {
  if (!data.admin) return "Your own Claude sign-in, in its own folder on the computer tethr runs on. Your chats run on it, with your own limits. tethr never sees your password.";
  const alone = data.logins.length === 1 && !data.key.set;
  return alone
    ? "Everything runs on this computer's Claude login for now, everyone's chats included. Add a login for each person, or a company key for the company's own work, and each kind of work can run where you put it (\"Where tethr thinks\", below)."
    : "What tethr thinks on: each person's own Claude login for their chats, and the company key for the work you move onto it (\"Where tethr thinks\", below).";
}

/** Where a dismissed notice sends the keyboard: the first control after it (the next login, Add a login). */
const FOCUSABLE = "button:not([disabled]), a[href], input:not([disabled]), select:not([disabled])";

/**
 * What a forgotten login leaves behind: the command that signs its folder out.
 * It takes the keyboard when it appears (the row it replaces is gone), and stays
 * through refreshes until Done.
 */
function ForgottenNotice({ login, onDone }: { login: Forgotten; onDone: (next: HTMLElement | null) => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);
  const done = () => {
    let next = box.current?.nextElementSibling ?? null;
    while (next && !next.querySelector(FOCUSABLE)) next = next.nextElementSibling;
    onDone(next?.querySelector<HTMLElement>(FOCUSABLE) ?? null);
  };
  return (
    <div ref={box} tabIndex={-1} role="status" className="space-y-2 px-4 py-3.5 outline-none">
      <p className="text-[13px]">tethr forgot {login.label}. Its folder is still signed in on this computer. To sign it out, run:</p>
      <CopyLine text={login.signOut} />
      <button type="button" onClick={done} className={GHOST}>
        Done
      </button>
    </div>
  );
}

function LoginRow({ login, companyId, admin, onForgotten }: { login: TethrLoginView; companyId: string; admin: boolean; onForgotten: (signOut: string) => void }) {
  const refresh = useRefresh(companyId);
  const [confirming, setConfirming] = useState(false);
  const check = useMutation({ mutationFn: () => tethrApi.checkLogin(companyId, login.id), onSettled: refresh });
  const forget = useMutation({
    mutationFn: () => tethrApi.removeLogin(companyId, login.id),
    onSuccess: (gone) => onForgotten(gone.signOut),
    onSettled: refresh,
  });
  const signedOut = login.status ? !login.status.signedIn : false;
  const holds = login.holds.filter((h) => stillOut(h.until));
  const windows = mainWindows(login.usage.windows);
  return (
    <div className="space-y-2.5 px-4 py-3.5">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 text-[14px] font-medium">
            <StatusDot tone={loginTone(login)} />
            <span className="min-w-0 truncate">{login.label}</span>
            {login.mine ? <span className="tethr-eyebrow text-[10px]">yours</span> : null}
          </p>
          <p className="mt-0.5 text-[12px] leading-snug text-muted-foreground [overflow-wrap:anywhere]">{loginLine(login)}</p>
          {login.mac && login.ownFolder ? <p className="mt-0.5 text-[12px] leading-snug text-muted-foreground">{macSignInLine(login.ownFolder)}</p> : null}
          {admin && (login.owner || login.usedFor.length) ? (
            <p className="mt-0.5 text-[12px] leading-snug tethr-text-3 [overflow-wrap:anywhere]">
              {login.owner && !login.mine ? `${login.owner.name}'s. ` : ""}
              {login.usedFor.length ? `Runs ${login.usedFor.join(", ")}.` : "Nothing runs on it yet."}
            </p>
          ) : null}
        </div>
        {login.canManage ? (
          <div className="flex shrink-0 items-center gap-1.5">
            <button type="button" onClick={() => check.mutate()} disabled={check.isPending} className={GLASS}>
              {check.isPending ? "Checking…" : "Check"}
            </button>
            {!login.mac ? (
              confirming ? (
                <>
                  <button type="button" onClick={() => forget.mutate()} disabled={forget.isPending} className={cn(GHOST, "tethr-btn-danger")}>
                    Forget it
                  </button>
                  <button type="button" onClick={() => setConfirming(false)} className={GHOST}>
                    Keep
                  </button>
                </>
              ) : (
                <button type="button" onClick={() => setConfirming(true)} className={GHOST}>
                  {login.mine ? "Unlink" : "Forget"}
                </button>
              )
            ) : null}
          </div>
        ) : null}
      </div>
      {holds.map((hold) => (
        <p key={`${hold.kind}-${hold.model ?? ""}`} className="flex items-center gap-2 text-[12.5px]">
          <StatusDot tone="warn" />
          {holdLine(hold)}
        </p>
      ))}
      {windows.length ? (
        <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
          {windows.map((window) => (
            <UsageMeter key={window.label} window={window} />
          ))}
        </div>
      ) : login.usage.pending ? (
        <p className="text-[12px] tethr-text-3">Reading its limits…</p>
      ) : login.usage.error ? (
        <p className="text-[12px] tethr-text-3">Its limits couldn't be read just now.</p>
      ) : null}
      {signedOut && login.canManage ? (
        <div className="space-y-1.5">
          <p className="text-[12.5px] text-muted-foreground">To sign it in, run this in a terminal on the computer tethr runs on, then press Check:</p>
          <CopyLine text={login.command} />
        </div>
      ) : null}
      {check.error || forget.error ? <p className="text-[12px] text-[var(--tethr-bad)]">That didn't work. Try again.</p> : null}
      {login.mac && login.ownFolder && login.canManage ? <OwnFolderSection companyId={companyId} view={login.ownFolder} /> : null}
    </div>
  );
}

/** One limit as a thin meter: its name, how full it is and when it resets. */
export function UsageMeter({ window }: { window: TethrUsageWindow }) {
  const tone = meterTone(window.usedPercent);
  return (
    <div className="min-w-0 space-y-1">
      <p className="flex items-baseline justify-between gap-2 text-[12px]">
        <span>{window.label}</span>
        <span className="truncate tethr-text-3">{meterWords(window)}</span>
      </p>
      <div className="tethr-meter" role="meter" aria-label={`${window.label} limit`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={meterWidth(window.usedPercent)}>
        <span className={tone === "bad" ? "tethr-ring-bad" : tone === "warn" ? "tethr-ring-warn" : undefined} style={{ width: `${meterWidth(window.usedPercent)}%` }} />
      </div>
    </div>
  );
}

const MINE = "mine";
const COMPANY = "company";

/** "Add a login": a name, then the command with Copy, then Check. */
function AddLogin({ companyId, admin, hasOwn }: { companyId: string; admin: boolean; hasOwn: boolean }) {
  const refresh = useRefresh(companyId);
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  // Whose it is: the admin's own (left out), a person on the team, or the company's (nobody).
  const [whose, setWhose] = useState<string>(MINE);
  const people = useQuery({ queryKey: tethrKeys.people(companyId), queryFn: () => tethrApi.people(companyId), enabled: admin && open });
  const add = useMutation({
    mutationFn: () => tethrApi.addLogin(companyId, { label: label.trim(), ...(admin && whose !== MINE ? { memberId: whose === COMPANY ? null : whose } : {}) }),
    onSuccess: refresh,
  });
  const check = useMutation({ mutationFn: (loginId: string) => tethrApi.checkLogin(companyId, loginId), onSettled: refresh });
  const added = add.data;
  const signedIn = check.data?.login.status?.signedIn === true;
  // A member has one login of their own; an admin can add one for the company too.
  if (!admin && hasOwn && !added) return null;
  if (!open) {
    return (
      <div className="px-4 py-3">
        <button type="button" onClick={() => setOpen(true)} className={GLASS}>
          {admin ? "Add a login" : "Link your Claude login"}
        </button>
      </div>
    );
  }
  if (added) {
    return (
      <div className="space-y-2 px-4 py-3.5">
        <p className="text-[13px]">
          <span className="font-medium">{added.login.label}</span> has its folder. Sign it in: run this in a terminal on the computer tethr runs on, pick the account in the browser, then press Check.
        </p>
        <CopyLine text={added.command} />
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => check.mutate(added.login.id)} disabled={check.isPending} className={PRIMARY}>
            {check.isPending ? "Checking…" : "Check"}
          </button>
          {check.data && !check.isPending ? (
            <span className="flex items-center gap-2 text-[12.5px]">
              <StatusDot tone={signedIn ? "ok" : "warn"} />
              {signedIn ? "Signed in. Reconnect its connectors at claude.ai if this is a new account." : (check.data.login.status?.error ?? "Not signed in yet.")}
            </span>
          ) : null}
        </div>
      </div>
    );
  }
  return (
    <form
      className="space-y-2.5 px-4 py-3.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (label.trim()) add.mutate();
      }}
    >
      <label className="block space-y-1 text-[12.5px]">
        <span>A name for it</span>
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          maxLength={40}
          placeholder={admin ? "Team, or a person's first name" : "Your first name"}
          className="tethr-inset block h-9 w-full bg-transparent px-3 text-[13px] outline-none"
        />
      </label>
      {admin ? (
        <label className="block space-y-1 text-[12.5px]">
          <span>Whose it is</span>
          <select value={whose} onChange={(e) => setWhose(e.target.value)} className="tethr-inset block h-9 w-full bg-transparent px-3 text-[13px] outline-none" aria-label="Whose login it is">
            <option value={MINE}>Mine</option>
            {(people.data?.people ?? [])
              .filter((p) => p.status === "active")
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            <option value={COMPANY}>The company's (nobody's chats run on it; company work can)</option>
          </select>
          <span className="block text-[12px] leading-snug text-muted-foreground">A person's own chats run on their login. They sign it in themselves, at the computer tethr runs on.</span>
        </label>
      ) : null}
      <div className="flex items-center gap-2">
        <button type="submit" disabled={!label.trim() || add.isPending} className={PRIMARY}>
          Make its folder
        </button>
        <button type="button" onClick={() => setOpen(false)} className={GHOST}>
          Cancel
        </button>
      </div>
      {add.error ? <p className="text-[12px] text-[var(--tethr-bad)]">{add.error instanceof Error ? add.error.message : "That didn't work. Try again."}</p> : null}
    </form>
  );
}

function KeyRow({ usage, admin, onSave }: { usage: TethrKeyUsage; admin: boolean; onSave: (patch: TethrBrainSettingsPatch) => void }) {
  const percent = keyPercent(usage);
  return (
    <div className="space-y-2.5 px-4 py-3.5">
      <div>
        <p className="flex items-center gap-2 text-[14px] font-medium">
          <StatusDot tone={!usage.set ? "idle" : percent >= 100 ? "bad" : percent >= 80 ? "warn" : "ok"} />
          The company key
        </p>
        <p className="mt-0.5 text-[12px] leading-snug text-muted-foreground">
          {usage.set
            ? "The company's own Anthropic API key. Turns on it are billed for real and count against tethr's budgets."
            : admin
              ? "Not set. Add TETHR_COMPANY_API_KEY on the Environment page to run the company's work on the company key."
              : "Not set."}
        </p>
      </div>
      {usage.set ? (
        <div className="space-y-1">
          <p className="flex items-baseline justify-between gap-2 text-[12px]">
            <span>{keyLine(usage)}</span>
            {usage.mineUsd > 0 ? <span className="tethr-text-3">your chats: ${usage.mineUsd.toFixed(2)} of ${usage.personCapUsd}</span> : null}
          </p>
          <div className="tethr-meter" role="meter" aria-label="The company key's month" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <span className={percent >= 100 ? "tethr-ring-bad" : percent >= 80 ? "tethr-ring-warn" : undefined} style={{ width: `${percent}%` }} />
          </div>
        </div>
      ) : null}
      {admin ? (
        <div className="space-y-2">
          <DollarField label="Monthly limit" hint="Turns on the key stop here until next month." value={usage.limitUsd} onSave={(keyMonthlyLimitUsd) => onSave({ keyMonthlyLimitUsd })} />
          <label className="flex items-start gap-2 text-[12.5px]">
            <input type="checkbox" data-slot="toggle" checked={usage.forChats} onChange={(e) => onSave({ keyForChats: e.target.checked })} className="mt-0.5 h-3.5 w-3.5" />
            <span>
              People's chats may fall back to it
              <span className="block text-[12px] leading-snug text-muted-foreground">When someone has no login of their own, or theirs is out. Personal connectors don't load on the key.</span>
            </span>
          </label>
          {usage.forChats ? <DollarField label="Each person's share" hint="What one person's chats may cost on the key a month." value={usage.personCapUsd} onSave={(personMonthlyCapUsd) => onSave({ personMonthlyCapUsd })} /> : null}
        </div>
      ) : null}
    </div>
  );
}

/** A whole-dollar amount, saved when the field is left. */
function DollarField({ label, hint, value, onSave }: { label: string; hint: string; value: number; onSave: (usd: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const usd = Math.round(Number(text.replace(/[$,\s]/g, "")));
    if (Number.isFinite(usd) && usd >= 1 && usd !== value) onSave(usd);
    else setText(String(value));
  };
  return (
    <label className="flex items-center gap-3 text-[12.5px]">
      <span className="min-w-0 flex-1">
        {label}
        <span className="block text-[12px] leading-snug text-muted-foreground">{hint}</span>
      </span>
      <span className="tethr-inset flex h-8 shrink-0 items-center px-2.5">
        <span className="tethr-text-3">$</span>
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          inputMode="numeric"
          aria-label={label}
          className="w-16 bg-transparent text-right text-[13px] text-foreground outline-none"
        />
      </span>
      <span className="w-14 shrink-0 tethr-text-3">a month</span>
    </label>
  );
}
