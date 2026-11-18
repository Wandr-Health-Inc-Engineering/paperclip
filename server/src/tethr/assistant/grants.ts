import type { SlackReplyTarget } from "./gate.js";
import crypto from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { approvals, tethrOutputs } from "@paperclipai/db";
import type { TethrSensitivity } from "@paperclipai/shared";
import { gatingService } from "../gating.js";
import { orgService } from "../org.js";
import type { Classified } from "./policy.js";
import { waitingChanged } from "../waiting-events.js";

// Approval grants for the Chat's outward actions (phase 18). When the gate holds
// a call it becomes a gated Tethr output (kind "external_action") — an inline
// card in the chat, a Queue item, a Slack DM. Approving it arms a ONE-TIME grant
// bound to the thread and to a hash of the exact tool input; the next identical
// call consumes it atomically (no replay, no race). Grants expire after 24h.

export const GRANT_TTL_MS = 24 * 60 * 60 * 1000;

function canonical(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "string") {
    const s = value.normalize("NFC").replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "");
    return s === "" ? undefined : s;
  }
  if (Array.isArray(value)) return value.map(canonical).filter((v) => v !== undefined);
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = canonical((value as Record<string, unknown>)[key]);
      if (v !== undefined && !(Array.isArray(v) && v.length === 0)) out[key] = v;
    }
    return out;
  }
  return value;
}

/** Stable JSON for hashing: sorted keys, normalized text, empty values dropped. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonical(value) ?? null);
}

export function inputHash(toolName: string, toolInput: unknown): string {
  return crypto.createHash("sha256").update(`${toolName}\n${canonicalJson(toolInput)}`).digest("hex");
}

export function shortId(id: string): string {
  return id.slice(0, 8);
}

function sensitivityFor(c: Classified): TethrSensitivity {
  if (c.cls === "medical") return "medical";
  if (c.cls === "public") return "public";
  if (c.cls === "money") return "spend";
  if (c.cls === "destructive") return "destructive";
  return "external";
}

const asList = (v: unknown): string =>
  Array.isArray(v)
    ? v.map((x) => (typeof x === "object" && x ? String((x as Record<string, unknown>).email ?? JSON.stringify(x)) : String(x))).join(", ")
    : typeof v === "object" && v
      ? JSON.stringify(v)
      : String(v ?? "");

/** The longest call the gate will hold for approval: anything bigger can't be
 * reviewed properly on a card, so it's refused instead of shown truncated. */
export const MAX_APPROVAL_INPUT_CHARS = 30_000;

/** Keywords as a person reads them: "malaria pills (exact), travel malaria (phrase)". */
function keywordsText(list: unknown[]): string {
  return list
    .map((k) => (k && typeof k === "object" ? `${String((k as Record<string, unknown>).text ?? "")} (${String((k as Record<string, unknown>).match ?? "phrase")})` : String(k)))
    .join(", ");
}

/** One Google Ads change in words, every field it carries included. */
function adsChangeText(raw: unknown): string {
  const c = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const s = (k: string) => String(c[k] ?? "");
  const target = s("target").replace("_", " ");
  let text: string;
  let used: string[];
  switch (c.action) {
    case "pause":
    case "enable":
      text = `${c.action === "enable" ? "Turn on" : "Pause"} ${target} ${s("id")}`;
      used = ["action", "target", "id"];
      break;
    case "add_keywords":
      text = `Add keywords to ad group ${s("ad_group_id")}: ${keywordsText(Array.isArray(c.keywords) ? c.keywords : [])}`;
      used = ["action", "ad_group_id", "keywords"];
      break;
    case "add_negatives":
      text = `Add negative keywords to campaign ${s("campaign_id")}: ${keywordsText(Array.isArray(c.keywords) ? c.keywords : [])}`;
      used = ["action", "campaign_id", "keywords"];
      break;
    case "add_ad":
      text = `Add an ad to ad group ${s("ad_group_id")} pointing at ${s("final_url")}. Headlines: ${asList(c.headlines)}. Descriptions: ${asList(c.descriptions)}`;
      used = ["action", "ad_group_id", "final_url", "headlines", "descriptions"];
      break;
    case "add_ad_group":
      text = `Add ad group "${s("name")}" to campaign ${s("campaign_id")}${Array.isArray(c.keywords) && c.keywords.length ? ` with keywords: ${keywordsText(c.keywords)}` : ""}`;
      used = ["action", "campaign_id", "name", "keywords"];
      break;
    case "set_keyword_bid":
      text = `Set keyword ${s("keyword_id")}'s ceiling per click to ${s("max_cpc")}`;
      used = ["action", "keyword_id", "max_cpc"];
      break;
    case "rename":
      text = `Rename ${target} ${s("id")} to "${s("name")}"`;
      used = ["action", "target", "id", "name"];
      break;
    default:
      return JSON.stringify(c);
  }
  // Anything else the change carries is shown too: what's approved is what runs.
  const rest = Object.fromEntries(Object.entries(c).filter(([k, v]) => !used.includes(k) && v !== undefined && v !== null && v !== ""));
  return Object.keys(rest).length ? `${text} (also: ${JSON.stringify(rest)})` : text;
}

