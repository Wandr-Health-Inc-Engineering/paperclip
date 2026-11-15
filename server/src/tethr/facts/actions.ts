import type { Db } from "@paperclipai/db";
import { approverOf } from "../assistant/grants.js";
import { recordChange as logConnectorChange, recordChangeOutcome, type ConnectorChange } from "../spend/log.js";
import { recordChangeSafely } from "./changes.js";
import { byTag, personName } from "./who.js";

// An outward action that ran on its own or after an approval, written where
// each reader looks: the connector's own log (the Integrations page, and the
// month's spending for the cap check) and, once it's known to have worked, the
// change feed the other chats read. A call that failed changed nothing, so it
// never reaches the feed.

/** What one of tethr's own tools changed, in its own words (assistant/tethr-tools.ts TethrToolResult.change). */
export interface ToolChange {
  /** A verb phrase without its subject: "set Brand's daily budget from $10 to $12". */
  summary: string;
  /** What it touched first ("campaign:222"), and everything it touched. */
  subject?: string;
  subjects?: string[];
  from?: string;
  to?: string;
}

export type ActionEntry = Omit<ConnectorChange, "id" | "at">;

/** The name of the person who approved a card, for a call that ran on that approval. Null when it can't be told. */
export async function approverName(db: Db, companyId: string, cardId: string | null): Promise<string | null> {
  if (!cardId) return null;
  try {
    const reviewer = await approverOf(db, cardId);
    return reviewer ? await personName(db, companyId, reviewer) : null;
  } catch {
    return null;
  }
}

/** The gate let a connector call through; its outcome isn't known yet. */
export async function actionAllowed(companyId: string, entry: Omit<ActionEntry, "ok">): Promise<void> {
  await logConnectorChange(companyId, { ...entry, ok: null });
}

/** A call the gate let through came back: the log gets its outcome, and one that worked joins the feed. */
export async function actionSettled(db: Db, companyId: string, hash: string, ok: boolean): Promise<void> {
  const entry = await recordChangeOutcome(companyId, hash, ok);
  if (entry && ok) await feedAction(db, companyId, entry, null);
}

/** One of tethr's own connector tools ran here, so its outcome is known at once. */
export async function actionRan(db: Db, companyId: string, entry: ActionEntry, change: ToolChange | null): Promise<void> {
  const logged = await logConnectorChange(companyId, entry);
  if (entry.ok) await feedAction(db, companyId, logged, change);
}

/** A tool's own words: "mcp__claude_ai_Gmail__send_message" is "send message" (a Slack tool's "slack_" left off). */
function toolWords(tool: string): string {
  return tool.replace(/^mcp__.+?__/, "").replace(/^slack_/, "").replace(/[-_]+/g, " ").trim();
}

/**
 * The feed's line for a call to an outside connector (security audit C5,
 * 2026-11-13): the connection, the kind of action in the tool's own words, and
 * whether it went to someone outside the company. Names only: nothing from the
 * call's input (no subject, title, file name, address, channel or body), since
 * every chat and the live map read it.
 */
export function outsideSummary(connector: string, tool: string, cls: string): string {
  return `${connector}: ${toolWords(tool) || "an action"}${cls === "public" ? " to someone outside the company" : ""}`;
}

async function feedAction(db: Db, companyId: string, entry: ConnectorChange, change: ToolChange | null): Promise<void> {
  await recordChangeSafely(db, companyId, {
    by: byTag(entry.by),
    kind: entry.cls === "money" ? "spend" : "action",
    summary: change?.summary ?? outsideSummary(entry.connector, entry.tool, entry.cls),
    how: entry.how,
    approvedBy: entry.approvedBy ?? null,
    threadId: entry.threadId ?? null,
    runId: entry.runId ?? null,
    connector: entry.connector,
    subject: change?.subject ?? null,
    from: change?.from ?? null,
    to: change?.to ?? null,
    meta: {
      cls: entry.cls,
      tool: entry.tool,
      team: entry.team ?? entry.by,
      ...(change?.subjects?.length ? { subjects: change.subjects } : {}),
      ...(entry.amount !== null ? { monthlyUsd: entry.amount } : {}),
    },
  });
}
