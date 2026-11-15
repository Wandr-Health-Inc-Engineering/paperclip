import type { Db } from "@paperclipai/db";
import type { tethrOutputs } from "@paperclipai/db";
import { effectiveSettings, settingsOwner } from "../agent-settings.js";
import { approvedCardFor, committedByApprovals, reopenForAdmin } from "../assistant/grants.js";
import { parseMcpTool, type Classified } from "../assistant/policy.js";
import { logFailure } from "../best-effort.js";
import { holdFor } from "../facts/holds.js";
import { everyoneIsAdmin, memberById, userIsAdmin, whoIsMember } from "../identity.js";
import { autonomyFor, getIntegrations } from "../integrations.js";
import { teamService } from "../team.js";
import { checkSpend } from "./guard.js";

// A money card its agent's person may approve only while it sits inside the
// connection's approved budget (rights.ts). The mark the gate wrote when the
// card was made goes stale: other cards get approved, money gets spent, an
// admin cuts the budget. So the budget is checked again when the card is
// decided and again when its approval is used, counting every other card
// approved and not yet run (security audit 2026-11-13, A4).

type OutputRow = typeof tethrOutputs.$inferSelect;

interface MoneyCardMeta {
  toolName?: unknown;
  toolInput?: unknown;
  connector?: unknown;
  inputHash?: unknown;
  threadId?: unknown;
  summary?: unknown;
  spend?: { amountUsd?: unknown };
  decidedBy?: { memberId?: unknown };
  grant?: { approvedBy?: unknown };
}

/** Is this money card inside its connection's approved budget right now? Anything tethr can't read is not. */
export async function insideBudgetNow(db: Db, output: OutputRow): Promise<boolean> {
  const meta = (output.meta ?? {}) as MoneyCardMeta;
  if (output.kind !== "external_action" || typeof meta.toolName !== "string" || typeof meta.connector !== "string") return false;
  if (typeof meta.spend?.amountUsd !== "number") return false;
  const cfg = getIntegrations(output.companyId);
  const roster = await teamService(db).list(output.companyId);
  const agent = roster.find((a) => a.agentId === output.agentId) ?? null;
  const lead = agent?.leadTag ? (roster.find((a) => a.tag === agent.leadTag) ?? null) : null;
  const autonomy = agent ? effectiveSettings(cfg, settingsOwner(agent, lead), meta.connector).autonomy : autonomyFor(cfg, meta.connector);
  const toolInput = meta.toolInput && typeof meta.toolInput === "object" ? (meta.toolInput as Record<string, unknown>) : {};
  const call: Classified = {
    tool: meta.toolName,
    connector: meta.connector,
    server: parseMcpTool(meta.toolName)?.server ?? null,
    cls: "money",
    summary: typeof meta.summary === "string" ? meta.summary : output.title,
  };
  // The card itself never counts against its own room.
  const self = typeof meta.threadId === "string" && typeof meta.inputHash === "string" ? { threadId: meta.threadId, hash: meta.inputHash } : undefined;
  const check = await checkSpend(output.companyId, call, toolInput, autonomy, await committedByApprovals(db, output.companyId, meta.connector, self));
  // The account shows it no longer spends more (someone raised the budget meanwhile): nothing to hold it to.
  if (check.classified.cls !== "money") return true;
  if (!check.withinCap || check.amount === null) return false;
  const held = await holdFor(db, output.companyId, { cfg, roster, classified: check.classified, toolName: meta.toolName, toolInput, actor: agent });
  return !held;
}

/**
 * Before an approved call uses its approval: a money card its agent's person approved
 * on the budget alone runs only while it is still inside the budget. If it isn't, the
 * card waits again, for an admin, and the admins hear. Returns that card's id, or null
 * when the call may go ahead.
 */
export async function approvalPastBudget(db: Db, companyId: string, threadId: string, hash: string): Promise<string | null> {
  const card = await approvedCardFor(db, companyId, threadId, hash);
  if (!card || card.sensitivity !== "spend" || (await approvedByAdmin(db, card))) return null;
  if (await insideBudgetNow(db, card).catch(() => false)) return null;
  const by = ((card.meta ?? {}) as { decidedBy?: { name?: unknown } }).decidedBy?.name;
  const why = `${typeof by === "string" ? by : "Its agent's person"} approved it inside the approved budget, but by the time it would run it no longer fits`;
  await reopenForAdmin(db, card, why);
  const { notificationService } = await import("../notify.js");
  await notificationService(db)
    .send({ companyId, kind: "approval", title: `Waiting on an admin: ${card.title}`, body: `${why}.`, href: `/queue/${card.id}`, to: { admins: true } })
    .catch(logFailure("telling the admins a money card waits again", { outputId: card.id }));
  return card.id;
}

/** Was this card approved by someone with an admin's rights (then the budget never held it)? */
export async function approvedByAdmin(db: Db, output: OutputRow): Promise<boolean> {
  if (await everyoneIsAdmin(db, output.companyId)) return true;
  const meta = (output.meta ?? {}) as MoneyCardMeta;
  const member = await memberById(db, output.companyId, typeof meta.decidedBy?.memberId === "string" ? meta.decidedBy.memberId : null);
  if (member) return (await whoIsMember(db, output.companyId, member)).role === "admin";
  const approvedBy = meta.grant?.approvedBy;
  return typeof approvedBy === "string" && userIsAdmin(db, output.companyId, approvedBy);
}
