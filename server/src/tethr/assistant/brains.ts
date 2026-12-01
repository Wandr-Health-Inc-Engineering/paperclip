import { and, asc, eq, gt, gte, isNull, sql } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { companies, tethrRouteRuns } from "@paperclipai/db";
import type { AdapterExecutionResult } from "@paperclipai/adapter-utils";
import { isTethrPersonTurn, tethrLighterModel, type TethrModelChoice, type TethrModelJob, type TethrRunBrain, type TethrRunLimit, type TethrRunMeta } from "@paperclipai/shared";
import { logFailure } from "../best-effort.js";
import * as chats from "../chats.js";
import { firstAdmin } from "../identity.js";
import { getSetup } from "../setup.js";
import { MINUTE } from "../time.js";
import { blankedSecrets, CLAUDE_OAUTH_TOKEN } from "./child-env.js";
import {
  activeHolds,
  claimHoldNotice,
  cliTimeZone,
  holdOn,
  holdUntil,
  isOnlyALimitMessage,
  liftExpiredHolds,
  limitFrom,
  limitMessage,
  limitWords,
  monthKey,
  monthStart,
  nextMonthStart,
  recordHold,
  troubleFrom,
  untilWords,
} from "./limits.js";
import {
  brainFromKey,
  brainKey,
  brainLabel,
  brainSettings,
  brainsWereSetUp,
  COMPANY_KEY_LABEL,
  companyKey,
  getLogin,
  KEY_BRAIN,
  listLogins,
  loginOwner,
  loginsStore,
  MAC_BRAIN,
  MAC_LOGIN_ID,
  MAC_LOGIN_LABEL,
  markBrainsSetUp,
  markSignedOut,
  sameBrain,
  signInCommand,
  type Brain,
  type BrainSettings,
  type CompanyJob,
  type Hold,
  type Login,
} from "./logins.js";
import { isPersonalLabel, lenderOf } from "../connections/loans.js";
import { apiCostUsd } from "../llm/pricing.js";
import { choiceForJob } from "./model-choice.js";

export type { Brain } from "./logins.js";

// Phase 32: which brain a turn runs on, next to its model and effort. A brain is
// a Claude login (this Mac's, or a person's own in its own folder) or the
// company's own API key.
//
// - A person's own chat runs on their own login; else on this Mac's login when
//   it is theirs (the admin of a single-user install); else on the company key
//   when an admin allows chats on it; else it is refused with a plain sentence.
//   A brain that is out (on hold) is passed over for the next one they may use.
// - Company work (agents' tasks, scheduled runs, Sage, idea checks) runs on the
//   brain an admin picked for that kind of work. With nothing picked that is
//   this Mac's login, as before. Work whose brain is out waits; it never moves
//   to another brain by itself.
// - An agent that uses a personal connector can't run on the company key (the
//   claude.ai connectors load only under a sign-in): it stays on this Mac's login.
//
// With no company key and no added login, every turn runs on this Mac's login,
// exactly as before this phase (every person's chat too).
//
// This module stays clear of the turn's stream reader (events.ts) and tethr's
// tools: the learner's study and the team tools import it.

/** The canned provider of a turn that didn't run because its brain was out (like the throttle's). */
export const HOLD_PROVIDER = "hold";

/** The connectors of an agent that load only from a person's Claude account: not tethr's own, and not one the company has its own connection for. */
export function personalConnectors(connectors: string[]): string[] {
  return connectors.filter((label) => isPersonalLabel(label));
}

// ---- deciding ----------------------------------------------------------------------

export interface BrainTurn {
  job: TethrModelJob;
  /** A person wrote this turn's message (as opposed to a turn tethr started). */
  personTurn: boolean;
  /** That person's row on the team, when they have one. */
  senderMemberId: string | null;
  /** The agent whose chat this is. */
  agent: { tag: string; connectors: string[] } | null;
  /** The brain this chat's saved session was made on. */
  sessionBrain: Brain | null;
}

export interface BrainWorld {
  logins: Login[];
  settings: BrainSettings;
  /** A company key is set. */
  keySet: boolean;
  firstAdminId: string | null;
  /** The hold that stops this turn on a brain right now (the key's monthly limit included), or null. */
  holdOf(brain: Brain): Hold | null;
  /** This person's chats used their month's share of the company key. */
  overPersonCap: boolean;
  /** When the company key's month starts over (ISO). */
  monthEnds: string;
  /** Phase 33: the login an agent borrows a personal connection from (connections/loans.ts), if any. */
  lenderOf?(agentTag: string): string | null;
  /** Brains were set up here once (the logins store remembers it): removing a login or the key never undoes that. */
  setUpBefore?: boolean;
  /** The logins store couldn't be read and nobody has said to carry on: who may use which login isn't known. */
  loginsLost?: boolean;
}

export type BrainResolution =
  | {
      ok: true;
      brain: Brain;
      /** A brain this person would have run on, passed over because it is out. */
      passedOver: { brain: Brain; hold: Hold } | null;
      /** Why an agent stays on a login though its kind of work runs on the company key. */
      staysOn: string | null;
    }
  | { ok: false; reason: "held"; brain: Brain; hold: Hold; personal: boolean }
  | { ok: false; reason: "none"; message: string };