/** A plain-text preview of EXACTLY what will happen, for the approval card.
 * Every field of the call is shown, nothing is truncated, and the UI renders it
 * as plain text (never Markdown), so what Mark approves is what gets sent. */
export function describeAction(c: Classified, input: Record<string, unknown>): string {
  const lines: string[] = [];
  const shown = new Set<string>();
  const add = (label: string, ...keys: string[]) => {
    const key = keys.find((k) => input[k] !== undefined && input[k] !== null && input[k] !== "");
    for (const k of keys) shown.add(k);
    if (!key) return;
    const s = asList(input[key]).trim();
    if (s) lines.push(`${label}: ${s}`);
  };
  let body: string | null = null;
  const bodyOf = (...keys: string[]) => {
    for (const k of keys) shown.add(k);
    const key = keys.find((k) => typeof input[k] === "string" && (input[k] as string).trim());
    body = key ? (input[key] as string) : null;
  };
  if (c.connector === "Google Ads") {
    add("Campaign", "campaign_id");
    add("New daily budget", "daily_budget");
    add("Name", "name");
    add("Landing page", "final_url");
    for (const [label, key] of [["Keywords", "keywords"], ["Negative keywords", "negatives"]] as const) {
      shown.add(key);
      if (Array.isArray(input[key]) && (input[key] as unknown[]).length) lines.push(`${label}: ${keywordsText(input[key] as unknown[])}`);
    }
    add("Headlines", "headlines");
    add("Descriptions", "descriptions");
    add("Ceiling per click", "max_cpc");
    add("Countries", "countries");
    if (Array.isArray(input.changes)) {
      shown.add("changes");
      lines.push(...(input.changes as unknown[]).map((change) => `- ${adsChangeText(change)}`));
    }
  } else if (c.connector === "Gmail") {
    add("To", "to");
    add("Cc", "cc");
    add("Bcc", "bcc");
    add("Subject", "subject");
    bodyOf("body");
  } else if (c.connector === "Slack") {
    add("Channel", "channel_id", "channel", "channel_name");
    bodyOf("message", "text");
  } else if (c.connector === "Google Calendar") {
    add("Title", "summary", "title");
    add("Start", "start");
    add("End", "end");
    add("Attendees", "attendees");
  } else if (c.tool === "Bash") {
    bodyOf("command");
  } else if (c.tool === "WebFetch") {
    add("Page", "url");
    add("Looking for", "prompt");
  }
  // Every other field, so nothing that will be sent is hidden from the card.
  const rest = Object.fromEntries(Object.entries(input).filter(([k, v]) => !shown.has(k) && v !== undefined && v !== null && v !== ""));
  if (Object.keys(rest).length) lines.push(`${lines.length ? "Other fields" : "Details"}: ${JSON.stringify(rest, null, 2)}`);
  if (body) lines.push("", body);
  return [c.summary, "", ...lines].join("\n");
}

export interface PendingActionInput {
  companyId: string;
  threadId: string;
  runId: string;
  classified: Classified;
  toolName: string;
  toolInput: Record<string, unknown>;
  hash: string;
  /** The team agent asking (phase 23), so the card names it and its owner hears. Default @tethr. */
  actor?: { agentId: string; tag: string };
  /** Phase 26.1: the turn came from Slack; the card is asked in that Slack conversation. */
  slack?: SlackReplyTarget;
  /** A line under the details (where spending would stand against the cap). */
  note?: string | null;
  /** Why it asks whatever the settings: someone else owns the account, or changed this last (facts/holds.ts). */
  held?: string | null;
  /** A spending call: the amount tethr read, and whether it sits inside the connection's approved budget (who may approve it follows, rights.ts). */
  spend?: { amountUsd: number | null; withinBudget: boolean } | null;
  /** Phase 33: the call would act through a person's own connection (their mail, their calendar): whose it is. */
  connectionOwnerMemberId?: string | null;
}

const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;

/** Where spending would stand, and why it asks, go right under the card's first line, before the details. */
function withNotes(described: string, spending: string | null | undefined, held: string | null | undefined): string {
  const notes = [...(spending ? [`Spending: ${spending}.`] : []), ...(held ? [`Why it asks: ${sentence(held)}`] : [])];
  if (!notes.length) return described;
  const [head, ...rest] = described.split("\n");
  return [head, "", ...notes, ...rest].join("\n");
}

