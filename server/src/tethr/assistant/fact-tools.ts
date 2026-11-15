import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrOutputs } from "@paperclipai/db";
import * as chats from "../chats.js";
import { ownChatsService } from "../own-chats.js";
import { connections, findConnection } from "../connections.js";
import { approvedBudget, BudgetInputError, canSpend, parseMonthlyBudget, setApprovedBudget } from "../facts/budget.js";
import { recordChange } from "../facts/changes.js";
import { plannedMonthlyFor } from "../facts/live.js";
import { connectionOwner } from "../facts/owners.js";
import { notSaid } from "../facts/said.js";
import { byTag, personName } from "../facts/who.js";
import { memberById, speakerOfTurn } from "../identity.js";
import { getIntegrations } from "../integrations.js";
import { orgService } from "../org.js";
import { chatTurnOf, isTyped } from "../person-turns.js";
import { injectionReason, needsPersonReason } from "../screen.js";
import { formatMoney } from "../spend/amount.js";
import { teamService, type TeamAgent } from "../team.js";
import type { McpToolDef, TethrToolContext, TethrToolResult } from "./tethr-tools.js";

// Phase 30, "one truth": two tools that put a fact where everyone reads it.
// - set_budget: the approved monthly budget for a connection that spends money.
//   One per connection, the same number the approval gate enforces. tethr, team
//   leads, and the agent that owns the connection. Raising it (or setting the first
//   one) is an approval card on the money gate; lowering it applies at once only
//   when an admin is speaking, nobody is, or the owner lowers its own (else a card).
// - record_decision: what a person just decided in this chat, so the other
//   chats hear it. Only in a turn the person started with a message they typed,
//   and only in their own words and figures (security audit C2, 2026-11-13): it
//   is recorded as the agent's record of their message, never as the person's
//   own entry.

export const FACT_TOOL_NAMES = ["set_budget", "record_decision"] as const;
export const FACT_TOOL_SET = new Set<string>(FACT_TOOL_NAMES);
/** The approval card set_budget makes (`meta.budget`: connection, monthlyUsd, from, why). */
export const BUDGET_CHANGE_KIND = "budget_change" as const;

const LIMITS = { why: 400, what: 120, value: 200 } as const;

export const FACT_TOOL_DEFS: McpToolDef[] = [
  {
    name: "set_budget",
    description:
      "Set the approved monthly budget for a connection that spends money (an ad account, a payments tool): the one figure tethr and every agent that uses it are held to, shown in Right now. Use it whenever the team agrees a budget, instead of keeping the figure in memory or in a chat. Raising it, or setting the first one, shows the person an approval card under your reply; lowering it usually applies at once (a lowering a member asks for in a chat waits on an admin's card). It doesn't change a campaign's own daily budget (that's the ads tools).",
    inputSchema: {
      type: "object",
      properties: {
        connection: { type: "string", description: 'The connection, by its name in the Connections section (e.g. "Google Ads").' },
        monthly_usd: { type: "number", description: "The budget for a month, in dollars." },
        why: { type: "string", description: "Why this figure, in a sentence. Shown on the approval card." },
      },
      required: ["connection", "monthly_usd", "why"],
    },
  },
  {
    name: "record_decision",
    description:
      'Record a decision the person just made in this chat, in the message they typed, so tethr and the other agents know it on their next turn: what was decided ("Daily budget for the search test") and the value ("$30 a day"). Use their own words and figures: a word or figure that isn\'t in what they wrote is refused, and nothing is recorded. It only works in a turn the person started by typing a message here (not an answer to a card). It records what was said and changes nothing by itself: if the decision moves a budget, a goal or an agent\'s settings, make that change too. Never a customer\'s details.',
    inputSchema: {
      type: "object",
      properties: {
        what: { type: "string", description: "What was decided, in a few words (at most 120 characters)." },
        value: { type: "string", description: "The decision itself: a figure, a yes or no, a choice (at most 200 characters)." },
      },
      required: ["what", "value"],
    },
  },
];

type Scoped = TethrToolContext & { db: Db; companyId: string; threadId: string };

const oneLine = (raw: unknown, max: number) => (typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, max) : "");
const perMonth = (amount: number) => `${formatMoney(amount)} a month`;

/** Why text an agent wrote can't be kept where every chat reads it, or null. */
function unsafeText(text: string): string | null {
  return injectionReason(text) ?? needsPersonReason(text);
}

/** A budget card for this connection already waiting on a person? */
async function pendingBudgetCard(db: Db, companyId: string, connection: string): Promise<boolean> {
  const rows = await db
    .select({ id: tethrOutputs.id })
    .from(tethrOutputs)
    .where(and(eq(tethrOutputs.companyId, companyId), eq(tethrOutputs.kind, BUDGET_CHANGE_KIND), eq(tethrOutputs.status, "gated"), sql`${tethrOutputs.meta}->'budget'->>'connection' = ${connection}`))
    .limit(1);
  return rows.length > 0;
}

