import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { TETHR_MODEL_JOBS, type TethrModelJob } from "@paperclipai/shared";
import { resolvePaperclipInstanceRoot } from "../../home-paths.js";
import { companyStore } from "../company-store.js";
import { blankedSecrets, CLAUDE_OAUTH_TOKEN } from "./child-env.js";

// Claude logins tethr can run on (phase 32). "This computer's login" is the CLI's own
// sign-in on this computer and always exists. Each added login is its own
// Claude folder under the instance (CLAUDE_CONFIG_DIR), signed in by a person
// with one command in a terminal: tethr never sees a password or a token, and
// never opens a credentials file. The store also keeps which brain each kind
// of work runs on, the company key's limits, and the holds (a brain that ran
// out, until when).

/** A brain a turn can run on: a Claude login, or the company's own API key. */
export type Brain = { kind: "login"; loginId: string } | { kind: "company_key" };

export const MAC_LOGIN_ID = "mac";
export const MAC_LOGIN_LABEL = "This computer's login";
export const COMPANY_KEY_LABEL = "The company key";
export const MAC_BRAIN: Brain = { kind: "login", loginId: MAC_LOGIN_ID };
export const KEY_BRAIN: Brain = { kind: "company_key" };
export const LOGINS_MAX = 12;
const LABEL_MAX = 40;

/** A brain as one word, for records ("login:mac", "login:3fa9c2d1", "key"). */
export function brainKey(brain: Brain): string {
  return brain.kind === "company_key" ? "key" : `login:${brain.loginId}`;
}

export function brainFromKey(key: string | null | undefined): Brain | null {
  if (key === "key") return KEY_BRAIN;
  const id = key?.startsWith("login:") ? key.slice("login:".length) : "";
  return id ? { kind: "login", loginId: id } : null;
}

export const sameBrain = (a: Brain, b: Brain): boolean => brainKey(a) === brainKey(b);

/** What `claude auth status` said about a login the last time it was checked. */
export interface LoginStatus {
  checkedAt: string;
  signedIn: boolean;
  email: string | null;
  organization: string | null;
  plan: string | null;
  /** Why it couldn't be checked (the CLI is missing, or it answered something unreadable). */
  error: string | null;
}

export interface Login {
  id: string;
  label: string;
  /** Its Claude folder; null for this Mac's own login. */
  configDir: string | null;
  /** The person it belongs to (a tethr_members id), or null. This Mac's login with nobody named is the first admin's. */
  memberId: string | null;
  /** This Mac's login: whose it was on first use (security re-review R6), so a change of admins never moves it. */
  firstOwner?: string | null;
  /** When a person was first named on it (R6): from then on only its person hands it to someone else. */
  namedAt?: string | null;
  status: LoginStatus | null;
  createdAt: string | null;
}

interface SavedLogin extends Omit<Login, "configDir" | "createdAt" | "status"> {
  configDir: string;
  createdAt: string;
  status?: LoginStatus | null;
}

export type LimitKind = "session" | "weekly" | "model" | "key_budget";

/** A brain that ran out, and until when. It lifts by itself. */
export interface Hold {
  /** brainKey of the brain on hold. */
  brain: string;
  kind: LimitKind;
  /** The one model that ran out (kind "model"): turns on other models aren't held. */
  model?: string;
  since: string;
  until: string;
  /** The admins heard about this hold (one bell and one Slack note per hold). */
  notified?: boolean;
}

/** Kinds of work the company does itself (everything but a person's own chat). */
export type CompanyJob = Exclude<TethrModelJob, "chat">;
export const COMPANY_JOBS = TETHR_MODEL_JOBS.filter((job): job is CompanyJob => job !== "chat");

export interface BrainSettings {
  /** When a brain runs out under a person's message: show the card, or run it again on the next brain. */
  onLimit: "ask" | "switch";
  /** Which brain each kind of company work runs on. A kind with no entry runs on this Mac's login, as before. */
  runsOn: Partial<Record<CompanyJob, Brain>>;
  /** What all turns on the company key may cost a month, in dollars. */
  keyMonthlyLimitUsd: number;
  /** May a person's chat fall back to the company key when they have no login with room? */
  keyForChats: boolean;
  /** What one person's chats may cost on the company key a month, in dollars. */
  personMonthlyCapUsd: number;
}

export const DEFAULT_BRAIN_SETTINGS: BrainSettings = { onLimit: "ask", runsOn: {}, keyMonthlyLimitUsd: 300, keyForChats: false, personMonthlyCapUsd: 50 };
export const BRAIN_SETTING_LIMITS = { keyMonthlyLimitUsd: 100_000, personMonthlyCapUsd: 10_000 } as const;

