import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrNotificationReads, tethrNotifications, tethrOutputs } from "@paperclipai/db";
import type {
  TethrNotificationChannel,
  TethrNotificationKind,
} from "@paperclipai/shared";
import { logger } from "../middleware/logger.js";
import { postSlackMessage, slackConfigured } from "./slack.js";

const QUEUE_HREF = "/queue/";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Notifications adapter. The in-app center is the working local
// implementation; Slack is real once SLACK_BOT_TOKEN is set (Phase 2), else it
// logs. SMS / email remain log-only stubs — see MIGRATION-NOTES.md.
//
// Phase 33: a notification has a recipient. The sender says who it is for: one
// person, the admins, both, or (nothing said) everyone on the team. One about a
// card (its link is /queue/<id>) goes to whoever may decide that card and to the
// admins without the sender saying so. Each person has their own read state.

/** Who a notification is for. Left out: everyone (or, for a card, whoever may decide it and the admins). */
export interface NotifyTo {
  /** One person (a tethr_members id). */
  memberId?: string | null;
  /** Every admin sees it too; with no person, the admins alone. */
  admins?: boolean;
}

/** Who is reading the bell. */
export interface BellViewer {
  /** Their row on the team; an admin with none stands in for the first admin. */
  memberId: string | null;
  admin: boolean;
  /** An agent's key: it reads what is for everyone, and nothing put to a person. */
  agent?: boolean;
}

/** A person signed in with no place on the team has no bell. */
const hasNoBell = (viewer: BellViewer) => !viewer.memberId && !viewer.admin && !viewer.agent;

export interface TethrNotification {
  companyId: string;
  kind: TethrNotificationKind;
  title: string;
  body?: string;
  href?: string;
  agentTag?: string;
  /** Optional Slack Block Kit blocks (slack channel only; not persisted). */
  slackBlocks?: Array<Record<string, unknown>>;
  /** Optional Slack channel override (defaults to #scout). */
  channelId?: string;
  /** Optional Slack thread to reply into (slack channel only). */
  threadTs?: string;
  /** Phase 33: who it is for (see NotifyTo). */
  to?: NotifyTo;
  /**
   * Broadcast this to the #scout Slack channel. OFF by default: internal
   * approval/staging/system notifications stay in the in-app center (the bell)
   * so they don't spam the channel. Deliberate posts (agent findings with
   * `slackBlocks`, the weekly digest, ops alerts) opt in.
   */
  slackBroadcast?: boolean;
}

export interface Notifier {
  readonly channel: TethrNotificationChannel;
  send(notification: TethrNotification): Promise<void>;
}