export const NO_BRAIN_MESSAGE = "tethr has no Claude login or company key you can use. Ask an admin to set up a company key, or link your own Claude login.";
/** A person's message in a chat whose work runs on the company key, while people's messages may not use it. */
export const KEY_NOT_FOR_PEOPLE_MESSAGE = "This chat's work runs on the company key, and people's messages may not use it. Ask an admin to allow chats on the company key in Integrations.";
/** The logins store couldn't be read: tethr won't guess whose Claude login a message may use. */
export const LOGINS_LOST_MESSAGE = "tethr can't read which Claude logins people may use right now (its logins file couldn't be read), so it won't guess. An admin can check it on the Integrations page and say to carry on.";

const knownLogin = (world: BrainWorld, brain: Brain) => brain.kind === "company_key" || world.logins.some((l) => l.id === brain.loginId);

/** Is a brain set up right now: a company key, an added login, or this Mac's login named as one person's? */
export function brainsSetUpNow(world: Pick<BrainWorld, "logins" | "keySet">): boolean {
  return world.keySet || world.logins.some((l) => l.id !== MAC_LOGIN_ID || l.memberId !== null);
}

/**
 * Has anyone ever set tethr up for more than one brain? Until then everyone's
 * chat runs on this Mac's login, exactly as before (32.2). Once it has, this
 * Mac's login is its owner's alone (the first admin's when nobody is named):
 * a member unlinking their own login, or the key being removed, never puts
 * other people's chats back on it.
 */
export function brainsSetUp(world: Pick<BrainWorld, "logins" | "keySet" | "setUpBefore">): boolean {
  return !!world.setUpBefore || brainsSetUpNow(world);
}

/** The brains a person's own chat may run on, in the order they are tried. */
export function personBrains(world: BrainWorld, memberId: string | null): Brain[] {
  const mac = world.logins.find((l) => l.id === MAC_LOGIN_ID);
  // A person with no row on the team yet is the one running the install: this Mac's login, as before.
  const macIsTheirs = !memberId || !brainsSetUp(world) || (mac ? loginOwner(mac, world.firstAdminId) === memberId : false);
  const own = memberId ? world.logins.filter((l) => l.id !== MAC_LOGIN_ID && l.memberId === memberId) : [];
  return [
    ...own.map((l): Brain => ({ kind: "login", loginId: l.id })),
    ...(macIsTheirs ? [MAC_BRAIN] : []),
    ...(world.keySet && world.settings.keyForChats ? [KEY_BRAIN] : []),
  ];
}

/** Where a kind of company work runs, and why an agent stays put when it can't move to the key. */
export function companyBrain(world: BrainWorld, job: CompanyJob, agent: BrainTurn["agent"]): { brain: Brain; staysOn: string | null } {
  // An agent that was lent a person's connection runs on that person's login: the connection loads nowhere else.
  const lender = agent ? world.logins.find((l) => l.id === world.lenderOf?.(agent.tag) && l.id !== MAC_LOGIN_ID) : undefined;
  if (lender) return { brain: { kind: "login", loginId: lender.id }, staysOn: `stays on ${lender.label}: it uses a connection lent from that login` };
  const wanted = world.settings.runsOn[job];
  if (!wanted || !knownLogin(world, wanted)) return { brain: MAC_BRAIN, staysOn: null };
  if (wanted.kind !== "company_key") return { brain: wanted, staysOn: null };
  if (!world.keySet) return { brain: MAC_BRAIN, staysOn: null };
  const personal = agent ? personalConnectors(agent.connectors) : [];
  if (!personal.length) return { brain: KEY_BRAIN, staysOn: null };
  const mac = world.logins.find((l) => l.id === MAC_LOGIN_ID)?.label ?? MAC_LOGIN_LABEL;
  return { brain: MAC_BRAIN, staysOn: `stays on ${mac}: it uses ${wordList(personal)} through a person's own Claude login` };
}

/**
 * Where an agent's work runs, in words, for its settings and tethr's roster.
 * Null while agents' work is on this Mac's login (nothing was moved, so there is
 * nothing to say).
 */
export function agentRunsOn(companyId: string, agent: { tag: string; connectors: string[] }): { label: string; staysOn: string | null } | null {
  const settings = brainSettings(companyId);
  const borrows = lenderOf(companyId, agent.tag);
  if (!settings.runsOn.agents && (!borrows || borrows === MAC_LOGIN_ID)) return null;
  const world: BrainWorld = { logins: listLogins(companyId), settings, keySet: !!companyKey(), firstAdminId: null, holdOf: () => null, overPersonCap: false, monthEnds: "", lenderOf: (tag) => lenderOf(companyId, tag) };
  const { brain, staysOn } = companyBrain(world, "agents", agent);
  return { label: brainLabel(companyId, brain), staysOn };
}

