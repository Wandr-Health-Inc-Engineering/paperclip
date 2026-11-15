import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowRightLeft, Hourglass, LogIn } from "lucide-react";
import type { TethrRunLimit, TethrRunMeta, TethrRunSignIn } from "@paperclipai/shared";
import { tethrApi, tethrKeys } from "@/api/tethr";
import { CopyLine } from "@/components/tethr/CopyLine";
import { StatusDot } from "@/components/tethr/primitives";
import { useMe } from "@/components/tethr/useMe";
import { limitBody, limitButtons, limitHeading, mayRetry, SENT_AGAIN_LINE, signInBody, signInCommand, signInHeading, stillOut, switchedLine, type LimitButton } from "@/lib/tethr-limits";
import { Link } from "../../../lib/router";

// Phase 32: what a chat shows when a turn ran into a usage limit or has no
// working sign-in, in the look of the decision cards. Never raw error text:
// what ran out, until when, and the buttons the person looking may use.

const CARD = "tethr-glass flex max-w-[var(--tethr-card-max,42rem)] flex-col gap-2.5 p-4 outline-none";
/** A wait is checked again at least once a day (a browser timer can't wait a month). */
const LONGEST_WAIT_MS = 24 * 60 * 60_000;
const PRIMARY = "tethr-btn tethr-btn-primary h-8 px-4 text-[12.5px]";
const GLASS = "tethr-btn tethr-btn-glass h-8 px-3.5 text-[12.5px]";

interface CardProps {
  companyId: string;
  runId: string;
  threadId: string;
  /** The run's record: who sent the message. */
  meta: TethrRunMeta;
  /** The chat is an agent's own (its model is the agent's setting). */
  agentChat: boolean;
  /** The newest turn in its chat: older cards are a record, with no buttons. */
  newest: boolean;
}

/** Sends the message again (once: the server refuses a second time) and refreshes the chat it is in. */
function useRetry(companyId: string, runId: string, threadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (key: LimitButton["key"]) => (key === "now" ? tethrApi.tryTurnNow(companyId, runId) : tethrApi.retryTurn(companyId, runId, key === "lighter")),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: tethrKeys.chatRuns(companyId, threadId) });
      void queryClient.invalidateQueries({ queryKey: tethrKeys.chatModelChoice(companyId, threadId) });
    },
  });
}

/** Draws the card again when its reset time comes, so an open card never still says "out" after it. */
function useRedrawAt(until: string) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const wait = Date.parse(until) - Date.now();
    if (!(wait > 0)) return;
    const timer = window.setTimeout(() => setTick((n) => n + 1), Math.min(wait + 250, LONGEST_WAIT_MS));
    return () => window.clearTimeout(timer);
  }, [until, tick]);
}

/** A tap that sends the message again takes the card's buttons away: the keyboard moves to the card, which says it was sent. */
function useFocusAfterSend() {
  const card = useRef<HTMLDivElement>(null);
  return { card, onSent: () => card.current?.focus() };
}

/** A turn that ran into a usage limit: what ran out, until when, and what to do. */
export function LimitCard({ limit, ...card }: CardProps & { limit: TethrRunLimit }) {
  const me = useMe(card.companyId);
  const retry = useRetry(card.companyId, card.runId, card.threadId);
  const focus = useFocusAfterSend();
  useRedrawAt(limit.until);
  const sent = !!card.meta.sentAgain || retry.isSuccess;
  const buttons = card.newest && !sent ? limitButtons(limit, { mayRetry: mayRetry(me, card.meta), agentChat: card.agentChat }) : [];
  return (
    <div ref={focus.card} tabIndex={-1} className={CARD} role="status">
      <span className="tethr-eyebrow inline-flex items-center gap-1.5">
        <Hourglass className="h-3 w-3" />
        usage limit
      </span>
      <p className="flex items-start gap-2 text-[14.5px] font-medium leading-snug [overflow-wrap:anywhere]">
        <StatusDot tone={stillOut(limit.until) ? "warn" : "ok"} className="mt-[0.55em]" />
        {limitHeading(limit)}
      </p>
      <p className="text-[13px] leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">{limitBody(limit)}</p>
      {buttons.length ? (
        <div className="mt-1 flex flex-wrap items-center gap-2">
          {buttons.map((button, i) => (
            <RetryButton key={button.key} button={button} primary={i === 0} pending={retry.isPending} onPress={() => retry.mutate(button.key, { onSuccess: focus.onSent })} />
          ))}
        </div>
      ) : null}
      {sent ? <p className="text-[12px] tethr-text-3">{SENT_AGAIN_LINE}</p> : null}
      {retry.error ? <p className="text-[12px] text-[var(--tethr-bad)]">{retry.error instanceof Error ? retry.error.message : "That didn't start. Try again."}</p> : null}
    </div>
  );
}

