import { execFile } from "node:child_process";
import os from "node:os";
import { eq } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrMembers } from "@paperclipai/db";
import { parseClaudeCliUsageText } from "@paperclipai/adapter-claude-local/server";
import { TETHR_JOB_LABELS, type TethrLimitKind } from "@paperclipai/shared";
import { firstAdmin, type Caller } from "../identity.js";
import { firstNameOf } from "../company.js";
import { getSetup } from "../setup.js";
import { teamService } from "../team.js";
import { MINUTE } from "../time.js";
import { companyBrain, keyBudgetHold, keyMonth, keySpendUsd, type BrainWorld } from "./brains.js";
import { activeHolds, cliTimeZone, monthStart, nextMonthStart, parseResetTime } from "./limits.js";
import {
  brainKey,
  brainLabel,
  brainSettings,
  COMPANY_JOBS,
  COMPANY_KEY_LABEL,
  companyKey,
  KEY_BRAIN,
  listLogins,
  loginOwner,
  loginProcessEnv,
  MAC_LOGIN_ID,
  mayManageLogin,
  signInCommand,
  type Brain,
  type CompanyJob,
  type Hold,
  type Login,
  type LoginStatus,
} from "./logins.js";
import { ownFolderView, type OwnFolderView } from "./own-folder.js";
import { usageCost, type CostBucket } from "./usage-cost.js";

// Logins and usage (phase 32): each Claude login with how much of its session
// and weekly limits is used, the company key's month against its limit, where
// each kind of work runs, and "this week by job". A member sees their own login
// and the company key's totals; admins see everything.
//
// A login's limits are read by asking the CLI itself ("/usage") with that
// login's folder, then parsed with core's reader. tethr never opens a
// credentials file. Readings are kept five minutes, and are never taken under
// tests unless a test stands in for the CLI.

export interface UsageWindow {
  /** "Session", "Week", "Week (Opus)", "Week (Sonnet)" or "Extra usage". */
  label: string;
  usedPercent: number | null;
  resetsAt: string | null;
}

export interface LoginUsage {
  /** Null when the limits weren't read (never checked, signed out, or under tests). */
  windows: UsageWindow[] | null;
  error: string | null;
  readAt: string | null;
  /** A reading is on its way (asking the CLI takes a few seconds): ask again shortly. */
  pending?: boolean;
}

/** Asks the CLI for a login's usage panel and returns what it printed. */
export type UsageReader = (login: Pick<Login, "configDir">) => Promise<string>;

let usageReader: UsageReader | null = null;

/** Tests only: stand in for the CLI. Null goes back to "never under tests". */
export function setUsageReaderForTests(reader: UsageReader | null): void {
  usageReader = reader;
  readings.clear();
  reading.clear();
}

const READING_KEPT_MS = 5 * MINUTE;
const PROBE_TIMEOUT_MS = 15_000;
/** Types "/usage" into the CLI, waits for the panel, then leaves. */
const PROBE_KEYS = "(sleep 2; printf '/usage\\r'; sleep 6; printf '\\033'; sleep 1; printf '\\003')";
const SAFE_COMMAND = /^[A-Za-z0-9_./-]+$/;

function probeCommand(): string {
  const configured = process.env.TETHR_CLAUDE_CODE_BIN ?? "";
  const cli = `${SAFE_COMMAND.test(configured) ? configured : "claude"} --tools ""`;
  return process.platform === "darwin" ? `${PROBE_KEYS} | script -q /dev/null ${cli}` : `${PROBE_KEYS} | script -q -e -f -c '${cli}' /dev/null`;
}

const readFromCli: UsageReader = (login) =>
  new Promise((resolve, reject) => {
    // An empty folder to stand in: the probe opens no project.
    execFile("sh", ["-c", probeCommand()], { env: loginProcessEnv(login.configDir), cwd: os.tmpdir(), timeout: PROBE_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      const printed = `${stdout ?? ""}${stderr ?? ""}`;
      // The probe ends by interrupting the CLI, so a non-zero exit with a panel printed is a reading.
      if (printed.trim()) resolve(printed);
      else reject(err ?? new Error("The CLI printed nothing."));
    });
  });

const WINDOW_LABELS: Record<string, string> = {
  "Current session": "Session",
  "Current week (all models)": "Week",
  "Current week (Sonnet only)": "Week (Sonnet)",
  "Current week (Opus only)": "Week (Opus)",
};

/** The CLI's usage panel as windows, with each reset time that names no zone read in `timeZone` (callers pass `cliTimeZone(...)`, like a limit's). */
export function usageWindows(panel: string, timeZone: string, now: Date = new Date()): UsageWindow[] {
  return parseClaudeCliUsageText(panel).map((window) => ({
    label: WINDOW_LABELS[window.label] ?? window.label,
    usedPercent: window.usedPercent,
    resetsAt: window.resetsAt ?? (window.detail ? (parseResetTime(window.detail, { timeZone, now })?.toISOString() ?? null) : null),
  }));
}