interface LoginsState {
  logins?: SavedLogin[];
  /** What a person changed about this Mac's login (it has no folder of its own to hold it). */
  mac?: { label?: string; memberId?: string | null; firstOwner?: string; namedAt?: string; status?: LoginStatus | null };
  holds?: Hold[];
  settings?: Partial<BrainSettings>;
  /** The company key's month and the marks (80, 100) the admins were already told about. */
  keyAlerts?: { month: string; sent: number[] };
  /** When brains were first set up here (a key, a login, this Mac's login named): never cleared, so this Mac's login stays its owner's. */
  setUpAt?: string;
  /** The month (in the setup time zone) the limit watch last saw: a new one frees the company key's monthly limit. */
  monthSeen?: string;
}

export const loginsStore = companyStore<LoginsState>("TETHR_LOGINS_FILE", "tethr-logins.json");

export class LoginInputError extends Error {}

// ---- folders ----------------------------------------------------------------------

/** Where added logins keep their Claude folders. Tests set TETHR_LOGINS_DIR; a test that doesn't never touches the instance. */
export function loginsRoot(): string {
  if (process.env.TETHR_LOGINS_DIR) return process.env.TETHR_LOGINS_DIR;
  if (process.env.VITEST) return path.join(os.tmpdir(), `tethr-logins-test-${process.pid}`);
  return path.resolve(resolvePaperclipInstanceRoot(), "logins");
}

/** The CLI's own folder on this computer (where this Mac's login and the installed skills live). */
export function defaultClaudeDir(): string {
  return process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), ".claude");
}

/** A path inside double quotes for a shell command a person pastes. */
function shellQuoted(text: string): string {
  return `"${text.replace(/(["\\$`])/g, "\\$1")}"`;
}

const inFolder = (login: Pick<Login, "configDir">, command: string) => (login.configDir ? `CLAUDE_CONFIG_DIR=${shellQuoted(login.configDir)} ${command}` : command);

/** The one command a person runs in a terminal to sign this login in. */
export const signInCommand = (login: Pick<Login, "configDir">): string => inFolder(login, "claude auth login");
/** How to sign it out again (tethr only forgets a login; it never deletes its folder). */
export const signOutCommand = (login: Pick<Login, "configDir">): string => inFolder(login, "claude auth logout");

// ---- reading ----------------------------------------------------------------------

function macLogin(state: LoginsState): Login {
  return {
    id: MAC_LOGIN_ID,
    label: state.mac?.label || MAC_LOGIN_LABEL,
    configDir: null,
    memberId: state.mac?.memberId ?? null,
    ...(state.mac?.firstOwner ? { firstOwner: state.mac.firstOwner } : {}),
    ...(state.mac?.namedAt ? { namedAt: state.mac.namedAt } : {}),
    status: state.mac?.status ?? null,
    createdAt: null,
  };
}

/** Every login: this Mac's first, then the added ones, oldest first. */
export function listLogins(companyId: string): Login[] {
  const state = loginsStore.get(companyId);
  return [macLogin(state), ...(state.logins ?? []).map((l) => ({ ...l, status: l.status ?? null }))];
}

export function getLogin(companyId: string, id: string): Login | null {
  return listLogins(companyId).find((l) => l.id === id) ?? null;
}

export function brainSettings(companyId: string): BrainSettings {
  const saved = loginsStore.get(companyId).settings ?? {};
  return { ...DEFAULT_BRAIN_SETTINGS, ...saved, runsOn: { ...(saved.runsOn ?? {}) } };
}

/** The company's own API key, or null when none is set. Read on demand, so a key saved on the Environment page works at once. */
export function companyKey(): string | null {
  return process.env.TETHR_COMPANY_API_KEY?.trim() || null;
}

/** A brain's name, as people see it. */
export function brainLabel(companyId: string, brain: Brain): string {
  if (brain.kind === "company_key") return COMPANY_KEY_LABEL;
  return getLogin(companyId, brain.loginId)?.label ?? "A login that was removed";
}

// ---- adding, changing, removing --------------------------------------------------

function cleanLabel(raw: unknown): string {
  const label = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, LABEL_MAX) : "";
  if (!label) throw new LoginInputError("Give the login a name, like \"Team\" or a person's first name.");
  return label;
}

/**
 * Add a login: make its folder (mode 700) with the installed skills linked in,
 * so the playbooks still load, and return the command that signs it in.
 */