function wordList(words: string[]): string {
  return words.length <= 2 ? words.join(" and ") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

const ownChatOfAPerson = (turn: BrainTurn) => turn.job === "chat" && turn.personTurn;

/** Which brain a turn runs on, or why it can't run now. Pure. */
export function resolveBrain(turn: BrainTurn, world: BrainWorld): BrainResolution {
  if (turn.personTurn && world.loginsLost) return { ok: false, reason: "none", message: LOGINS_LOST_MESSAGE };
  if (ownChatOfAPerson(turn)) {
    const candidates = personBrains(world, turn.senderMemberId);
    if (!candidates.length) return { ok: false, reason: "none", message: NO_BRAIN_MESSAGE };
    const overCap = (brain: Brain) => brain.kind === "company_key" && world.overPersonCap;
    const free = candidates.find((brain) => !world.holdOf(brain) && !overCap(brain));
    const first = candidates[0]!;
    if (!free) {
      const hold = world.holdOf(first);
      // Their own share of the key ran out (the key itself still has room).
      if (!hold) return { ok: false, reason: "held", brain: first, hold: personCapHold(world), personal: true };
      return { ok: false, reason: "held", brain: first, hold, personal: false };
    }
    const firstHold = sameBrain(free, first) ? null : world.holdOf(first);
    return { ok: true, brain: free, passedOver: firstHold ? { brain: first, hold: firstHold } : null, staysOn: null };
  }
  // A turn tethr starts in a person's chat carries on where that chat's conversation is.
  const fromSession = turn.job === "chat" && turn.sessionBrain && knownLogin(world, turn.sessionBrain) && (turn.sessionBrain.kind !== "company_key" || world.keySet) ? turn.sessionBrain : null;
  const { brain, staysOn } = fromSession ? { brain: fromSession, staysOn: null } : companyBrain(world, turn.job === "chat" ? "scheduled" : turn.job, turn.agent);
  const hold = world.holdOf(brain);
  if (hold) return { ok: false, reason: "held", brain, hold, personal: false };
  // A person's message that lands on the company key (one in an agent's chat whose work
  // runs there) follows the rules of their own chats: allowed on the key, within their share.
  if (turn.personTurn && brain.kind === "company_key") {
    if (!world.settings.keyForChats) return { ok: false, reason: "none", message: KEY_NOT_FOR_PEOPLE_MESSAGE };
    if (world.overPersonCap) return { ok: false, reason: "held", brain, hold: personCapHold(world), personal: true };
  }
  return { ok: true, brain, passedOver: null, staysOn };
}

/** A stand-in hold for a person whose month's share of the company key is used: it ends with the month. */
function personCapHold(world: BrainWorld): Hold {
  return { brain: brainKey(KEY_BRAIN), kind: "key_budget", since: world.monthEnds, until: world.monthEnds };
}

// ---- the company key's spend --------------------------------------------------------

/** What turns on the company key cost since `since`, in dollars (one person's messages when `memberId` is given, in any chat). */
export async function keySpendUsd(db: Db, companyId: string, since: Date, memberId?: string | null): Promise<number> {
  const [row] = await db
    .select({ usd: sql<string>`coalesce(sum((${tethrRouteRuns.runMeta}->>'billedUsd')::numeric), 0)` })
    .from(tethrRouteRuns)
    .where(
      and(
        eq(tethrRouteRuns.companyId, companyId),
        gte(tethrRouteRuns.createdAt, since),
        sql`${tethrRouteRuns.runMeta}->'brain'->>'kind' = 'company_key'`,
        ...(memberId ? [eq(tethrRouteRuns.requestedByMemberId, memberId)] : []),
      ),
    );
  return Number(row?.usd ?? 0);
}

export interface KeyMonth {
  set: boolean;
  spentUsd: number;
  limitUsd: number;
  /** When the month starts over (ISO). */
  resetsAt: string;
}

/** The company key's month so far, against its limit. */
export async function keyMonth(db: Db, companyId: string, now: Date = new Date()): Promise<KeyMonth> {
  const timeZone = getSetup(companyId).timezone;
  const spentUsd = companyKey() ? await keySpendUsd(db, companyId, monthStart(now, timeZone)) : 0;
  return { set: !!companyKey(), spentUsd, limitUsd: brainSettings(companyId).keyMonthlyLimitUsd, resetsAt: nextMonthStart(now, timeZone).toISOString() };
}

/** The hold a company key at its monthly limit is on: it ends when the month does (or when an admin raises the limit). */
export function keyBudgetHold(month: KeyMonth, now: Date): Hold | null {
  if (!month.set || month.spentUsd < month.limitUsd) return null;
  return { brain: brainKey(KEY_BRAIN), kind: "key_budget", since: now.toISOString(), until: month.resetsAt };
}

/** The marks of the key's monthly limit the admins hear about, once each a month. */
const KEY_ALERT_MARKS = [80, 100] as const;

/** Tell the admins when the key's month passes 80% and 100% of its limit, once each a month. */
async function ringKeyAlerts(db: Db, companyId: string, now: Date): Promise<void> {
  const month = await keyMonth(db, companyId, now);
  const used = (month.spentUsd / month.limitUsd) * 100;
  const key = monthKey(now, getSetup(companyId).timezone);
  const sent = loginsStore.get(companyId).keyAlerts;
  const already = sent?.month === key ? sent.sent : [];
  const due = KEY_ALERT_MARKS.filter((mark) => used >= mark && !already.includes(mark));
  if (!due.length) return;
  await loginsStore.update(companyId, (s) => ({ ...s, keyAlerts: { month: key, sent: [...new Set([...(s.keyAlerts?.month === key ? s.keyAlerts.sent : []), ...due])] } }));
  const atLimit = due.includes(100);
  await tellAdmins(db, companyId, {
    kind: "budget",
    title: atLimit ? `The company key reached this month's limit ($${month.limitUsd})` : `The company key has used 80% of this month's limit ($${month.limitUsd})`,
    body: atLimit
      ? "Turns on the company key are refused and its background work waits until next month, or until an admin raises the limit in Integrations."
      : `$${month.spentUsd.toFixed(2)} so far this month. At the limit, turns on the key stop until next month.`,
    // A Slack note only when work stops.
    slack: atLimit,
  });
}

// Whole cents for core's cost record, without losing the small change: a turn
// that cost a third of a cent carries it to that agent's next one.
const centCarry = new Map<string, number>();

function wholeCents(carryKey: string, usd: number): number {
  const total = (centCarry.get(carryKey) ?? 0) + Math.max(0, usd) * 100;
  const cents = Math.floor(total + 1e-9);
  centCarry.set(carryKey, total - cents);
  return cents;
}

// ---- for the runner: before a turn ---------------------------------------------------

async function worldFor(db: Db, companyId: string, model: string, senderMemberId: string | null, now: Date): Promise<BrainWorld> {
  const settings = brainSettings(companyId);
  const keySet = !!companyKey();
  const logins = listLogins(companyId);
  // The first time a turn finds a brain set up (the key, say), that is remembered.
  if (brainsSetUpNow({ logins, keySet }) && !brainsWereSetUp(companyId)) await markBrainsSetUp(companyId, now);
  const timeZone = getSetup(companyId).timezone;
  const month = keySet ? await keyMonth(db, companyId, now) : null;
  const keyHold = month ? keyBudgetHold(month, now) : null;
  const overPersonCap =
    keySet && settings.keyForChats && senderMemberId ? (await keySpendUsd(db, companyId, monthStart(now, timeZone), senderMemberId)) >= settings.personMonthlyCapUsd : false;
  return {
    logins,
    settings,
    keySet,
    setUpBefore: brainsWereSetUp(companyId),
    loginsLost: !!loginsStore.lost(companyId),
    firstAdminId: (await firstAdmin(db, companyId))?.id ?? null,
    lenderOf: (tag) => lenderOf(companyId, tag),
    holdOf: (brain) => (brain.kind === "company_key" && keyHold ? keyHold : holdOn(companyId, brain, model, now)),
    overPersonCap,
    monthEnds: nextMonthStart(now, timeZone).toISOString(),
  };
}

export interface TurnBrainInput {
  companyId: string;
  threadId: string;
  job: TethrModelJob;
  choice: TethrModelChoice;
  /** The run row: who sent it, and whether a person did. */
  row: { sourceKey: string | null; requestedByMemberId: string | null };
  agent: { tag: string; connectors: string[] } | null;
  /**
   * A turn tethr started in a chat that nothing else waits on (an approval's
   * follow-up, a lead woken by its sub-team): held, it is sent again by itself
   * once its brain has room. A task's turn waits with its task instead, and a
   * scheduled run is skipped.
   */
  wake?: boolean;
  now?: Date;
}

/** A turn's brain, ready to run. */
export interface PickedBrain {
  ok: true;
  brain: Brain;
  label: string;
  /** What the Claude process gets of the environment: secrets blanked, this brain's own sign-in. */
  env: Record<string, string>;
  /** Phase 36: this computer's login, running in tethr's own Claude folder (not the computer's default one). */
  ownFolder: boolean;
  /** For the run's record. */
  meta: Pick<TethrRunMeta, "brain" | "switchedFrom">;
}

/** A turn that can't run now: how its run row ends. */
export interface RefusedBrain {
  ok: false;
  finish: { status: "failed" | "done"; error?: string; resultText?: string; llmProvider?: string; runMeta: TethrRunMeta };
}

const runBrain = (companyId: string, brain: Brain): TethrRunBrain =>
  brain.kind === "company_key" ? { kind: "company_key", label: COMPANY_KEY_LABEL } : { kind: "login", loginId: brain.loginId, label: brainLabel(companyId, brain) };

/** The brain a run's record names (a run names its brain only when it isn't this Mac's login). */
export function brainOfRun(meta: Pick<TethrRunMeta, "brain"> | null | undefined): Brain {
  const brain = meta?.brain;
  if (brain?.kind === "company_key") return KEY_BRAIN;
  return brain?.kind === "login" && brain.loginId ? { kind: "login", loginId: brain.loginId } : MAC_BRAIN;
}

/** Mark a stopped run as sent again: true for the one caller that may send it (one conditional update). */
export async function claimSentAgain(db: Db, runId: string, at: Date = new Date()): Promise<boolean> {
  const [claimed] = await db
    .update(tethrRouteRuns)
    .set({ runMeta: sql`coalesce(${tethrRouteRuns.runMeta}, '{}'::jsonb) || ${JSON.stringify({ sentAgain: at.toISOString() })}::jsonb`, updatedAt: at })
    .where(and(eq(tethrRouteRuns.id, runId), isNull(sql`${tethrRouteRuns.runMeta}->>'sentAgain'`)))
    .returning({ id: tethrRouteRuns.id });
  return !!claimed;
}

/** Another brain this person's message could run on right now, by name (the limit card offers to switch). */
function switchTarget(turn: BrainTurn, world: BrainWorld, companyId: string, heldBrain: Brain): string | null {
  if (!ownChatOfAPerson(turn)) return null;
  const next = personBrains(world, turn.senderMemberId).find((b) => !sameBrain(b, heldBrain) && !world.holdOf(b) && !(b.kind === "company_key" && world.overPersonCap));
  return next ? brainLabel(companyId, next) : null;
}

function limitMeta(companyId: string, brain: Brain, hold: Hold, extra: { switchTo: string | null; personal?: boolean }): TethrRunLimit {
  return {
    kind: hold.kind,
    ...(hold.model ? { model: hold.model, lighterModel: tethrLighterModel(hold.model) } : {}),
    brain: brainLabel(companyId, brain),
    until: hold.until,
    switchTo: extra.switchTo,
    ...(extra.personal ? { personal: true } : {}),
  };
}

function personCapMessage(settings: BrainSettings, until: string, timeZone: string, now: Date): string {
  return `Your chats have used this month's share of the company key ($${settings.personMonthlyCapUsd}). It starts over ${untilWords(until, timeZone, now)}; an admin can raise it in Integrations.`;
}

const NOTHING_USED = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };

