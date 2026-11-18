import { HOUR, MINUTE } from "../time.js";

// The health checks an outside pinger and the Integrations page read (phase 34).
// Each check is a name, ok / warn / bad and one plain sentence. Every function
// here is pure: it takes the facts and answers. observability.ts gathers them.
//
// The sentences are served on a public address, so they never carry a path, a
// person's name, an email, or anything somebody wrote: counts and states only.

export type HealthStatus = "ok" | "warn" | "bad";

export interface HealthCheck {
  key: string;
  name: string;
  status: HealthStatus;
  /** One plain sentence. */
  detail: string;
}

/** How far back the chat check looks. */
export const CHAT_WINDOW_MINUTES = 30;
/** A backup is made every hour: past this it is late, past the next it has stopped. */
export const BACKUP_LATE_MS = 90 * MINUTE;
export const BACKUP_STOPPED_MS = 3 * HOUR;

const check = (key: string, name: string, status: HealthStatus, detail: string): HealthCheck => ({ key, name, status, detail });
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "12 minutes", "2 hours", "3 days". */
export function durationWords(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / MINUTE));
  if (minutes < 60) return count(Math.max(1, minutes), "minute");
  const hours = Math.round(minutes / 60);
  return hours < 48 ? count(hours, "hour") : count(Math.round(hours / 24), "day");
}

export function databaseCheck(answers: boolean): HealthCheck {
  return answers
    ? check("database", "Database", "ok", "The database answers.")
    : check("database", "Database", "bad", "The database isn't answering, so nothing can be read or saved.");
}

export function claudeCliCheck(found: boolean): HealthCheck {
  return found
    ? check("claude_cli", "Claude CLI", "ok", "The Claude CLI is installed where tethr can run it.")
    : check("claude_cli", "Claude CLI", "bad", "The Claude CLI can't be found, so no chat turn can run.");
}

export interface BrainFacts {
  /** Claude logins tethr knows. */
  logins: number;
  /** Logins whose last check said they were signed out. */
  signedOut: number;
  /** A company key is set. */
  keySet: boolean;
  /** Logins or keys held by a usage limit right now. */
  onHold: number;
  /** Every login and key is out of usage, at some company. */
  allOut: boolean;
}

/**
 * The brains: is there a signed-in way to reach Claude, and is any of them out of
 * usage. Signed out everywhere is bad: it needs a person. Out of usage is a
 * warning even when every brain is out: it lifts by itself, and the admins
 * already hear once per limit (assistant/brains.ts), so an outside pinger
 * shouldn't call tethr down each time a session limit is reached.
 */
export function brainsCheck(facts: BrainFacts): HealthCheck {
  const name = "Claude logins and usage";
  if (facts.logins > 0 && facts.signedOut >= facts.logins && !facts.keySet) {
    return check("brains", name, "bad", "Claude is signed out, so no chat turn can run until someone signs in again.");
  }
  if (facts.allOut) return check("brains", name, "warn", "Every Claude login and key is out of usage, so nothing runs until a limit resets.");
  if (facts.signedOut > 0) return check("brains", name, "warn", `${count(facts.signedOut, "Claude login")} ${facts.signedOut === 1 ? "is" : "are"} signed out.`);
  if (facts.onHold > 0) {
    return check("brains", name, "warn", `${count(facts.onHold, "Claude login or key", "Claude logins or keys")} ${facts.onHold === 1 ? "is" : "are"} out of usage until a limit resets.`);
  }
  return check("brains", name, "ok", "No Claude login is signed out or out of usage.");
}

export interface TurnCounts {
  /** Chat turns that finished in the window. */
  total: number;
  /** Those that failed (a usage limit and a restart don't count). */
  failed: number;
}

export function chatCheck(turns: TurnCounts, windowMinutes = CHAT_WINDOW_MINUTES): HealthCheck {
  const window = `the last ${windowMinutes} minutes`;
  if (turns.total === 0) return check("chat", "Chat turns", "ok", `No chat turn finished in ${window}.`);
  if (turns.failed === 0) return check("chat", "Chat turns", "ok", `${count(turns.total, "chat turn")} finished in ${window} and none failed.`);
  const mostFail = turns.failed >= 3 && turns.failed * 2 >= turns.total;
  return check("chat", "Chat turns", mostFail ? "bad" : "warn", `${turns.failed} of ${count(turns.total, "chat turn")} failed in ${window}.`);
}

