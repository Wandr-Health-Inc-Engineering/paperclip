import fs from "node:fs";
import { eq, like, sql } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { companies, tethrStoreMirror } from "@paperclipai/db";
import { logger } from "../middleware/logger.js";
import { logFailure } from "./best-effort.js";
import { raiseAlert, storeAlert } from "./health/alerts.js";
import { notificationService } from "./notify.js";
import {
  connectStoreMirror,
  mirrorStoreNow,
  recoverStore,
  storePath,
  type StoreLoss,
  type StoreMirror,
  type StoreRecovery,
  type StoreRef,
} from "./store-file.js";

// The stores' durable copy in Postgres (phase 34): table tethr_store_mirror, one
// row per store, the whole content. The files stay the working copy (reads stay
// synchronous); this is what the database backup carries and what brings the
// stores back on a fresh disk. Connected once at boot (prepareStores); a test
// connects its own database when it wants a mirror, so nothing leaks between
// test files.

/** What a lost store means for the people using tethr, by file name. */
const SAFE_UNTIL_CLEARED: Record<string, string> = {
  "tethr-paused.json": "Until someone resumes them, the agents stay paused.",
  "tethr-chats.json": "Until an admin clears this on the Integrations page, every chat asks before it opens a web page.",
  "tethr-connector-changes.json": "Until an admin clears this on the Integrations page, anything that spends money asks first.",
};

export function lostStoreMeaning(name: string): string | null {
  return SAFE_UNTIL_CLEARED[name] ?? null;
}

export function dbStoreMirror(db: Db): StoreMirror {
  return {
    async save(key, value) {
      await db
        .insert(tethrStoreMirror)
        .values({ key, value })
        .onConflictDoUpdate({ target: tethrStoreMirror.key, set: { value, updatedAt: sql`now()` } });
    },
    async load(key) {
      const [row] = await db.select({ value: tethrStoreMirror.value }).from(tethrStoreMirror).where(eq(tethrStoreMirror.key, key));
      return row ? row.value : undefined;
    },
    async remove(key) {
      await db.delete(tethrStoreMirror).where(eq(tethrStoreMirror.key, key));
    },
    async keys(prefix) {
      const escaped = prefix.replace(/[\\%_]/g, (c) => `\\${c}`);
      const rows = await db.select({ key: tethrStoreMirror.key }).from(tethrStoreMirror).where(like(tethrStoreMirror.key, `${escaped}%`));
      return rows.map((r) => r.key);
    },
  };
}

export function lostStoreText(ref: StoreRef, loss: StoreLoss, outcome: StoreRecovery): { title: string; body: string } {
  const kept = loss.copy ? ` The unreadable file is kept as ${loss.copy}.` : "";
  if (outcome === "restored") {
    return {
      title: "tethr restored one of its files",
      body: `${ref.name} couldn't be read (${loss.reason}), so tethr restored it from its saved copy in the database.${kept}`,
    };
  }
  const meaning = lostStoreMeaning(ref.name);
  return {
    title: "tethr couldn't read one of its files",
    body: `${ref.name} couldn't be read (${loss.reason}) and there was no saved copy to restore, so it starts empty.${kept}${meaning ? ` ${meaning}` : ""}`,
  };
}

/** Ring the bell in every company, once per lost store. */
async function tellEveryCompany(db: Db, ref: StoreRef, loss: StoreLoss, outcome: StoreRecovery): Promise<void> {
  const { title, body } = lostStoreText(ref, loss, outcome);
  const notify = notificationService(db);
  for (const { id } of await db.select({ id: companies.id }).from(companies)) {
    await notify.send({ companyId: id, kind: "system", title, body, href: "/tethr-settings", agentTag: "@tethr", to: { admins: true } });
  }
}

/** A lost store: the bell in every company (once per store), and one Slack post an hour for its kind of alert. */
async function announceLostStore(db: Db, ref: StoreRef, loss: StoreLoss, outcome: StoreRecovery): Promise<void> {
  await tellEveryCompany(db, ref, loss, outcome);
  await raiseAlert(db, storeAlert(ref.name, outcome === "restored" ? "restored" : "lost"));
}

/** Point the stores at this database: every write is mirrored, a lost store is restored and announced. */
export function connectStores(db: Db): void {
  connectStoreMirror(dbStoreMirror(db), (ref, loss, outcome) => announceLostStore(db, ref, loss, outcome));
}

export function disconnectStores(): void {
  connectStoreMirror(null);
}

export interface PreparedStores {
  /** Stores brought back from the mirror (their file was missing, empty or unreadable). */
  restored: string[];
  /** Stores that were unreadable with nothing to restore from: they start empty and fail safe. */
  lost: string[];
  /** Stores whose file went to the mirror. */
  mirrored: string[];
}

/**
 * Boot, before tethr serves anything: connect the mirror, bring back every
 * store whose file is missing or unreadable, then send every store file to the
 * mirror (so an install from before the mirror is covered from its first boot).
 * It never changes a file that can be read.
 */
export async function prepareStores(db: Db, stores: StoreRef[]): Promise<PreparedStores> {
  connectStores(db);
  const result: PreparedStores = { restored: [], lost: [], mirrored: [] };
  for (const ref of stores) {
    try {
      const outcome = await recoverStore(ref, { whenMissing: true });
      if (outcome === "restored") result.restored.push(ref.name);
      if (outcome === "lost") result.lost.push(ref.name);
      if (fs.existsSync(storePath(ref))) {
        await mirrorStoreNow(ref);
        result.mirrored.push(ref.name);
      }
    } catch (err) {
      logFailure("preparing a store at boot", { store: ref.name })(err);
    }
  }
  if (result.restored.length || result.lost.length) logger.warn({ ...result }, "[tethr] stores restored or lost at boot");
  return result;
}