/** The record of a turn that never ran: what it would have run on, and nothing used. */
function unrunMeta(choice: TethrModelChoice, job: TethrModelJob): TethrRunMeta {
  return { model: choice.model, modelId: null, effort: choice.effort, job, tokens: { ...NOTHING_USED }, apiUsd: apiCostUsd(choice.model, NOTHING_USED) };
}

function turnOf(input: TurnBrainInput): BrainTurn {
  const session = chats.getSession(input.companyId, input.threadId);
  return {
    job: input.job,
    personTurn: isTethrPersonTurn(input.row.sourceKey),
    senderMemberId: input.row.requestedByMemberId,
    agent: input.agent,
    // A session saved before brains were recorded was made on this Mac's login.
    sessionBrain: session ? (brainFromKey(session.brain) ?? MAC_BRAIN) : null,
  };
}

/**
 * Which brain this turn runs on, with the environment its Claude process gets,
 * or how the run ends when it can't run now: nothing this person may use, or a
 * brain that is out. Background work held this way ends as a canned reply
 * (like the throttle), never as a failure.
 */
export async function pickTurnBrain(db: Db, input: TurnBrainInput): Promise<PickedBrain | RefusedBrain> {
  const now = input.now ?? new Date();
  const { companyId } = input;
  const turn = turnOf(input);
  const world = await worldFor(db, companyId, input.choice.model, turn.senderMemberId, now);
  const resolved = resolveBrain(turn, world);
  const base = unrunMeta(input.choice, input.job);
  if (resolved.ok) {
    const label = brainLabel(companyId, resolved.brain);
    const passed = resolved.passedOver;
    return {
      ok: true,
      brain: resolved.brain,
      label,
      env: turnEnv(companyId, resolved.brain),
      ownFolder: inOwnFolderNow(companyId, resolved.brain),
      meta: {
        // This Mac's login is what a run with no brain recorded ran on (every run before this phase).
        ...(sameBrain(resolved.brain, MAC_BRAIN) ? {} : { brain: runBrain(companyId, resolved.brain) }),
        ...(passed ? { switchedFrom: { label: brainLabel(companyId, passed.brain), until: passed.hold.until } } : {}),
      },
    };
  }
  if (resolved.reason === "none") {
    // Nothing this person may run on draws the sign-in card; the other refusals are a plain sentence.
    const noBrain = resolved.message === NO_BRAIN_MESSAGE;
    return { ok: false, finish: { status: "failed", error: resolved.message, runMeta: { ...base, ...(noBrain ? { signIn: { reason: "no_brain" as const } } : {}) } } };
  }
  const timeZone = getSetup(companyId).timezone;
  const label = brainLabel(companyId, resolved.brain);
  const message = resolved.personal ? personCapMessage(world.settings, resolved.hold.until, timeZone, now) : limitMessage(label, resolved.hold, timeZone, now);
  const runMeta: TethrRunMeta = {
    ...base,
    brain: runBrain(companyId, resolved.brain),
    limit: limitMeta(companyId, resolved.brain, resolved.hold, { switchTo: switchTarget(turn, world, companyId, resolved.brain), personal: resolved.personal }),
  };
  // A person's message says so plainly, as a card. Work tethr started simply didn't run.
  if (turn.personTurn) return { ok: false, finish: { status: "failed", error: message, runMeta } };
  await tellAdminsOnce(db, companyId, resolved.brain, resolved.hold).catch(logFailure("telling the admins about a limit", { companyId }));
  // A follow-up tethr started is sent again by itself when there is room (startWaitingWork); a task waits with its task.
  if (input.wake) {
    return { ok: false, finish: { status: "done", resultText: `${message} This didn't run yet; it runs by itself once there is room.`, llmProvider: HOLD_PROVIDER, runMeta: { ...runMeta, limit: { ...runMeta.limit!, runsWhenFree: true } } } };
  }
  return { ok: false, finish: { status: "done", resultText: `${message} This didn't run; it waits until then.`, llmProvider: HOLD_PROVIDER, runMeta } };
}