export async function addLogin(companyId: string, input: { label: unknown; memberId: string | null }): Promise<{ login: Login; command: string }> {
  const label = cleanLabel(input.label);
  const existing = listLogins(companyId);
  if (existing.length >= LOGINS_MAX) throw new LoginInputError(`tethr keeps at most ${LOGINS_MAX} logins. Remove one first.`);
  if (existing.some((l) => l.label.toLowerCase() === label.toLowerCase())) throw new LoginInputError(`There is already a login called ${label}.`);
  const id = crypto.randomBytes(4).toString("hex");
  const configDir = path.join(loginsRoot(), `claude-${id}`);
  await fsp.mkdir(configDir, { recursive: true, mode: 0o700 });
  await fsp.chmod(configDir, 0o700);
  await linkSkills(configDir);
  const createdAt = new Date().toISOString();
  const saved: SavedLogin = { id, label, configDir, memberId: input.memberId, ...(input.memberId ? { namedAt: createdAt } : {}), createdAt };
  await loginsStore.update(companyId, (s) => ({ ...s, logins: [...(s.logins ?? []), saved], setUpAt: s.setUpAt ?? saved.createdAt }));
  const login: Login = { ...saved, status: null };
  return { login, command: signInCommand(login) };
}

/** Link the skills installed for this computer's Claude into a login's folder. Without them the login still works. */
async function linkSkills(configDir: string): Promise<void> {
  const source = path.join(defaultClaudeDir(), "skills");
  try {
    await fsp.access(source);
    await fsp.symlink(source, path.join(configDir, "skills"), "dir");
  } catch {
    // No skills installed here, or the link is already there.
  }
}

/** Rename a login, or say whose it is. A field left out is untouched. */
export async function updateLogin(companyId: string, id: string, patch: { label?: unknown; memberId?: string | null }): Promise<Login> {
  if (!getLogin(companyId, id)) throw new LoginInputError("That login isn't in tethr.");
  const label = patch.label === undefined ? undefined : cleanLabel(patch.label);
  const now = new Date().toISOString();
  await loginsStore.update(companyId, (s) => {
    const change = { ...(label !== undefined ? { label } : {}), ...(patch.memberId !== undefined ? { memberId: patch.memberId } : {}) };
    if (id === MAC_LOGIN_ID) {
      const mac = { ...(s.mac ?? {}), ...change, ...(patch.memberId ? { namedAt: s.mac?.namedAt ?? now } : {}) };
      return { ...s, mac, ...(patch.memberId ? { setUpAt: s.setUpAt ?? now } : {}) };
    }
    return { ...s, logins: (s.logins ?? []).map((l) => (l.id === id ? { ...l, ...change, ...(patch.memberId ? { namedAt: l.namedAt ?? now } : {}) } : l)) };
  });
  return getLogin(companyId, id)!;
}

/**
 * Forget a login. Its folder stays where it is, still signed in: the result
 * says how to sign it out. Work that ran on it goes back to this Mac's login.
 */
export async function removeLogin(companyId: string, id: string): Promise<{ removed: Login; signOut: string; folder: string }> {
  if (id === MAC_LOGIN_ID) throw new LoginInputError("This computer's login is the Claude login of the computer tethr runs on: it can't be removed from tethr.");
  const login = getLogin(companyId, id);
  if (!login?.configDir) throw new LoginInputError("That login isn't in tethr.");
  const key = brainKey({ kind: "login", loginId: id });
  await loginsStore.update(companyId, (s) => ({
    ...s,
    logins: (s.logins ?? []).filter((l) => l.id !== id),
    holds: (s.holds ?? []).filter((h) => h.brain !== key),
    settings: { ...(s.settings ?? {}), runsOn: Object.fromEntries(Object.entries(s.settings?.runsOn ?? {}).filter(([, brain]) => brainKey(brain) !== key)) },
  }));
  return { removed: login, signOut: signOutCommand(login), folder: login.configDir };
}

/** Were brains ever set up here? Then this Mac's login is its owner's alone, whatever is linked or removed later. */
export function brainsWereSetUp(companyId: string): boolean {
  return !!loginsStore.get(companyId).setUpAt;
}

/** Remember that brains were set up (the first time a turn finds the company key, say). */
export async function markBrainsSetUp(companyId: string, now: Date = new Date()): Promise<void> {
  await loginsStore.update(companyId, (s) => (s.setUpAt ? s : { ...s, setUpAt: now.toISOString() }));
}

// ---- who may touch a login ---------------------------------------------------------

