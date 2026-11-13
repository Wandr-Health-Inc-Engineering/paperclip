import { pgTable, uuid, text, timestamp, jsonb, index } from "drizzle-orm/pg-core";
import { companies } from "./companies.js";

// The change feed (phase 30, "one truth"): one row for every material change
// to something tethr and its agents share: an outward action that ran, an
// approved budget, a cap or mode, an agent paused or rescheduled, a goal target
// moved, a decision a person made in a chat. The main chat, every agent and
// every person read the same rows, so a change made in one chat is known to
// the others on their next turn. Append-only: nothing here is edited later.

export const tethrChanges = pgTable(
  "tethr_changes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    /** agent | person | tethr */
    actorKind: text("actor_kind").notNull(),
    /** An agent's tag, a person's name (or id), or "tethr". */
    actor: text("actor").notNull(),
    /** budget | spend | action | setting | agent | goal | decision | approval */
    kind: text("kind").notNull(),
    /** What changed: "campaign:222", a connector's label, an agent's tag, a metric's name. */
    subject: text("subject"),
    fromValue: text("from_value"),
    toValue: text("to_value"),
    /** One plain line: what happened. */
    summary: text("summary").notNull(),
    /** auto (on its own) | approved (a person said yes on a card) | by_hand (a person did it) */
    how: text("how").notNull(),
    approvedBy: text("approved_by"),
    /** The chat it was made in, when it was made in one. */
    threadId: text("thread_id"),
    runId: text("run_id"),
    connector: text("connector"),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
  },
  (table) => ({
    companyAtIdx: index("tethr_changes_company_at_idx").on(table.companyId, table.at),
    companyRunIdx: index("tethr_changes_company_run_idx").on(table.companyId, table.runId),
  }),
);
