import type { Db } from "@paperclipai/db";
import { companies } from "@paperclipai/db";
import { logger } from "../../middleware/logger.js";
import { logFailure } from "../best-effort.js";
import { HOUR } from "../time.js";
import type { HealthCheck } from "./checks.js";

// Alerts that reach people (phase 34): one bell for the admins in tethr and, once
// an admin switched it on (the Health card), one post in tethr's Slack channel, at
// most once per kind per hour. Nothing posts to Slack until someone chooses it.
//
// An alert never carries what a person or a model wrote, or customer data. Each
// one is built here from a count, a check's own sentence, a store's file name or
// an error's class. Callers can't pass free text.

export type AlertKind = "chat_failures" | "backup_failed" | "backup_copy_failed" | "store_restored" | "store_lost" | "check_bad" | "server_error";

export interface Alert {
  kind: AlertKind;
  title: string;
  body: string;
  /** False when the bell already rang for this (a lost store rings its own, once per store). */
  bell: boolean;
}

/** Where an alert's bell points: the Health card on the Integrations page. */
const ALERT_HREF = "/tethr-settings";

const THROTTLE_MS = HOUR;
const lastSent = new Map<string, number>();

/** True when this kind hasn't alerted within the hour (and records that it now has). */
export function shouldAlert(kind: string, now = Date.now(), throttleMs = THROTTLE_MS): boolean {
  const prev = lastSent.get(kind);
  if (prev !== undefined && now - prev < throttleMs) return false;
  lastSent.set(kind, now);
  return true;
}

/** Test-only: clear the throttle. */
export function __resetAlertThrottle(): void {
  lastSent.clear();
}

// ---- the alerts tethr can raise ----------------------------------------------------

/** How many turns failing, and within how long, is worth waking someone for. */
export const CHAT_FAILURES_TO_ALERT = 3;
export const CHAT_FAILURES_WINDOW_MINUTES = 10;

export function chatFailuresAlert(failed: number, windowMinutes = CHAT_FAILURES_WINDOW_MINUTES): Alert {
  return {
    kind: "chat_failures",
    title: "tethr's chat turns are failing",
    body: `${failed} chat turns failed in the last ${windowMinutes} minutes. Open a failed turn in tethr to see why; the Health card on the Integrations page shows what else is wrong.`,
    bell: true,
  };
}

export function backupFailedAlert(): Alert {
  return {
    kind: "backup_failed",
    title: "tethr's backup didn't run",
    body: "The hourly backup of tethr's own files failed. The server log says why; the Backups card on the Integrations page shows the last one that worked.",
    bell: true,
  };
}

/** The archive was written here, but its copy off the computer failed (the folder is away, full, or not writable). */
export function backupCopyFailedAlert(): Alert {
  return {
    kind: "backup_copy_failed",
    title: "tethr's backup wasn't copied off this computer",
    body: "The hourly backup was written on this computer, but copying it to the backup folder failed. The Backups card on the Integrations page says why. You hear this once until a copy works again.",
    bell: true,
  };
}

/** A store's file name is a fixed name from tethr's own list, never something a person typed. */
const STORE_NAME = /^[a-z0-9.-]{1,80}$/;

export function storeAlert(storeName: string, outcome: "restored" | "lost"): Alert {
  const name = STORE_NAME.test(storeName) ? storeName : "one of its files";
  if (outcome === "restored") {
    return {
      kind: "store_restored",
      title: "tethr restored one of its files",
      body: `${name} couldn't be read, so tethr restored it from its copy in the database. The unreadable file was kept beside it.`,
      bell: false,
    };
  }
  return {
    kind: "store_lost",
    title: "tethr couldn't read one of its files",
    body: `${name} couldn't be read and there was no copy to restore, so it started empty and fails safe. An admin clears it on the Integrations page.`,
    bell: false,
  };
}

export function checksBadAlert(bad: HealthCheck[]): Alert {
  const [first] = bad;
  return {
    kind: "check_bad",
    title: bad.length === 1 && first ? `tethr health: ${first.name} is failing` : `tethr health: ${bad.length} checks are failing`,
    body: bad.map((c) => `${c.name}: ${c.detail}`).join("\n"),
    bell: true,
  };
}

/** An error class is a short label tethr's own code makes ("heartbeat:@ads", a route's pattern). */
function classLabel(errorClass: string): string {
  return errorClass.replace(/[^\w@:/.\- ]/g, "").slice(0, 80) || "unknown";
}

export function serverErrorAlert(errorClass: string): Alert {
  return {
    kind: "server_error",
    title: "tethr hit a server error",
    body: `Where: ${classLabel(errorClass)}. The server log has the details. Other server errors in the next hour are logged, not posted.`,
    bell: true,
  };
}

// ---- sending ---------------------------------------------------------------------

type Poster = (input: { channel?: string; text: string }) => Promise<unknown>;
let slackPoster: Poster | null = null;

/** Tests only: stand in for Slack (it is never configured under tests). */
export function setAlertSlackPosterForTests(post: Poster | null): void {
  slackPoster = post;
}

async function ringEveryCompany(db: Db, alert: Alert): Promise<void> {
  const { notificationService } = await import("../notify.js");
  const notify = notificationService(db);
  for (const { id } of await db.select({ id: companies.id }).from(companies)) {
    await notify.send({ companyId: id, kind: "system", title: alert.title, body: alert.body, href: ALERT_HREF, agentTag: "@tethr", to: { admins: true } });
  }
}

async function postToSlack(alert: Alert): Promise<void> {
  const { alertsToSlackOn } = await import("../integrations.js");
  if (!alertsToSlackOn()) return;
  const slack = await import("../slack.js");
  if (!slackPoster && !slack.slackConfigured()) return;
  const post: Poster = slackPoster ?? ((message) => slack.postSlackMessage(message));
  await post({ channel: slack.slackChannel(), text: `*${alert.title}*\n${alert.body}` });
}

/**
 * Tell people: one bell for the admins in tethr and, when an admin switched it
 * on, one post in tethr's Slack channel, unless this kind already alerted within
 * the hour. Returns whether it was sent. Never throws: the bell and the post each
 * fail on their own (with the database down the bell can't ring, and Slack, when
 * on, still hears).
 */
export async function raiseAlert(db: Db, alert: Alert, now = Date.now()): Promise<boolean> {
  if (!shouldAlert(alert.kind, now)) {
    logger.info({ kind: alert.kind }, "[tethr] alert held back: this kind already alerted within the hour");
    return false;
  }
  if (alert.bell) await ringEveryCompany(db, alert).catch(logFailure("ringing the bell for an alert", { kind: alert.kind }));
  await postToSlack(alert).catch(logFailure("posting an alert to Slack", { kind: alert.kind }));
  return true;
}