/** Hold an outward action for Mark: a gated external_action output. */
export async function createPendingAction(db: Db, input: PendingActionInput) {
  const router = await orgService(db).getRouterProfile(input.companyId);
  if (!router) throw new Error("No @tethr agent in this company");
  return gatingService(db).createOutput({
    companyId: input.companyId,
    agentId: input.actor?.agentId ?? router.agent.id,
    agentTag: input.actor?.tag ?? router.profile.tag,
    routeRunId: input.runId,
    kind: "external_action",
    title: input.classified.summary.slice(0, 160),
    body: withNotes(describeAction(input.classified, input.toolInput), input.note, input.held),
    sensitivity: sensitivityFor(input.classified),
    meta: {
      threadId: input.threadId,
      toolName: input.toolName,
      toolInput: input.toolInput,
      inputHash: input.hash,
      connector: input.classified.connector,
      cls: input.classified.cls,
      summary: input.classified.summary,
      grant: { status: "pending" },
      // Where it was asked; never the turn's own placeholder message (a later turn must not edit it).
      ...(input.slack ? { slack: { channel: input.slack.channel, ...(input.slack.threadTs ? { threadTs: input.slack.threadTs } : {}), dm: input.slack.dm, askedBy: input.slack.askedBy } } : {}),
      ...(input.spend ? { spend: input.spend } : {}),
      ...(input.connectionOwnerMemberId ? { connectionOwnerMemberId: input.connectionOwnerMemberId } : {}),
    },
  });
}

/** A card for the same call that is still waiting on Mark, if any. */
export async function findPending(db: Db, companyId: string, threadId: string, hash: string) {
  const [row] = await db
    .select({ id: tethrOutputs.id })
    .from(tethrOutputs)
    .where(
      and(
        eq(tethrOutputs.companyId, companyId),
        eq(tethrOutputs.kind, "external_action"),
        sql`${tethrOutputs.status} in ('gated', 'changes_requested')`,
        sql`${tethrOutputs.meta}->>'inputHash' = ${hash}`,
        sql`${tethrOutputs.meta}->>'threadId' = ${threadId}`,
      ),
    )
    .orderBy(desc(tethrOutputs.createdAt))
    .limit(1);
  return row ?? null;
}

/**
 * What approved cards for a connection will commit once they run. Money that is
 * approved and not yet run counts against the budget like money already spent
 * (security audit 2026-11-13, A4). `exceptCall` leaves out the card for the call
 * being checked.
 */
export async function committedByApprovals(db: Db, companyId: string, connector: string, exceptCall?: { threadId: string; hash: string }): Promise<number> {
  const result = await db.execute(sql`
    select coalesce(sum((meta->'spend'->>'amountUsd')::numeric), 0) as total
      from tethr_outputs
     where company_id = ${companyId}
       and kind = 'external_action'
       and status = 'approved'
       and meta->>'connector' = ${connector}
       and meta->'grant'->>'status' = 'active'
       and (meta->'grant'->>'expiresAt')::timestamptz > now()
       and jsonb_typeof(meta->'spend'->'amountUsd') = 'number'
       ${exceptCall ? sql`and not (meta->>'inputHash' = ${exceptCall.hash} and meta->>'threadId' = ${exceptCall.threadId})` : sql``}
  `);
  const [row] = Array.from(result as Iterable<{ total: string | number | null }>);
  return Number(row?.total ?? 0) || 0;
}

/** The approved, unused card for this exact call, if there is one. A look: nothing is used. */
export async function approvedCardFor(db: Db, companyId: string, threadId: string, hash: string) {
  const [row] = await db
    .select()
    .from(tethrOutputs)
    .where(
      and(
        eq(tethrOutputs.companyId, companyId),
        eq(tethrOutputs.kind, "external_action"),
        eq(tethrOutputs.status, "approved"),
        sql`${tethrOutputs.meta}->>'inputHash' = ${hash}`,
        sql`${tethrOutputs.meta}->>'threadId' = ${threadId}`,
        sql`${tethrOutputs.meta}->'grant'->>'status' = 'active'`,
        sql`(${tethrOutputs.meta}->'grant'->>'expiresAt')::timestamptz > now()`,
      ),
    )
    .orderBy(tethrOutputs.createdAt)
    .limit(1);
  return row ?? null;
}

/**
 * An approved card whose approval no longer covers it (a money card past the
 * approved budget by the time it would run): it waits again, this time for an
 * admin. Its grant is taken back, its budget mark cleared, and the core approval
 * row set back to pending so nothing reads it as decided.
 */