/**
 * The environment of a turn's Claude process: every server secret blanked, and
 * this brain's own way in. This Mac's login gets what it always did (its own
 * sign-in, the API key blanked unless TETHR_ASSISTANT_BILLING=api); a login with
 * a folder gets that folder; a turn on the company key gets the key.
 */
export function turnEnv(companyId: string, brain: Brain, serverEnv: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = { ...blankedSecrets(serverEnv), ANTHROPIC_API_KEY: "" };
  if (brain.kind === "company_key") {
    env.ANTHROPIC_API_KEY = companyKey() ?? "";
    return env;
  }
  const folder = getLogin(companyId, brain.loginId)?.configDir ?? null;
  if (folder) {
    env.CLAUDE_CONFIG_DIR = folder;
    return env;
  }
  // The CLI's own sign-in on this computer, as before.
  delete env[CLAUDE_OAUTH_TOKEN];
  if (serverEnv.TETHR_ASSISTANT_BILLING === "api") delete env.ANTHROPIC_API_KEY;
  return env;
}

/**
 * Was this saved session made on the brain the turn runs on? One saved before brains
 * were recorded was made on this Mac's login. On this computer's login it must also
 * have been made in the same Claude folder (phase 36: tethr's own, or the computer's
 * default): the transcript lives in the folder it was made in.
 */
