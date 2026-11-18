import { jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { companies } from "./companies.js";
import { tethrRouteRuns } from "./tethr_route_runs.js";

/**
 * A durable copy of tethr's instance-folder stores (phase 34). The files stay
 * the working copy; every write also lands here, so the database backup carries
 * the stores and a fresh disk gets them back at boot.
 * key: a store's file name ("tethr-chats.json"), or "file:<path>" for a small
 * text file of the assistant home (the built-in memory files and learned skills,
 * value = { text }).
 */
export const tethrStoreMirror = pgTable("tethr_store_mirror", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<unknown>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Where a chat turn that came from Slack answers, kept until the turn ends, so
 * a restart can still answer (or say it was cut off) in the right thread. */
export interface TethrTurnSlackTarget {
  channel: string;
  threadTs?: string;
  dm: boolean;
  askedBy: string;
  /** Phase 35: the placeholder message the answer edits (a restart edits it to say the turn was cut off). */
  placeholder?: { channel: string; ts: string };
}

export const tethrTurnSlackTargets = pgTable("tethr_turn_slack_targets", {
  runId: uuid("run_id")
    .primaryKey()
    .references(() => tethrRouteRuns.id, { onDelete: "cascade" }),
  companyId: uuid("company_id")
    .notNull()
    .references(() => companies.id, { onDelete: "cascade" }),
  target: jsonb("target").$type<TethrTurnSlackTarget>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