const readings = new Map<string, { at: number; usage: LoginUsage }>();
/** Readings on their way, so two people opening the page ask the CLI once. */
const reading = new Map<string, Promise<LoginUsage>>();
const NOT_READ: LoginUsage = { windows: null, error: null, readAt: null };

/**
 * A reading belongs to a login in one Claude folder: this computer's login reads
 * tethr's own folder while that is switched on (phase 36), and a reading of the
 * other folder is never shown for it.
 */
const readingKey = (companyId: string, login: Pick<Login, "id" | "configDir">) => `${companyId}:${login.id}@${login.configDir ?? ""}`;

async function readNow(companyId: string, login: Login, reader: UsageReader, now: Date): Promise<LoginUsage> {
  let usage: LoginUsage;
  try {
    usage = { windows: usageWindows(await reader(login), cliTimeZone(getSetup(companyId).timezone), now), error: null, readAt: now.toISOString() };
  } catch (err) {
    usage = { windows: null, error: err instanceof Error ? err.message.slice(0, 200) : "The limits couldn't be read.", readAt: now.toISOString() };
  }
  readings.set(readingKey(companyId, login), { at: now.getTime(), usage });
  return usage;
}

/**
 * One login's limits: the reading of the last five minutes, else a new one.
 * Asking the CLI takes a few seconds, so by default a new reading is started
 * and what is known so far comes back at once (`pending`); `wait` waits for it.
 */
export async function loginUsage(companyId: string, login: Login, opts: { now?: Date; wait?: boolean } = {}): Promise<LoginUsage> {
  const now = opts.now ?? new Date();
  const reader = usageReader ?? (process.env.VITEST ? null : readFromCli);
  // A login that said it's signed out has no panel to show.
  if (!reader || login.status?.signedIn === false) return NOT_READ;
  const key = readingKey(companyId, login);
  const kept = readings.get(key);
  if (kept && now.getTime() - kept.at < READING_KEPT_MS) return kept.usage;
  const started = reading.get(key) ?? readNow(companyId, login, reader, now).finally(() => reading.delete(key));
  reading.set(key, started);
  if (opts.wait) return started;
  return { ...(kept?.usage ?? NOT_READ), pending: true };
}

/** Forget a login's readings, in every folder (it was checked, signed in again, removed or switched). */
export function forgetReading(companyId: string, loginId: string): void {
  const prefix = `${companyId}:${loginId}@`;
  for (const key of [...readings.keys()]) if (key.startsWith(prefix)) readings.delete(key);
}

// ---- the view ------------------------------------------------------------------------

export interface HoldView {
  kind: TethrLimitKind;
  model: string | null;
  until: string;
}

export interface LoginView {
  id: string;
  label: string;
  /** This Mac's own login (its Claude folder is the computer's own, or tethr's own once switched: ownFolder). */
  mac: boolean;
  status: LoginStatus | null;
  /** The person it belongs to. */
  owner: { memberId: string; name: string } | null;
  /** It is the caller's own. */
  mine: boolean;
  /** The caller may check, rename, link or remove it. */
  canManage: boolean;
  /** What runs on it, in words ("Mark's chats", "Agents"). */
  usedFor: string[];
  holds: HoldView[];
  usage: LoginUsage;
  /** The command that signs it in. */
  command: string;
  /**
   * Phase 36, this computer's login only, for whoever may manage it: tethr's own
   * Claude folder for it (made or not, switched on or not, the two connector lists).
   */
  ownFolder: OwnFolderView | null;
}

export interface RunsOnRow {
  job: CompanyJob;
  label: string;
  brain: Brain;
  brainLabel: string;
  /** Agents that stay on a login though this kind of work runs on the company key, and why. */
  staying: Array<{ tag: string; why: string }>;
}

export interface UsageView {
  logins: LoginView[];
  key: {
    set: boolean;
    spentUsd: number;
    limitUsd: number;
    resetsAt: string;
    /** May a person's chat fall back to it. */
    forChats: boolean;
    personCapUsd: number;
    /** What the caller's own chats cost on it this month. */
    mineUsd: number;
  };
  onLimit: "ask" | "switch";
  /** Where each kind of company work runs (admins only). */
  runsOn: RunsOnRow[] | null;
  /** The brains a kind of work can be put on (admins only). */
  brains: Array<{ brain: Brain; label: string }> | null;
  /** This week by kind of work, from each run's record (admins only). */
  byJob: CostBucket[] | null;
  /** Every brain is out of usage, until this time. */
  allOut: { until: string } | null;
  /** The caller may change the settings, add a login for anyone and see everything. */
  admin: boolean;
}

const holdView = (hold: Hold): HoldView => ({ kind: hold.kind, model: hold.model ?? null, until: hold.until });