export function sessionOnBrain(session: { brain?: string; inOwnFolder?: boolean }, brain: Brain, ownFolder = false): boolean {
  if ((session.brain ?? brainKey(MAC_BRAIN)) !== brainKey(brain)) return false;
  return !sameBrain(brain, MAC_BRAIN) || !!session.inOwnFolder === ownFolder;
}

/** Phase 36: does this computer's login run in tethr's own Claude folder right now? */
export function inOwnFolderNow(companyId: string, brain: Brain): boolean {
  return sameBrain(brain, MAC_BRAIN) && !!getLogin(companyId, MAC_LOGIN_ID)?.configDir;
}

// ---- for the runner: after a turn ----------------------------------------------------

export interface TurnEndInput extends TurnBrainInput {
  picked: PickedBrain;
  /** The agent the turn ran as (whose cost it is). */
  actorId: string;
  result: AdapterExecutionResult | null;
  crash: string | null;
  /** What the turn said (the model's answer): only to drop a bare limit sentence from the run's text. */
  text: string;
  /**
   * What the Claude CLI itself said about how the turn ended (events.ts cliWords:
   * an error result's text, the adapter's error line when it isn't the model's
   * answer). A usage limit and a sign-in problem are read from this and the crash
   * only, never from the model's words.
   */
  cliSaid: string;
  /** The stream's limit events. */
  events: unknown[];
  /** The turn used a tool before it ended (it may have done something). */
  hadSteps: boolean;
  stopped: boolean;
  /** The runner's own reading: it timed out, errored or exited badly. */
  failed: boolean;
  /** This message already ran once on another brain. */
  retried: boolean;
  /** What the turn would cost at API rates (run-meta.ts), for a key turn the adapter priced at nothing. */
  apiUsd: number | null;
}

export interface TurnEnd {
  /** Run the same message once more, on this brain. */
  rerunOn: PickedBrain | null;
  /** The turn ended on a limit or a sign-in problem: it failed, with this plain message. */
  error: string | null;
  /** A usage limit stopped it: held, not a failure to report. */
  limited: boolean;
  /** What the run's text becomes, when it isn't what the turn said (a bare limit message is dropped: the card says it). */
  text: string | null;
  meta: Partial<TethrRunMeta>;
  /** What core's cost record gets for a turn on the company key (real cents). */
  cost: { costCents: number; billingType: string } | null;
}

const KEY_REFUSED = "The company key was refused. Check TETHR_COMPANY_API_KEY on the Environment page.";
const CLI_MISSING = "Claude Code isn't installed on this computer, so tethr can't think. Install it, then sign in: claude auth login";

/**
 * Read a finished turn: what it cost on the company key, whether it ran into a
 * usage limit (the brain goes on hold; a person's message may run once more on
 * the next brain), and whether its sign-in is gone.
 */
export async function turnEnded(db: Db, input: TurnEndInput): Promise<TurnEnd> {
  const now = input.now ?? new Date();
  const { companyId, picked } = input;
  const end: TurnEnd = { rerunOn: null, error: null, limited: false, text: null, meta: { ...picked.meta }, cost: null };
  if (picked.brain.kind === "company_key" && (input.result || (input.apiUsd ?? 0) > 0)) {
    // What Claude said the turn cost, or tethr's own price for it when it said nothing (a turn
    // stopped, timed out or cut short is priced from what streamed).
    const billedUsd = (input.result?.costUsd ?? 0) > 0 ? input.result!.costUsd! : (input.apiUsd ?? 0);
    end.meta.billedUsd = billedUsd;
    end.cost = { costCents: wholeCents(`${companyId}:${input.actorId}`, billedUsd), billingType: "api" };
  }
  if (input.stopped) return end;

  const timeZone = getSetup(companyId).timezone;
  // A limit is something the CLI says, never something the model writes: a web page, an
  // email or a report the model quoted can't put a brain on hold. The adapter's own error
  // line is in `cliSaid` only when it isn't the model's answer, so it isn't read again here.
  // A turn that didn't fail counts only when the CLI's limit sentence is all there is.
  const cli = [input.cliSaid, input.crash ?? ""].join("\n");
  const outcome = { errorCode: input.result?.errorCode ?? null, retryNotBefore: input.result?.retryNotBefore ?? null };
  const cliSaidOnlyALimit = !input.hadSteps && isOnlyALimitMessage(input.cliSaid);
  const limit = (input.failed || cliSaidOnlyALimit) && !input.result?.timedOut ? limitFrom(outcome, cli, input.events, { timeZone: cliTimeZone(timeZone), now }) : null;
  // Phase 36: a turn that started before this computer's login moved to the other Claude
  // folder ran on the other account: its limit or sign-in says nothing about this one.
  const movedSince = picked.ownFolder !== inOwnFolderNow(companyId, picked.brain);
  if (limit) {
    const { hold } = movedSince ? { hold: unrecordedHold(picked.brain, limit, now) } : await recordHold(companyId, picked.brain, limit, now);
    const turn = turnOf(input);
    const world = await worldFor(db, companyId, input.choice.model, turn.senderMemberId, now);
    const next = ownChatOfAPerson(turn) ? resolveBrain(turn, world) : null;
    const canSwitch = !!next?.ok && !sameBrain(next.brain, picked.brain);
    // The message runs once more by itself only when nothing was done yet, so nothing is done twice.
    if (canSwitch && world.settings.onLimit === "switch" && !input.retried && !input.hadSteps) {
      const again = await pickTurnBrain(db, input);
      if (again.ok && !sameBrain(again.brain, picked.brain)) return { ...end, rerunOn: again };
    }
    if (!turn.personTurn && !movedSince) await tellAdminsOnce(db, companyId, picked.brain, hold).catch(logFailure("telling the admins about a limit", { companyId }));
    end.limited = true;
    // Claude's own limit sentence isn't an answer: left as the run's text, a later recap would replay it.
    if (isOnlyALimitMessage(input.text)) end.text = "";
    end.error = limitMessage(picked.label, hold, timeZone, now);
    end.meta.limit = {
      ...limitMeta(companyId, picked.brain, hold, { switchTo: canSwitch && next?.ok ? brainLabel(companyId, next.brain) : null }),
      // A follow-up tethr started that did nothing yet is sent again by itself once there is room.
      ...(input.wake && !input.hadSteps ? { runsWhenFree: true } : {}),
    };
    return end;
  }
  if (!input.failed) return end;
  const trouble = troubleFrom(outcome, input.crash, input.cliSaid);
  const brain = picked.brain;
  if (trouble === "missing") {
    end.error = CLI_MISSING;
    end.meta.signIn = { reason: "missing" };
  } else if (trouble === "auth" && brain.kind === "company_key") {
    end.error = KEY_REFUSED;
    end.meta.signIn = { reason: "key_refused", label: COMPANY_KEY_LABEL };
  } else if (trouble === "auth" && brain.kind === "login") {
    // The folder the turn ran in (phase 36: this computer's login may have moved since).
    const command = signInCommand({ configDir: picked.env.CLAUDE_CONFIG_DIR || null });
    if (!movedSince) await markSignedOut(companyId, brain.loginId, now).catch(logFailure("noting an expired sign-in", { companyId }));
    end.error = `${picked.label} needs to sign in again. In a terminal, run: ${command}`;
    end.meta.signIn = { reason: "needs_sign_in", loginId: brain.loginId, label: picked.label, command };
  }
  return end;
}

