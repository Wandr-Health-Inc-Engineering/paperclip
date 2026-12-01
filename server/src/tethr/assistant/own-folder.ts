import { spawn } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Db } from "@paperclipai/db";
import { logFailure } from "../best-effort.js";
import * as chats from "../chats.js";
import type { ChangeBy } from "../facts/who.js";
import { startWaitingWork } from "./brains.js";
import { clearHolds } from "./limits.js";
import {
  askAuthStatus,
  brainKey,
  checkLogin,
  computerFolderStatus,
  getOwnFolder,
  linkSkills,
  LoginInputError,
  loginProcessEnv,
  loginsRoot,
  MAC_BRAIN,
  MAC_LOGIN_ID,
  OWN_FOLDER_NAME,
  signInCommand,
  updateOwnFolder,
  type LoginStatus,
  type OwnFolder,
} from "./logins.js";
import { parseMcpList, type ConnectorsReading } from "./mcp-list.js";

// Phase 36: tethr's own Claude sign-in for this computer's login, apart from the
// person's own Claude Code work. Every tethr turn used to run on the computer's
// default Claude folder, the same sign-in its owner uses for their own work. Here
// tethr gets a folder of its own (`<logins>/claude-tethr`), signed in once by a
// person in a terminal (the browser lets them pick the organization: a Team
// account, say), checked, compared connector by connector with the computer's own
// sign-in, and switched on.
//
// Switched on, this computer's login IS that folder (logins.ts macLogin): every
// turn that ran on it (agents, lent connections, teammates' chats, schedules, Sage)
// moves together, and nothing else about brains changes. Its saved conversations
// and holds start over at a switch either way; a turn already running finishes
// where it started. Switching back leaves the folder and its sign-in in place.
//
// tethr never takes a password or a token and never opens a credentials file: the
// person runs the sign-in command, and tethr asks the CLI what it says.

export const OWN_FOLDER_SIGN_IN_NOTE =
  "Run this in Terminal. In the browser, pick the organization tethr should use (your Team account). Your own Claude Code stays signed in as it is.";
export const OWN_FOLDER_NOT_MADE = "tethr has no folder of its own yet. Make it first.";
export const OWN_FOLDER_NOT_SIGNED_IN = "tethr's own folder isn't signed in yet. Run the sign-in command in Terminal, then press Check.";

/** Where tethr's own folder for this computer's login is made. */
export function ownFolderPath(): string {
  return path.join(loginsRoot(), OWN_FOLDER_NAME);
}

function folderOrRefuse(companyId: string): OwnFolder {
  const folder = getOwnFolder(companyId);
  if (!folder) throw new LoginInputError(OWN_FOLDER_NOT_MADE);
  return folder;
}

/**
 * Make tethr's own folder (mode 700, the installed skills linked in like an added
 * login's) when it isn't there, and record it, switched off. Asking again is safe:
 * the record and its sign-in stay as they are, and a folder deleted by hand is made
 * again (signed out).
 */
export async function makeOwnFolder(companyId: string, now: Date = new Date()): Promise<{ folder: OwnFolder; command: string; note: string }> {
  const dir = getOwnFolder(companyId)?.dir ?? ownFolderPath();
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  await fsp.chmod(dir, 0o700);
  await linkSkills(dir);
  const at = now.toISOString();
  const folder = (await updateOwnFolder(companyId, (known) => known ?? { dir, on: false, status: null, connectors: null, computerConnectors: null, createdAt: at, since: at }))!;
  return { folder, command: signInCommand({ configDir: folder.dir }), note: OWN_FOLDER_SIGN_IN_NOTE };
}

/** Ask the CLI whether tethr's own folder is signed in (email, organization, plan), and keep what it says. */
export async function checkOwnFolder(companyId: string, now: Date = new Date()): Promise<OwnFolder> {
  const folder = folderOrRefuse(companyId);
  const status = await askAuthStatus(folder.dir, now);
  if (!status) return folder;
  return (await updateOwnFolder(companyId, (known) => (known && known.dir === folder.dir ? { ...known, status } : known))) ?? folder;
}

// ---- connectors -----------------------------------------------------------------------

/** Runs `claude mcp list` in one Claude folder (null: the computer's default folder) and returns what it printed. */
export type McpListRunner = (configDir: string | null) => Promise<string>;