/**
 * The person a login belongs to. This Mac's login with nobody named is whoever was the
 * first admin when it was first used (security re-review R6), else the first admin now.
 */
export function loginOwner(login: Pick<Login, "id" | "memberId" | "firstOwner">, firstAdminId: string | null): string | null {
  return login.memberId ?? (login.id === MAC_LOGIN_ID ? (login.firstOwner ?? firstAdminId) : null);
}

/**
 * Pin this Mac's login to the person it belongs to on first use (security re-review R6):
 * demoting that admin later never hands it, its connectors and its conversations, to
 * whoever is first admin next. It isn't naming it (brains don't count as set up by this).
 */
export async function pinMacOwner(companyId: string, memberId: string): Promise<void> {
  if (loginsStore.get(companyId).mac?.firstOwner) return;
  await loginsStore.update(companyId, (s) => (s.mac?.firstOwner ? s : { ...s, mac: { ...(s.mac ?? {}), firstOwner: memberId } }));
}

/** An admin manages every login; anyone else only their own. */
export function mayManageLogin(who: { role: string; memberId: string | null }, login: Pick<Login, "id" | "memberId" | "firstOwner">, firstAdminId: string | null): boolean {
  if (who.role === "admin") return true;
  return who.role === "member" && !!who.memberId && loginOwner(login, firstAdminId) === who.memberId;
}

// ---- checking a sign-in -------------------------------------------------------------

/** Runs `claude auth status --json` for one login's folder and returns what it printed. */
export type AuthStatusRunner = (configDir: string | null) => Promise<string>;

let authStatusRunner: AuthStatusRunner | null = null;

/** Tests only: stand in for the CLI. Null goes back to "never under tests". */
export function setAuthStatusRunnerForTests(runner: AuthStatusRunner | null): void {
  authStatusRunner = runner;
}

const CHECK_TIMEOUT_MS = 10_000;

/** The environment for a check: the server's, without its secrets, pointed at the login's folder. */
export function loginProcessEnv(configDir: string | null): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...blankedSecrets(), ANTHROPIC_API_KEY: "" };
  if (configDir) {
    env.CLAUDE_CONFIG_DIR = configDir;
    env[CLAUDE_OAUTH_TOKEN] = "";
  } else if (process.env[CLAUDE_OAUTH_TOKEN]) {
    env[CLAUDE_OAUTH_TOKEN] = process.env[CLAUDE_OAUTH_TOKEN];
  }
  return env;
}

const runAuthStatus: AuthStatusRunner = (configDir) =>
  new Promise((resolve, reject) => {
    execFile(process.env.TETHR_CLAUDE_CODE_BIN || "claude", ["auth", "status", "--json"], { env: loginProcessEnv(configDir), timeout: CHECK_TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      // A login that isn't signed in exits non-zero and still prints its status.
      if (stdout?.trim()) resolve(stdout);
      else reject(err ?? new Error("claude auth status printed nothing"));
    });
  });

const textOrNull = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim().slice(0, 120) : null);

/** Read what `claude auth status --json` printed. Only whether it is signed in, the email, the organization and the plan are kept. */
export function parseAuthStatus(stdout: string, now: Date = new Date()): LoginStatus {
  const base = { checkedAt: now.toISOString(), email: null, organization: null, plan: null, error: null };
  try {
    const raw = JSON.parse(stdout) as Record<string, unknown>;
    return {
      ...base,
      signedIn: raw.loggedIn === true,
      email: textOrNull(raw.email),
      organization: textOrNull(raw.orgName ?? raw.organizationName ?? raw.organization),
      plan: textOrNull(raw.subscriptionType ?? raw.plan),
    };
  } catch {
    const signedIn = /logged in/i.test(stdout) && !/not logged in/i.test(stdout);
    return { ...base, signedIn, error: signedIn ? null : "Claude's answer couldn't be read." };
  }
}

const MISSING_CLI = "Claude Code isn't installed on this computer (the claude command wasn't found).";

/** Ask the CLI whether a login is signed in, and keep what it says. Never runs under tests unless a test stands in for the CLI. */
export async function checkLogin(companyId: string, id: string, now: Date = new Date()): Promise<Login> {
  const login = getLogin(companyId, id);
  if (!login) throw new LoginInputError("That login isn't in tethr.");
  const runner = authStatusRunner ?? (process.env.VITEST ? null : runAuthStatus);
  if (!runner) return login;
  let status: LoginStatus;
  try {
    status = parseAuthStatus(await runner(login.configDir), now);
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException)?.code === "ENOENT";
    status = { checkedAt: now.toISOString(), signedIn: false, email: null, organization: null, plan: null, error: missing ? MISSING_CLI : "tethr couldn't ask Claude whether it's signed in." };
  }
  await saveStatus(companyId, id, status);
  return { ...login, status };
}