/** A limit's hold, worked out but not stored: for a turn whose account tethr no longer uses (phase 36). */
function unrecordedHold(brain: Brain, limit: Parameters<typeof holdUntil>[0], now: Date): Hold {
  return { brain: brainKey(brain), kind: limit.kind, ...(limit.model ? { model: limit.model } : {}), since: now.toISOString(), until: holdUntil(limit, now).toISOString() };
}

/** After a turn on the company key was recorded: the 80% and 100% bells. */
export function keyTurnRecorded(db: Db, companyId: string, now: Date = new Date()): Promise<void> {
  return ringKeyAlerts(db, companyId, now).catch(logFailure("the company key's limit bell", { companyId }));
}

// ---- background work ---------------------------------------------------------------

export interface WorkHold {
  brain: Brain;
  label: string;
  hold: Hold;
  /** "Team is out of usage until 3:45 pm (its session limit)." */
  message: string;
}

/**
 * Is the brain a kind of company work runs on out right now? Callers skip or
 * hold the work (like the throttle) instead of starting a turn that would fail.
 * The admins hear once per hold.
 */
export async function workHold(db: Db, companyId: string, work: { job: CompanyJob; agent?: { tag: string; connectors: string[] } | null; model?: string; now?: Date }): Promise<WorkHold | null> {
  const now = work.now ?? new Date();
  const model = work.model ?? choiceForJob(companyId, work.job).model;
  const world = await worldFor(db, companyId, model, null, now);
  const resolved = resolveBrain({ job: work.job, personTurn: false, senderMemberId: null, agent: work.agent ?? null, sessionBrain: null }, world);
  if (resolved.ok || resolved.reason !== "held") return null;
  await tellAdminsOnce(db, companyId, resolved.brain, resolved.hold).catch(logFailure("telling the admins about a limit", { companyId }));
  const label = brainLabel(companyId, resolved.brain);
  return { brain: resolved.brain, label, hold: resolved.hold, message: limitMessage(label, resolved.hold, getSetup(companyId).timezone, now) };
}

type Poster = (input: { channel?: string; text: string }) => Promise<unknown>;
let slackPoster: Poster | null = null;

/** Tests only: stand in for Slack (it is never configured under tests). */
export function setLimitSlackPosterForTests(post: Poster | null): void {
  slackPoster = post;
}

/** A bell for the admins, and a Slack note to each admin who has Slack (else the team's channel). */
async function tellAdmins(db: Db, companyId: string, note: { kind: "system" | "budget"; title: string; body: string; slack: boolean }): Promise<void> {
  const { notificationService } = await import("../notify.js");
  await notificationService(db).send({ companyId, kind: note.kind, title: note.title, body: note.body, href: "/tethr-settings", to: { admins: true } });
  if (!note.slack) return;
  const slack = await import("../slack.js");
  if (!slackPoster && !slack.slackConfigured()) return;
  const post: Poster = slackPoster ?? ((message) => slack.postSlackMessage(message));
  const { companyProfileService } = await import("../company.js");
  const admins = await companyProfileService(db).adminSlackIds(companyId);
  const channels = admins.length ? admins.map((a) => a.slackId) : [slack.slackChannel()];
  for (const channel of channels) await post({ channel, text: `*${note.title}*\n${note.body}` });
}

/**
 * One bell and one Slack note to the admins per hold, however much work it
 * holds. The company key's monthly limit isn't a stored hold: its own notice at
 * 100% (ringKeyAlerts) is the one the admins get.
 */