export async function reopenForAdmin(db: Db, output: typeof tethrOutputs.$inferSelect, why: string): Promise<void> {
  const { decidedBy, ...meta } = (output.meta ?? {}) as Record<string, unknown> & { decidedBy?: { name?: string } };
  const spend = (meta.spend ?? {}) as Record<string, unknown>;
  const now = new Date();
  await db
    .update(tethrOutputs)
    .set({
      status: "gated",
      meta: { ...meta, grant: { status: "pending" }, spend: { ...spend, withinBudget: false }, reopened: { at: now.toISOString(), why, approvedBy: decidedBy?.name ?? null } },
      updatedAt: now,
    })
    .where(and(eq(tethrOutputs.id, output.id), eq(tethrOutputs.status, "approved")));
  if (output.approvalId) {
    await db.update(approvals).set({ status: "pending", decidedByUserId: null, decisionNote: null, decidedAt: null, updatedAt: now }).where(eq(approvals.id, output.approvalId));
  }
  // Phase 35: it waits on an admin again, so it joins their Slack "waiting on you" list.
  waitingChanged(output.companyId, { loud: output.id });
}

/** Atomically use one approved, unexpired grant for this exact call. Returns its id. */
export async function consumeGrant(db: Db, companyId: string, threadId: string, hash: string): Promise<string | null> {
  const result = await db.execute(sql`
    with pick as (
      select id from tethr_outputs
      where company_id = ${companyId}
        and kind = 'external_action'
        and status = 'approved'
        and meta->>'inputHash' = ${hash}
        and meta->>'threadId' = ${threadId}
        and meta->'grant'->>'status' = 'active'
        and (meta->'grant'->>'expiresAt')::timestamptz > now()
      order by created_at
      limit 1
      for update skip locked
    )
    update tethr_outputs o
       set meta = jsonb_set(o.meta, '{grant,status}', '"used"'::jsonb),
           updated_at = now()
      from pick
     where o.id = pick.id
    returning o.id
  `);
  const rows = Array.from(result as Iterable<{ id: string }>);
  return rows[0]?.id ?? null;
}

/**
 * tethr's own tools run in the tools endpoint after the gate allowed them. A
 * call the gate let through on an approval (its grant just used) is claimed
 * here once, so the endpoint runs it too. Returns the card's id.
 */
export async function claimApprovedCall(db: Db, companyId: string, threadId: string, hash: string): Promise<string | null> {
  const result = await db.execute(sql`
    with pick as (
      select id from tethr_outputs
      where company_id = ${companyId}
        and kind = 'external_action'
        and status = 'approved'
        and meta->>'inputHash' = ${hash}
        and meta->>'threadId' = ${threadId}
        and meta->'grant'->>'status' = 'used'
        and meta->'grant'->>'servedAt' is null
        and updated_at > now() - interval '10 minutes'
      order by updated_at desc
      limit 1
      for update skip locked
    )
    update tethr_outputs o
       set meta = jsonb_set(o.meta, '{grant,servedAt}', to_jsonb(now()::text)),
           updated_at = now()
      from pick
     where o.id = pick.id
    returning o.id
  `);
  const rows = Array.from(result as Iterable<{ id: string }>);
  return rows[0]?.id ?? null;
}

/** After an approved call ran: close its card as done. */
export async function recordOutcome(db: Db, companyId: string, threadId: string, hash: string): Promise<void> {
  await db.execute(sql`
    update tethr_outputs
       set status = 'published',
           published_at = now(),
           meta = jsonb_set(meta, '{grant,doneAt}', to_jsonb(now()::text)),
           updated_at = now()
     where id = (
       select id from tethr_outputs
        where company_id = ${companyId}
          and kind = 'external_action'
          and status = 'approved'
          and meta->>'inputHash' = ${hash}
          and meta->>'threadId' = ${threadId}
          and meta->'grant'->>'status' = 'used'
        order by updated_at desc
        limit 1)
  `);
}

/** An approved call that ran but came back with an error: the card says so
 * instead of "sent" (status stays approved; the grant is spent). */
export async function recordFailure(db: Db, companyId: string, threadId: string, hash: string): Promise<void> {
  await db.execute(sql`
    update tethr_outputs
       set meta = jsonb_set(jsonb_set(meta, '{grant,status}', '"failed"'::jsonb), '{grant,failedAt}', to_jsonb(now()::text)),
           updated_at = now()
     where id = (
       select id from tethr_outputs
        where company_id = ${companyId}
          and kind = 'external_action'
          and status = 'approved'
          and meta->>'inputHash' = ${hash}
          and meta->>'threadId' = ${threadId}
          and meta->'grant'->>'status' = 'used'
        order by updated_at desc
        limit 1)
  `);
}

/** Who approved a card (its grant's approvedBy), or null. */
export async function approverOf(db: Db, outputId: string): Promise<string | null> {
  const [row] = await db.select({ meta: tethrOutputs.meta }).from(tethrOutputs).where(eq(tethrOutputs.id, outputId));
  const approvedBy = (row?.meta as { grant?: { approvedBy?: unknown } } | null)?.grant?.approvedBy;
  return typeof approvedBy === "string" && approvedBy ? approvedBy : null;
}