let mcpListRunner: McpListRunner | null = null;
/** Readings on their way, by company and folder, so two presses ask the CLI once. */
const inFlight = new Map<string, Promise<void>>();

/** Tests only: stand in for the CLI. Null goes back to "never under tests". */
export function setMcpListRunnerForTests(runner: McpListRunner | null): void {
  mcpListRunner = runner;
  inFlight.clear();
}

/** `claude mcp list` asks every server it knows: a slow one can take most of a minute. */
const MCP_LIST_TIMEOUT_MS = 90_000;
const OUTPUT_MAX = 1024 * 1024;

const runMcpList: McpListRunner = (configDir) =>
  new Promise((resolve, reject) => {
    // An empty folder to stand in: no project's own servers are listed. No model is called.
    const child = spawn(process.env.TETHR_CLAUDE_CODE_BIN || "claude", ["mcp", "list"], { env: loginProcessEnv(configDir), cwd: os.tmpdir(), stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("Claude took too long to list its connectors."));
    }, MCP_LIST_TIMEOUT_MS);
    child.stdout.on("data", (chunk: Buffer) => {
      if (out.length < OUTPUT_MAX) out += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", () => {
      clearTimeout(timer);
      if (out.trim()) resolve(out);
      else reject(new Error("Claude printed no connectors."));
    });
  });

type Which = "own" | "computer";
const flightKey = (companyId: string, which: Which) => `${companyId}:${which}`;

async function readOne(companyId: string, which: Which, dir: string | null, runner: McpListRunner, now: Date): Promise<void> {
  const readAt = now.toISOString();
  let reading: ConnectorsReading;
  try {
    const servers = parseMcpList(await runner(dir));
    reading = servers ? { readAt, servers, error: null } : { readAt, servers: null, error: "Claude's list of connectors couldn't be read." };
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException)?.code === "ENOENT";
    reading = { readAt, servers: null, error: missing ? "Claude Code isn't installed on this computer (the claude command wasn't found)." : "Claude couldn't list its connectors just now. Try again." };
  }
  await updateOwnFolder(companyId, (known) => {
    if (!known) return known;
    if (which === "computer") return { ...known, computerConnectors: reading };
    return known.dir === dir ? { ...known, connectors: reading } : known;
  });
}

/**
 * Read which connectors tethr's own folder has, and the same for the computer's
 * own default folder, side by side. Asking takes up to a minute, so the readings
 * carry on in the background and land in the record (`connectorsPending` says
 * they're on their way). Under tests nothing runs unless a test stands in for the CLI.
 * This is the one read of the default folder a switched-on folder still makes: a
 * person asks for it, to compare, and it calls no model.
 */
export function readConnectors(companyId: string, now: Date = new Date()): { started: boolean } {
  const folder = folderOrRefuse(companyId);
  const runner = mcpListRunner ?? (process.env.VITEST ? null : runMcpList);
  if (!runner) return { started: false };
  for (const [which, dir] of [
    ["own", folder.dir],
    ["computer", null],
  ] as const) {
    const key = flightKey(companyId, which);
    if (inFlight.has(key)) continue;
    const reading = readOne(companyId, which, dir, runner, now)
      .catch(logFailure("reading a Claude folder's connectors", { companyId }))
      .finally(() => inFlight.delete(key));
    inFlight.set(key, reading);
  }
  return { started: true };
}

/** A connector reading is on its way. */
export function connectorsPending(companyId: string): boolean {
  return inFlight.has(flightKey(companyId, "own")) || inFlight.has(flightKey(companyId, "computer"));
}

/** Tests: wait for the readings on their way. */
export async function connectorsRead(companyId: string): Promise<void> {
  await Promise.all([inFlight.get(flightKey(companyId, "own")), inFlight.get(flightKey(companyId, "computer"))]);
}

// ---- switching ------------------------------------------------------------------------

/** "Wandr Team, team plan": an account's organization and plan, nothing else (never its email). */
export function accountWords(status: LoginStatus | null): string {
  return [status?.organization, status?.plan ? `${status.plan} plan` : null].filter(Boolean).join(", ");
}

const inBrackets = (words: string) => (words ? ` (${words})` : "");

export interface SwitchResult {
  folder: OwnFolder;
  /** It was switched (false: it already was where it was asked to be). */
  changed: boolean;
  /** Saved conversations on this computer's login that start over. */
  sessionsStartedOver: number;
}