function RetryButton({ button, primary, pending, onPress }: { button: LimitButton; primary: boolean; pending: boolean; onPress: () => void }) {
  return (
    <button type="button" onClick={onPress} disabled={pending} className={primary ? PRIMARY : GLASS}>
      {button.label}
    </button>
  );
}

/** A turn with no working sign-in: which login, the command that fixes it, and Check. */
export function SignInCard({ signIn, ...card }: CardProps & { signIn: TethrRunSignIn }) {
  const queryClient = useQueryClient();
  const me = useMe(card.companyId);
  const retry = useRetry(card.companyId, card.runId, card.threadId);
  const command = signInCommand(signIn);
  const check = useMutation({
    mutationFn: () => tethrApi.checkLogin(card.companyId, signIn.loginId!),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: tethrKeys.usage(card.companyId) }),
  });
  const focus = useFocusAfterSend();
  const signedIn = check.data?.login.status?.signedIn === true;
  const sent = !!card.meta.sentAgain || retry.isSuccess;
  const canAct = card.newest && !sent && mayRetry(me, card.meta);
  return (
    <div ref={focus.card} tabIndex={-1} className={CARD} role="status">
      <span className="tethr-eyebrow inline-flex items-center gap-1.5">
        <LogIn className="h-3 w-3" />
        sign-in
      </span>
      <p className="flex items-start gap-2 text-[14.5px] font-medium leading-snug [overflow-wrap:anywhere]">
        <StatusDot tone={signedIn ? "ok" : "bad"} className="mt-[0.55em]" />
        {signInHeading(signIn)}
      </p>
      <p className="text-[13px] leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">{signInBody(signIn)}</p>
      {command ? <CopyLine text={command} /> : null}
      {canAct ? (
        <div className="mt-1 flex flex-wrap items-center gap-2">
          {signIn.reason === "needs_sign_in" && signIn.loginId ? (
            <button type="button" onClick={() => check.mutate()} disabled={check.isPending} className={signedIn ? GLASS : PRIMARY}>
              {check.isPending ? "Checking…" : "Check"}
            </button>
          ) : null}
          {signIn.reason !== "no_brain" ? (
            <button type="button" onClick={() => retry.mutate("again", { onSuccess: focus.onSent })} disabled={retry.isPending} className={signedIn ? PRIMARY : GLASS}>
              Send again
            </button>
          ) : null}
          <Link to="/tethr-settings" className={GLASS}>
            Accounts and usage
          </Link>
        </div>
      ) : null}
      {sent ? <p className="text-[12px] tethr-text-3">{SENT_AGAIN_LINE}</p> : null}
      {check.data && !check.isPending ? (
        <p className="text-[12px] tethr-text-3">{signedIn ? "Signed in. Send the message again." : (check.data.login.status?.error ?? "Still not signed in. Run the command, then check again.")}</p>
      ) : null}
      {check.error || retry.error ? <p className="text-[12px] text-[var(--tethr-bad)]">That didn't work. Try again.</p> : null}
    </div>
  );
}

/** Above an answer that ran on another brain: what it switched to, and why. */
export function SwitchedLine({ meta }: { meta: Pick<TethrRunMeta, "brain" | "switchedFrom"> }) {
  const line = switchedLine(meta);
  if (!line) return null;
  return (
    <p className="flex items-center gap-1.5 text-[12px] tethr-text-3">
      <ArrowRightLeft className="h-3 w-3 shrink-0" />
      <span className="min-w-0 [overflow-wrap:anywhere]">{line}</span>
    </p>
  );
}