async function tellAdminsOnce(db: Db, companyId: string, brain: Brain, hold: Hold): Promise<void> {
  if (!(await claimHoldNotice(companyId, hold))) return;
  await tellAdmins(db, companyId, {
    kind: "system",
    title: `${brainLabel(companyId, brain)} is out of usage until ${untilWords(hold.until, getSetup(companyId).timezone)}`,
    body: `It reached ${limitWords(hold)}. Scheduled work, agents' tasks and studies that run on it wait until then and start by themselves.`,
    slack: true,
  });
}

/**
 * Note the month a company is in (its setup time zone), kept in the logins store
 * so a restart doesn't forget it. True when the month changed since the last
 * note: the company key's monthly limit starts over.
 */
async function newKeyMonth(companyId: string, now: Date): Promise<boolean> {
  const month = monthKey(now, getSetup(companyId).timezone);
  const seen = loginsStore.get(companyId).monthSeen;
  if (seen === month) return false;
  await loginsStore.update(companyId, (s) => ({ ...s, monthSeen: month }));
  return seen !== undefined;
}

/**
 * The holds whose time has come, in every company: their brains have room
 * again, the bell says so, and the work that waited starts by itself. At boot
 * (`boot`), a company with no hold standing starts its waiting work too: a hold
 * that ended while the server was off still has work waiting on it.
 */
export async function liftHolds(db: Db, now: Date = new Date(), opts: { boot?: boolean } = {}): Promise<number> {
  const rows = await db.select({ id: companies.id }).from(companies);
  let lifted = 0;
  for (const { id: companyId } of rows) {
    const expired = await liftExpiredHolds(companyId, now);
    const newMonth = await newKeyMonth(companyId, now);
    const afterBoot = !!opts.boot && !activeHolds(companyId, now).length;
    if (!expired.length && !newMonth && !afterBoot) continue;
    lifted += expired.length;
    const labels = [...new Set(expired.map((h) => brainLabel(companyId, brainFromKey(h.brain) ?? MAC_BRAIN)))];
    if (labels.length) {
      const { notificationService } = await import("../notify.js");
      await notificationService(db)
        .send({ companyId, kind: "system", title: `${wordList(labels)} ${labels.length === 1 ? "has" : "have"} room again`, body: "The limit reset. Work that waited starts by itself.", href: "/tethr-settings", to: { admins: true } })
        .catch(logFailure("the limit reset bell", { companyId }));
    }
    await startWaitingWork(db, companyId, now);
  }
  return lifted;
}

/** Start the work that waited on a brain (a hold lifted, a login was checked, the key's limit was raised): held tasks, and follow-ups tethr started. */
export async function startWaitingWork(db: Db, companyId: string, now: Date = new Date()): Promise<void> {
  const { teamService } = await import("../team.js");
  await teamService(db).recheckHolds(companyId).catch(logFailure("starting work that waited on a limit", { companyId }));
  await resendHeldWakes(db, companyId, now).catch(logFailure("sending again what waited on a limit", { companyId }));
}

/** Is this brain still out for a turn on this model? */
async function stillOut(db: Db, companyId: string, brain: Brain, model: string, now: Date): Promise<boolean> {
  if (holdOn(companyId, brain, model, now)) return true;
  return brain.kind === "company_key" && !!keyBudgetHold(await keyMonth(db, companyId, now), now);
}

/**
 * Follow-ups tethr started in a chat that a hold kept from running (an approval's
 * wake): each is sent again once, now that its brain has room. One a person has
 * written after needs nothing: their message carried what was waiting.
 */
async function resendHeldWakes(db: Db, companyId: string, now: Date): Promise<number> {
  const held = await db
    .select()
    .from(tethrRouteRuns)
    .where(
      and(
        eq(tethrRouteRuns.companyId, companyId),
        eq(tethrRouteRuns.sourceKey, "chat-system"),
        sql`${tethrRouteRuns.runMeta}->'limit'->>'runsWhenFree' = 'true'`,
        isNull(sql`${tethrRouteRuns.runMeta}->>'sentAgain'`),
      ),
    )
    .orderBy(asc(tethrRouteRuns.createdAt));
  let sent = 0;
  for (const row of held) {
    const meta = row.runMeta!;
    if (await stillOut(db, companyId, brainOfRun(meta), meta.model, now)) continue;
    if (!(await claimSentAgain(db, row.id, now))) continue;
    const threadId = row.threadId ?? row.id;
    const [later] = await db
      .select({ id: tethrRouteRuns.id })
      .from(tethrRouteRuns)
      .where(and(eq(tethrRouteRuns.threadId, threadId), isNull(tethrRouteRuns.sourceKey), gt(tethrRouteRuns.createdAt, row.createdAt)))
      .limit(1);
    if (later) continue;
    const { getAssistantRunner } = await import("./runner.js");
    await getAssistantRunner(db).send({ companyId, threadId, kind: "system", text: row.requestText, requestedByUserId: row.requestedByUserId, job: meta.job });
    sent += 1;
  }
  return sent;
}

let timer: ReturnType<typeof setInterval> | null = null;

/** Server boot: lift what ended while the server was off, then holds once a minute. Never under tests. */
export function startLimitWatch(db: Db): void {
  if (process.env.VITEST || process.env.NODE_ENV === "test" || timer) return;
  void liftHolds(db, new Date(), { boot: true }).catch(logFailure("lifting limit holds at boot"));
  timer = setInterval(() => void liftHolds(db).catch(logFailure("lifting limit holds")), MINUTE);
  timer.unref?.();
}