/**
 * Move this computer's login onto tethr's own folder, or back to the computer's own
 * default folder. On only when the folder answers signed in, now. Either way: the
 * conversations saved on this computer's login start over (their transcripts are in
 * the folder it leaves; the next turn in each chat gets the recap), its holds and
 * usage reading go (the other account has its own limits), and the change feed
 * records who switched and to what organization and plan. Work that waited on a
 * hold may start. Who owns the login, who it is lent from, and whether brains were
 * set up don't change.
 */
export async function switchOwnFolder(db: Db, companyId: string, input: { on: boolean; by: ChangeBy; now?: Date }): Promise<SwitchResult> {
  const now = input.now ?? new Date();
  let folder = folderOrRefuse(companyId);
  if (input.on) {
    folder = await checkOwnFolder(companyId, now);
    if (!folder.status?.signedIn) throw new LoginInputError(OWN_FOLDER_NOT_SIGNED_IN);
  }
  if (folder.on === input.on) return { folder, changed: false, sessionsStartedOver: 0 };
  const own = accountWords(folder.status);
  const computer = accountWords(computerFolderStatus(companyId));
  const switched = (await updateOwnFolder(companyId, (known) => (known ? { ...known, on: input.on, since: now.toISOString() } : known)))!;
  const sessionsStartedOver = await chats.clearSessionsOnBrain(companyId, brainKey(MAC_BRAIN));
  await clearHolds(companyId, MAC_BRAIN);
  // What loaded on the other sign-in says nothing about this one: the next turn is the evidence.
  const { forgetLoadedOnLogin } = await import("../connections/loans.js");
  await forgetLoadedOnLogin(companyId, MAC_LOGIN_ID).catch(logFailure("forgetting what loaded on this computer's login", { companyId }));
  // Back on the computer's own sign-in: see whether it is still signed in.
  if (!input.on) await checkLogin(companyId, MAC_LOGIN_ID, now).catch(logFailure("checking this computer's own Claude sign-in", { companyId }));
  const { recordChangeSafely } = await import("../facts/changes.js");
  await recordChangeSafely(db, companyId, {
    by: input.by,
    how: "by_hand",
    kind: "setting",
    subject: "This computer's login",
    ...(input.on
      ? {
          from: `the computer's own Claude Code sign-in${inBrackets(computer)}`,
          to: `tethr's own sign-in${inBrackets(own)}`,
          summary: `moved this computer's login onto tethr's own Claude sign-in${inBrackets(own)}: its saved conversations start over, and the computer's own Claude Code sign-in isn't touched`,
        }
      : {
          from: `tethr's own sign-in${inBrackets(own)}`,
          to: `the computer's own Claude Code sign-in${inBrackets(computer)}`,
          summary: `moved this computer's login back to the computer's own Claude Code sign-in${inBrackets(computer)}: its saved conversations start over, and tethr's own sign-in stays in its folder`,
        }),
    meta: { ownFolder: input.on },
    at: now,
  });
  await startWaitingWork(db, companyId, now);
  return { folder: switched, changed: true, sessionsStartedOver };
}

// ---- the view --------------------------------------------------------------------------

export interface OwnFolderView {
  /** tethr's own folder is made. */
  made: boolean;
  /** This computer's login runs in it. */
  on: boolean;
  /** When it was last switched on or off. */
  since: string | null;
  /** tethr's own folder's sign-in, the last time it was checked. */
  status: LoginStatus | null;
  /** The computer's own Claude Code sign-in (its default folder), the last time it was checked. */
  computerStatus: LoginStatus | null;
  /** The command that signs tethr's own folder in (null until it is made). */
  command: string | null;
  note: string;
  connectors: { own: ConnectorsReading | null; computer: ConnectorsReading | null; pending: boolean };
}

export function ownFolderView(companyId: string): OwnFolderView {
  const folder = getOwnFolder(companyId);
  return {
    made: !!folder,
    on: !!folder?.on,
    since: folder?.since ?? null,
    status: folder?.status ?? null,
    computerStatus: computerFolderStatus(companyId),
    command: folder ? signInCommand({ configDir: folder.dir }) : null,
    note: OWN_FOLDER_SIGN_IN_NOTE,
    connectors: { own: folder?.connectors ?? null, computer: folder?.computerConnectors ?? null, pending: connectorsPending(companyId) },
  };
}