async function saveStatus(companyId: string, id: string, status: LoginStatus): Promise<void> {
  await loginsStore.update(companyId, (s) =>
    id === MAC_LOGIN_ID ? { ...s, mac: { ...(s.mac ?? {}), status } } : { ...s, logins: (s.logins ?? []).map((l) => (l.id === id ? { ...l, status } : l)) },
  );
}

/** How old this Mac's login's status may be before the setup page asks again. */
const MAC_STATUS_KEPT_MS = 10 * 60 * 1000;

/** Check this Mac's login when it was never checked, or not lately (the setup page's "Claude is signed in" row). */
export async function refreshMacLogin(companyId: string, now: Date = new Date()): Promise<void> {
  const checkedAt = getLogin(companyId, MAC_LOGIN_ID)?.status?.checkedAt;
  if (checkedAt && now.getTime() - new Date(checkedAt).getTime() < MAC_STATUS_KEPT_MS) return;
  await checkLogin(companyId, MAC_LOGIN_ID, now);
}

/** A turn on this login said its sign-in expired: remember it, so the app can say so before the next check. */
export async function markSignedOut(companyId: string, id: string, now: Date = new Date()): Promise<void> {
  const login = getLogin(companyId, id);
  if (!login) return;
  await saveStatus(companyId, id, { ...(login.status ?? { email: null, organization: null, plan: null, error: null }), checkedAt: now.toISOString(), signedIn: false });
}

// ---- settings ------------------------------------------------------------------------

function cleanBrain(raw: unknown, companyId: string): Brain | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.kind === "company_key") return KEY_BRAIN;
  if (r.kind === "login" && typeof r.loginId === "string" && getLogin(companyId, r.loginId)) return { kind: "login", loginId: r.loginId };
  return null;
}

function dollars(raw: unknown, max: number): number | null {
  const n = Number(raw);
  return raw !== null && raw !== "" && Number.isFinite(n) && n >= 1 && n <= max ? Math.round(n) : null;
}

/** A change to the settings. In `runsOn`, null puts a kind of work back on this Mac's login. */
export type BrainSettingsPatch = Partial<Omit<BrainSettings, "runsOn">> & { runsOn?: Partial<Record<CompanyJob, Brain | null>> };

/** What an admin sent from the Accounts card: only the parts that are well formed are kept. */
export function sanitizeBrainSettings(companyId: string, body: Record<string, unknown>): BrainSettingsPatch {
  const patch: BrainSettingsPatch = {};
  if (body.onLimit === "ask" || body.onLimit === "switch") patch.onLimit = body.onLimit;
  if (typeof body.keyForChats === "boolean") patch.keyForChats = body.keyForChats;
  const limit = dollars(body.keyMonthlyLimitUsd, BRAIN_SETTING_LIMITS.keyMonthlyLimitUsd);
  if (limit !== null) patch.keyMonthlyLimitUsd = limit;
  const cap = dollars(body.personMonthlyCapUsd, BRAIN_SETTING_LIMITS.personMonthlyCapUsd);
  if (cap !== null) patch.personMonthlyCapUsd = cap;
  if (body.runsOn && typeof body.runsOn === "object") {
    const runsOn: Partial<Record<CompanyJob, Brain | null>> = {};
    for (const job of COMPANY_JOBS) {
      if (!(job in body.runsOn)) continue;
      const brain = cleanBrain((body.runsOn as Record<string, unknown>)[job], companyId);
      // This Mac's login is what a kind of work runs on with no entry.
      runsOn[job] = brain && !sameBrain(brain, MAC_BRAIN) ? brain : null;
    }
    patch.runsOn = runsOn;
  }
  return patch;
}

export async function updateBrainSettings(companyId: string, patch: BrainSettingsPatch): Promise<BrainSettings> {
  await loginsStore.update(companyId, (s) => {
    const runsOn = { ...(s.settings?.runsOn ?? {}) };
    for (const [job, brain] of Object.entries(patch.runsOn ?? {}) as Array<[CompanyJob, Brain | null]>) {
      if (brain) runsOn[job] = brain;
      else delete runsOn[job];
    }
    return { ...s, settings: { ...(s.settings ?? {}), ...patch, runsOn } };
  });
  return brainSettings(companyId);
}