export interface SlackFacts {
  /** A bot token is set: tethr can post. */
  botToken: boolean;
  /** An app token is set: tethr listens over Socket Mode. */
  socketMode: boolean;
  socketConnected: boolean;
  /** The server started moments ago, so a connection may still be on its way. */
  starting: boolean;
  /** A signing secret is set: the Events address checks who is calling. */
  signingSecret: boolean;
  /** Phase 35: Slack refused tethr's last file upload for a missing permission (files:write). */
  filesBlocked?: boolean;
}

/** What the Slack check says when everything else is fine but files can't go. */
export const SLACK_FILES_BLOCKED = "Slack can't receive files: add the files:write scope.";

export function slackCheck(facts: SlackFacts): HealthCheck {
  if (!facts.botToken) return check("slack", "Slack", "warn", "Slack isn't connected, so alerts and reports reach only the bell in tethr.");
  const ok = (detail: string) => (facts.filesBlocked ? check("slack", "Slack", "warn", SLACK_FILES_BLOCKED) : check("slack", "Slack", "ok", detail));
  if (facts.socketMode) {
    if (facts.socketConnected) return ok("Slack is connected: tethr can post and hears messages.");
    if (facts.starting) return check("slack", "Slack", "warn", "Slack is still connecting after a restart.");
    return check("slack", "Slack", "bad", "The connection to Slack is down, so tethr can't hear messages sent there.");
  }
  if (facts.signingSecret) return ok("tethr can post to Slack, and Slack's events are checked with the signing secret.");
  return check("slack", "Slack", "warn", "tethr can post to Slack but can't hear it: no app token or signing secret is set.");
}

export function driveCheck(facts: { configured: boolean; reachable: boolean }): HealthCheck {
  if (!facts.configured) return check("drive", "Drive folder", "ok", "No shared Drive folder is set, so files stay in tethr.");
  return facts.reachable
    ? check("drive", "Drive folder", "ok", "The shared Drive folder is reachable.")
    : check("drive", "Drive folder", "bad", "The shared Drive folder can't be reached, so files tethr saves aren't syncing.");
}

export function storesCheck(facts: { lost: number; mirrored: boolean }): HealthCheck {
  const name = "tethr's own files";
  if (facts.lost > 0) {
    const one = facts.lost === 1;
    return check("stores", name, "bad", `${facts.lost} of tethr's own files couldn't be read and ${one ? "is" : "are"} failing safe until an admin clears ${one ? "it" : "them"} on the Integrations page.`);
  }
  if (!facts.mirrored) return check("stores", name, "warn", "tethr's own files aren't being copied to the database right now.");
  return check("stores", name, "ok", "tethr's own files are readable and copied to the database.");
}

export interface BackupFacts {
  /** When the newest backup was written (ISO), or null when there is none. */
  lastAt: string | null;
  /** Whether a copy leaves this computer: no folder set, copying, or the copy is failing. */
  copy: "none" | "ok" | "failing";
}

export function backupCheck(facts: BackupFacts, now: Date = new Date()): HealthCheck {
  if (!facts.lastAt) return check("backup", "Backups", "warn", "No backup has been made yet. One is made every hour.");
  const age = now.getTime() - new Date(facts.lastAt).getTime();
  const old = `The last backup is ${durationWords(age)} old; one should be made every hour.`;
  if (age > BACKUP_STOPPED_MS) return check("backup", "Backups", "bad", old);
  if (age > BACKUP_LATE_MS) return check("backup", "Backups", "warn", old);
  const when = `The last backup was ${durationWords(age)} ago`;
  if (facts.copy === "failing") return check("backup", "Backups", "warn", `${when}, but copying it off this computer is failing.`);
  if (facts.copy === "none") return check("backup", "Backups", "warn", `${when}, but backups stay on this computer.`);
  return check("backup", "Backups", "ok", `${when}, and a copy leaves this computer.`);
}

export function agentsCheck(facts: { companies: number; paused: number }): HealthCheck {
  if (facts.paused === 0) return check("agents", "Agents", "ok", "The agents aren't paused.");
  const where = facts.companies > 1 ? ` at ${facts.paused} of ${facts.companies} companies` : "";
  return check("agents", "Agents", "warn", `The agents are paused${where}: no scheduled work or chat turn runs until someone resumes them.`);
}

/** The worst status among the checks. */
export function overallStatus(checks: HealthCheck[]): HealthStatus {
  if (checks.some((c) => c.status === "bad")) return "bad";
  return checks.some((c) => c.status === "warn") ? "warn" : "ok";
}