/** The approval card's text: labelled lines, read as plain text. */
export function budgetCardBody(card: { connection: string; monthlyUsd: number; from: number | null; plannedLine: string | null; askedBy: string; why: string }): string {
  return [
    `Approved monthly budget for ${card.connection}`,
    `Now: ${card.from === null ? "no approved budget" : perMonth(card.from)}`,
    `Proposed: ${perMonth(card.monthlyUsd)}`,
    ...(card.plannedLine ? [`Planned: ${card.plannedLine}`] : []),
    `Asked by: ${card.askedBy}`,
    "",
    `Why: ${card.why}`,
    "",
    `There is one budget for ${card.connection}: tethr and every agent that uses it are held to it. Spending still follows each one's own settings.`,
  ].join("\n");
}

/** Is this agent the one that owns the connection (facts/owners.ts)? A solo agent that runs it asks for its budget like a lead. */
async function ownsConnection(ctx: Scoped, member: TeamAgent, connection: string): Promise<boolean> {
  const roster = await teamService(ctx.db).list(ctx.companyId);
  return connectionOwner(getIntegrations(ctx.companyId), roster, connection)?.tag === member.tag;
}

/**
 * Does lowering a budget apply at once (phase 31 rights)? When an admin is speaking,
 * when no person is (tethr's or an agent's own work), or when the agent lowers the
 * connection it owns. A member's message otherwise makes it a card for an admin.
 */
async function lowersAtOnce(ctx: Scoped, ownsIt: boolean): Promise<boolean> {
  if (ownsIt) return true;
  const speaker = await speakerOfTurn(ctx.db, ctx.companyId, ctx.runId);
  return speaker === null || speaker.role === "admin";
}

async function setBudget(args: Record<string, unknown>, ctx: Scoped, member: TeamAgent | null): Promise<TethrToolResult> {
  const connection = findConnection(ctx.companyId, oneLine(args.connection, 80));
  const spending = connections(ctx.companyId).map((c) => c.key).filter(canSpend);
  if (!connection || !canSpend(connection.key)) {
    return { text: `set_budget: "${oneLine(args.connection, 80)}" isn't a connection that spends money. The ones that do: ${spending.join(", ")}.`, isError: true };
  }
  const key = connection.key;
  const ownsIt = member ? await ownsConnection(ctx, member, key) : false;
  if (member && !member.lead && !ownsIt) {
    return { text: `set_budget: only tethr, team leads and the agent that owns ${key} set its budget. Tell ${member.leadTag ?? "tethr"} what you'd set and why in your report, or ask the person with the ask tool.`, isError: true };
  }
  if (member && !member.connectors.includes(key)) return { text: `set_budget: ${key} isn't one of your tools, so its budget isn't yours to set.`, isError: true };
  const monthly = parseMonthlyBudget(args.monthly_usd);
  const why = oneLine(args.why, LIMITS.why);
  if (!why) return { text: "set_budget: say in a sentence why this figure (why).", isError: true };
  const unsafe = unsafeText(why);
  if (unsafe) return { text: `set_budget: the why can't be kept (${unsafe}). Say it plainly, without that.`, isError: true };
  const current = approvedBudget(getIntegrations(ctx.companyId), key);
  if (current === monthly) return { text: `The approved ${key} budget is already ${perMonth(monthly)}. Nothing changed.` };

  const asker = byTag(member?.tag);
  if (current !== null && monthly < current && (await lowersAtOnce(ctx, ownsIt))) {
    await setApprovedBudget(ctx.db, ctx.companyId, key, monthly, { by: asker, how: "auto", threadId: ctx.threadId, runId: ctx.runId ?? null, why });
    return {
      text: `Lowered the approved ${key} budget from ${formatMoney(current)} to ${perMonth(monthly)}. It applies now, for tethr and every agent that uses ${key}, and the rest of the team is told. Say in a line that you lowered it and why.`,
      meta: { connection: key, monthlyUsd: monthly, via: "applied" },
    };
  }
  if (await pendingBudgetCard(ctx.db, ctx.companyId, key)) {
    return { text: `A budget for ${key} is already waiting for the person's approval. Don't ask again; it changes when they approve.`, isError: true };
  }
  const router = await orgService(ctx.db).getRouterProfile(ctx.companyId);
  if (!router) return { text: "set_budget isn't available here.", isError: true };
  const planned = await plannedMonthlyFor(ctx.companyId, key).catch(() => null);
  const { gatingService } = await import("../gating.js");
  const output = await gatingService(ctx.db).createOutput({
    companyId: ctx.companyId,
    // From a lead's chat the card is the lead's, so its person is the one buzzed.
    agentId: member?.agentId ?? router.agent.id,
    agentTag: member?.tag ?? router.profile.tag,
    routeRunId: ctx.runId ?? null,
    kind: BUDGET_CHANGE_KIND,
    title: `Approved budget for ${key}: ${perMonth(monthly)}`,
    body: budgetCardBody({
      connection: key,
      monthlyUsd: monthly,
      from: current,
      plannedLine: planned ? `the account is planned at ${formatMoney(planned.amount, planned.currency)} a month now` : null,
      askedBy: member?.tag ?? "tethr",
      why,
    }),
    // A raise in what may be spent rides the money gate: always a person.
    sensitivity: "spend",
    meta: { budget: { connection: key, monthlyUsd: monthly, from: current, why }, threadId: ctx.threadId },
  });
  return {
    text: `Sent for approval: a card for a ${key} budget of ${perMonth(monthly)} is right under your reply (say "the card below"). Until the person approves it, ${current === null ? `${key} has no approved budget` : `the budget stays ${perMonth(current)}`}: plan against that, and don't call set_budget for it again.`,
    meta: { connection: key, monthlyUsd: monthly, outputId: output.id, via: "card" },
  };
}