/** Is every brain out right now (a hold on one model isn't "out")? The earliest time one has room again. */
export function allBrainsOut(companyId: string, opts: { keyOut: Hold | null; now?: Date }): { until: string } | null {
  const now = opts.now ?? new Date();
  const holds = activeHolds(companyId, now).filter((h) => h.kind !== "model");
  const keys = [...listLogins(companyId).map((l) => brainKey({ kind: "login", loginId: l.id })), ...(companyKey() ? [brainKey(KEY_BRAIN)] : [])];
  const untils = keys.map((key) => (key === brainKey(KEY_BRAIN) && opts.keyOut ? opts.keyOut : holds.find((h) => h.brain === key))?.until ?? null);
  if (untils.some((until) => until === null)) return null;
  return { until: (untils as string[]).sort()[0]! };
}

/** For the top-bar pill: is every brain out, and until when. */
export async function brainsOut(db: Db, companyId: string, now: Date = new Date()): Promise<{ until: string } | null> {
  return allBrainsOut(companyId, { keyOut: keyBudgetHold(await keyMonth(db, companyId, now), now), now });
}

/** The logins and usage a caller may see. */
export async function usageView(db: Db, companyId: string, caller: Pick<Caller, "role" | "memberId">, opts: { now?: Date; wait?: boolean } = {}): Promise<UsageView> {
  const now = opts.now ?? new Date();
  const admin = caller.role === "admin";
  const settings = brainSettings(companyId);
  const logins = listLogins(companyId);
  const firstAdminId = (await firstAdmin(db, companyId))?.id ?? null;
  const members = await db.select({ id: tethrMembers.id, name: tethrMembers.name }).from(tethrMembers).where(eq(tethrMembers.companyId, companyId));
  const people = new Map(members.map((m) => [m.id, m.name]));
  const holds = activeHolds(companyId, now);
  const timeZone = getSetup(companyId).timezone;
  const month = await keyMonth(db, companyId, now);

  const world: BrainWorld = { logins, settings, keySet: month.set, firstAdminId, holdOf: () => null, overPersonCap: false, monthEnds: nextMonthStart(now, timeZone).toISOString() };
  const roster = admin ? await teamService(db).list(companyId) : [];
  const runsOn: RunsOnRow[] = COMPANY_JOBS.map((job) => {
    const { brain } = companyBrain(world, job, null);
    const staying = job === "agents" ? roster.flatMap((a) => { const why = companyBrain(world, job, a).staysOn; return why ? [{ tag: a.tag, why }] : []; }) : [];
    return { job, label: TETHR_JOB_LABELS[job].label, brain, brainLabel: brainLabel(companyId, brain), staying };
  });

  const visible = logins.filter((login) => admin || mayManageLogin(caller, login, firstAdminId));
  const loginViews = await Promise.all(
    visible.map(async (login): Promise<LoginView> => {
      const ownerId = loginOwner(login, firstAdminId);
      const ownerName = ownerId ? (people.get(ownerId) ?? null) : null;
      const key = brainKey({ kind: "login", loginId: login.id });
      const jobs = runsOn.filter((row) => brainKey(row.brain) === key).map((row) => row.label);
      return {
        id: login.id,
        label: login.label,
        mac: login.id === MAC_LOGIN_ID,
        status: login.status,
        owner: ownerId && ownerName ? { memberId: ownerId, name: ownerName } : null,
        mine: !!caller.memberId && ownerId === caller.memberId,
        canManage: mayManageLogin(caller, login, firstAdminId),
        usedFor: [...(ownerName ? [`${firstNameOf(ownerName) ?? ownerName}'s chats`] : []), ...jobs],
        holds: holds.filter((h) => h.brain === key).map(holdView),
        usage: await loginUsage(companyId, login, { now, wait: opts.wait }),
        command: signInCommand(login),
        ownFolder: login.id === MAC_LOGIN_ID && mayManageLogin(caller, login, firstAdminId) ? ownFolderView(companyId) : null,
      };
    }),
  );

  return {
    logins: loginViews,
    key: {
      set: month.set,
      spentUsd: month.spentUsd,
      limitUsd: month.limitUsd,
      resetsAt: month.resetsAt,
      forChats: settings.keyForChats,
      personCapUsd: settings.personMonthlyCapUsd,
      mineUsd: month.set && caller.memberId ? await keySpendUsd(db, companyId, monthStart(now, timeZone), caller.memberId) : 0,
    },
    onLimit: settings.onLimit,
    runsOn: admin ? runsOn : null,
    brains: admin ? [...logins.map((l) => ({ brain: { kind: "login", loginId: l.id } as Brain, label: l.label })), ...(month.set ? [{ brain: KEY_BRAIN, label: COMPANY_KEY_LABEL }] : [])] : null,
    byJob: admin ? (await usageCost(db, companyId, 7, now)).byJob : null,
    allOut: allBrainsOut(companyId, { keyOut: keyBudgetHold(month, now), now }),
    admin,
  };
}
