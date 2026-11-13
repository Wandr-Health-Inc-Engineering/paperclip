import {
  pgTable,
  uuid,
  text,
  timestamp,
  boolean,
  index,
  primaryKey,
} from "drizzle-orm/pg-core";
import { companies } from "./companies.js";

export const tethrNotifications = pgTable(
  "tethr_notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().default("system"),
    title: text("title").notNull(),
    body: text("body"),
    href: text("href"),
    agentTag: text("agent_tag"),
    channel: text("channel").notNull().default("in_app"),
    /** Phase 33: who it is for (a tethr_members id). Null with `forAdmins` false: everyone. */
    recipientMemberId: uuid("recipient_member_id"),
    /** Every admin sees it too (with no recipient: the admins only). */
    forAdmins: boolean("for_admins").notNull().default(false),
    /** Read by the one user of an install that has named nobody; each person's own read state is in tethr_notification_reads. */
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    companyReadIdx: index("tethr_notifications_company_read_idx").on(
      table.companyId,
      table.readAt,
    ),
    companyCreatedIdx: index("tethr_notifications_company_created_idx").on(
      table.companyId,
      table.createdAt,
    ),
  }),
);

/** Phase 33: who has read which notification. One person marking theirs read leaves everyone else's unread. */
export const tethrNotificationReads = pgTable(
  "tethr_notification_reads",
  {
    notificationId: uuid("notification_id")
      .notNull()
      .references(() => tethrNotifications.id, { onDelete: "cascade" }),
    memberId: uuid("member_id").notNull(),
    readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.notificationId, table.memberId] }),
    memberIdx: index("tethr_notification_reads_member_idx").on(table.memberId),
  }),
);