/** Where a decision was said, as the feed puts it ("recorded from Sam's message in its chat"). */
async function whereSaid(ctx: Scoped, member: TeamAgent | null): Promise<string> {
  if (member) return "its chat";
  if (ctx.threadId === chats.mainThreadId(ctx.companyId)) return "the main chat";
  const ownMain = (await ownChatsService(ctx.db).describe(ctx.companyId, ctx.threadId)).kind === "main";
  return ownMain ? "their own chat" : "a side chat";
}

async function recordDecision(args: Record<string, unknown>, ctx: Scoped, member: TeamAgent | null): Promise<TethrToolResult> {
  const turn = await chatTurnOf(ctx.db, { companyId: ctx.companyId, threadId: ctx.threadId, runId: ctx.runId });
  // A turn tethr started (a task, a check-in, an approval's follow-up) and a card a person answered aren't words they typed.
  if (!isTyped(turn)) {
    return {
      text: "record_decision: nothing was recorded. It only records a decision the person typed in this chat, in the message that started this turn, and this turn wasn't started that way (tethr started it, or it answers a card). If a person needs to decide something, put it to them with the ask tool.",
      isError: true,
    };
  }
  const what = oneLine(args.what, LIMITS.what);
  const value = oneLine(args.value, LIMITS.value);
  if (what.length < 3 || !value) return { text: "record_decision: give what was decided (what) and the decision itself (value).", isError: true };
  const unsafe = unsafeText(`${what}. ${value}`);
  if (unsafe) return { text: `record_decision: that can't be recorded (${unsafe}). Record the decision itself, without that.`, isError: true };
  const missing = notSaid(turn.text, `${what} ${value}`);
  if (missing.length) {
    return {
      text: `record_decision: nothing was recorded. "${missing.slice(0, 8).join('", "')}" isn't in what the person wrote in this turn. Record only what they said, in their own words and figures.`,
      isError: true,
    };
  }
  const person = (await memberById(ctx.db, ctx.companyId, turn.requestedByMemberId))?.name ?? (await personName(ctx.db, ctx.companyId, turn.requestedByUserId));
  const recordedBy = member?.tag ?? "@tethr";
  await recordChange(ctx.db, ctx.companyId, {
    // The agent's record of a person's message: never written as if the person entered it.
    by: byTag(member?.tag),
    kind: "decision",
    subject: what,
    to: value,
    summary: `recorded from ${person}'s message in ${await whereSaid(ctx, member)}: ${what}: ${value}`,
    how: "auto",
    threadId: ctx.threadId,
    runId: ctx.runId ?? null,
    meta: { recordedBy, saidBy: person },
  });
  return {
    text: `Recorded: ${what}: ${value}. tethr and the rest of the team see it on their next turn. This only records what was decided: if it moves a budget, a goal or an agent's settings, make that change too (set_budget, save_metric, update_agent, the ads tools).`,
    meta: { decision: true },
  };
}

/** Run one of the fact tools. Bad input comes back as an error result. */
export async function runFactTool(name: string, args: Record<string, unknown>, ctx: TethrToolContext): Promise<TethrToolResult> {
  if (!ctx.db || !ctx.companyId || !ctx.threadId || ctx.privateTurn || ctx.room) return { text: `${name} isn't available here.`, isError: true };
  const scoped: Scoped = { ...ctx, db: ctx.db, companyId: ctx.companyId, threadId: ctx.threadId };
  try {
    const member = await teamService(ctx.db).byThread(ctx.companyId, ctx.threadId);
    if (member?.sandbox) return { text: `${name} isn't available here.`, isError: true };
    if (name === "set_budget") return await setBudget(args, scoped, member);
    if (name === "record_decision") return await recordDecision(args, scoped, member);
    return { text: `There's no tool called ${name}.`, isError: true };
  } catch (err) {
    if (err instanceof BudgetInputError) return { text: `${name}: ${err.message}`, isError: true };
    throw err;
  }
}