export function notificationService(db: Db) {
  const inApp: Notifier = {
    channel: "in_app",
    async send(n) {
      const to = n.to ?? (await cardRecipient(n));
      await db.insert(tethrNotifications).values({
        companyId: n.companyId,
        kind: n.kind,
        title: n.title,
        body: n.body ?? null,
        href: n.href ?? null,
        agentTag: n.agentTag ?? null,
        channel: "in_app",
        recipientMemberId: to?.memberId ?? null,
        forAdmins: to?.admins === true,
      });
    },
  };

  // Future-channel stubs: same interface, local no-op + log. The cloud team
  // replaces the body of `send` with the real Slack/Twilio/SES call.
  const slack: Notifier = {
    channel: "slack",
    async send(n) {
      // Only deliberate posts reach the channel — everything else is in-app
      // only. Blocks (agent findings) or an explicit target/broadcast opt in.
      const wantsChannel = Boolean(
        n.slackBroadcast || n.slackBlocks || n.channelId || n.threadTs,
      );
      if (!wantsChannel) return;
      if (!slackConfigured()) {
        logger.info(
          { title: n.title, channel: "slack" },
          "tethr notifier (mock): would post to #scout",
        );
        return;
      }
      const text = n.href ? `${n.title}\n${n.href}` : n.title;
      const result = await postSlackMessage({
        channel: n.channelId,
        threadTs: n.threadTs,
        text,
        blocks: n.slackBlocks,
      });
      if (!result.ok) {
        logger.warn(
          { title: n.title, error: result.error },
          "tethr notifier: slack post failed",
        );
      }
    },
  };
  const sms: Notifier = {
    channel: "sms",
    async send(n) {
      logger.info({ title: n.title, channel: "sms" }, "tethr notifier (mock): would send a text");
    },
  };
  const email: Notifier = {
    channel: "email",
    async send(n) {
      logger.info({ title: n.title, channel: "email" }, "tethr notifier (mock): would email");
    },
  };

  const notifiers: Notifier[] = [inApp, slack, sms, email];

  async function send(n: TethrNotification) {
    // in_app always persists; mock channels log so the adapter seam is visible.
    await inApp.send(n);
    await Promise.all(
      notifiers
        .filter((x) => x.channel !== "in_app")
        .map((x) => x.send(n).catch(() => {})),
    );
  }

  const queueOutputId = (href: string | null | undefined) => {
    const id = href?.startsWith(QUEUE_HREF) ? href.slice(QUEUE_HREF.length) : "";
    return UUID.test(id) ? id : null;
  };

  /** A notification about a card: whoever may decide it, and the admins. Anything else: everyone. */
  async function cardRecipient(n: TethrNotification): Promise<NotifyTo | null> {
    const outputId = queueOutputId(n.href);
    if (!outputId) return null;
    const [output] = await db.select().from(tethrOutputs).where(and(eq(tethrOutputs.companyId, n.companyId), eq(tethrOutputs.id, outputId)));
    if (!output) return { admins: true };
    // Loaded here, not at the top: the card's facts come from the team, which sends notifications itself.
    const { cardRightsService } = await import("./card-rights.js");
    const memberId = await cardRightsService(db)
      .cardPerson(n.companyId, output)
      .catch(() => null);
    return { memberId, admins: true };
  }

  /** The first admin: who an admin with no row on the team stands in for. */
  async function firstAdminId(companyId: string): Promise<string | null> {
    const { firstAdmin } = await import("./identity.js");
    return (await firstAdmin(db, companyId))?.id ?? null;
  }

  /** What this person sees: everyone's, their own, and (an admin) the admins'. */
  function seenBy(companyId: string, me: string | null, viewer: BellViewer) {
    const mine = [
      and(isNull(tethrNotifications.recipientMemberId), eq(tethrNotifications.forAdmins, false)),
      ...(me ? [eq(tethrNotifications.recipientMemberId, me)] : []),
      ...(viewer.admin ? [eq(tethrNotifications.forAdmins, true)] : []),
    ];
    return and(eq(tethrNotifications.companyId, companyId), or(...mine));
  }

  /**
   * The viewer's own notifications, newest first, each with their own read time.
   * Nothing for a sign-in with no place on the team. With no viewer (tethr's own
   * code looking at the company's bell): everything, with the row's own read time.
   */
  async function list(companyId: string, viewer: BellViewer | null = null, opts: { unreadOnly?: boolean; limit?: number } = {}) {
    if (!viewer) {
      const all = await db.select().from(tethrNotifications).where(eq(tethrNotifications.companyId, companyId)).orderBy(desc(tethrNotifications.createdAt)).limit(opts.limit ?? 50);
      return withOutputStatus(companyId, all);
    }
    if (hasNoBell(viewer)) return [];
    const me = viewer.agent ? null : (viewer.memberId ?? (await firstAdminId(companyId)));
    // With nobody named on the team (a single-user install before setup), the row's own read time is the one user's.
    const myRead = me
      ? sql<Date | null>`coalesce((select r.read_at from ${tethrNotificationReads} r where r.notification_id = ${tethrNotifications.id} and r.member_id = ${me}), ${tethrNotifications.readAt})`
      : sql<Date | null>`${tethrNotifications.readAt}`;
    const rows = await db
      .select({ row: tethrNotifications, myRead })
      .from(tethrNotifications)
      .where(and(seenBy(companyId, me, viewer), ...(opts.unreadOnly ? [sql`${myRead} is null`] : [])))
      .orderBy(desc(tethrNotifications.createdAt))
      .limit(opts.limit ?? 50);
    return withOutputStatus(
      companyId,
      rows.map(({ row, myRead: readAt }) => ({ ...row, readAt: readAt ? new Date(readAt) : null })),
    );
  }

  /**
   * A notification about a Queue item says what that item is NOW (`outputStatus`; null
   * when it's gone), so the bell never asks for a decision on a card that was already
   * decided or withdrawn (2026-11-09: three withdrawn cards still said "needs you").
   */
  async function withOutputStatus<T extends { href: string | null }>(companyId: string, rows: T[]) {
    const idOf = queueOutputId;
    const ids = [...new Set(rows.map((r) => idOf(r.href)).filter((id): id is string => !!id))];
    if (!ids.length) return rows;
    const outputs = await db
      .select({ id: tethrOutputs.id, status: tethrOutputs.status })
      .from(tethrOutputs)
      .where(and(eq(tethrOutputs.companyId, companyId), inArray(tethrOutputs.id, ids)));
    const status = new Map(outputs.map((o) => [o.id, o.status]));
    return rows.map((r) => {
      const id = idOf(r.href);
      return id ? { ...r, outputStatus: status.get(id) ?? null } : r;
    });
  }

  /** Mark one of the viewer's notifications read, for them alone. Null when it isn't theirs to see. */
  async function markRead(companyId: string, viewer: BellViewer, id: string) {
    if (!UUID.test(id) || viewer.agent || hasNoBell(viewer)) return null;
    const me = viewer.memberId ?? (await firstAdminId(companyId));
    const [row] = await db
      .select()
      .from(tethrNotifications)
      .where(and(seenBy(companyId, me, viewer), eq(tethrNotifications.id, id)));
    if (!row) return null;
    const readAt = new Date();
    if (me) await db.insert(tethrNotificationReads).values({ notificationId: id, memberId: me, readAt }).onConflictDoNothing();
    else await db.update(tethrNotifications).set({ readAt }).where(eq(tethrNotifications.id, id));
    return { ...row, readAt: row.readAt ?? readAt };
  }

  /** Mark everything the viewer can see read, for them alone. */
  async function markAllRead(companyId: string, viewer: BellViewer) {
    if (viewer.agent || hasNoBell(viewer)) return;
    const me = viewer.memberId ?? (await firstAdminId(companyId));
    if (!me) {
      await db.update(tethrNotifications).set({ readAt: new Date() }).where(and(seenBy(companyId, me, viewer), isNull(tethrNotifications.readAt)));
      return;
    }
    const unread = await db
      .select({ id: tethrNotifications.id })
      .from(tethrNotifications)
      .where(and(seenBy(companyId, me, viewer), isNull(tethrNotifications.readAt)));
    if (!unread.length) return;
    await db
      .insert(tethrNotificationReads)
      .values(unread.map((n) => ({ notificationId: n.id, memberId: me })))
      .onConflictDoNothing();
  }

  return { send, list, markRead, markAllRead };
}

export type NotificationService = ReturnType<typeof notificationService>;
