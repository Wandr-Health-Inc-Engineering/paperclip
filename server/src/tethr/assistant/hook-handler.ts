import type { Db } from "@paperclipai/db";
import { logActivity } from "../../services/activity-log.js";
import { isTainted, markTainted } from "../chats.js";
import { autonomyFor, getIntegrations, modeFor } from "../integrations.js";
import { effectiveSettings, settingsOwner } from "../agent-settings.js";
import { spendAdapterFor } from "../spend/adapters.js";
import { approvalPastBudget } from "../spend/approved.js";
import { checkSpend, withSpendLock, type SpendCheck } from "../spend/guard.js";
import { actionAllowed, actionSettled, approverName } from "../facts/actions.js";
import { holdFor, teamOf } from "../facts/holds.js";
import { ownsSpendingConnection } from "../facts/owners.js";
import type { HookTokenContext } from "./gate.js";
import { canonicalJson, committedByApprovals, consumeGrant, createPendingAction, findPending, inputHash, MAX_APPROVAL_INPUT_CHARS, recordFailure, recordOutcome, shortId } from "./grants.js";
import { classify, decide, resolvesToPrivateHost } from "./policy.js";
import { agentToolRefusal } from "../team-spec.js";
import { sealedThreadTag } from "../learn/learner.js";
import { roomDir } from "../learn/rooms.js";
import { recordSkillUse } from "../learn/skill-use.js";
import { sandboxRefusal } from "./sandbox.js";
import { teamService, type TeamAgent } from "../team.js";
import { connectionRefusal, personalConnectionOf } from "../connections/owners.js";
import { readableRoots, workspaceDir } from "./workspace.js";

// The approval gate's server side (phase 18). The hook script POSTs Claude Code's
// PreToolUse / PostToolUse payload here; we reply with what the script should
// print and its exit code. Pre: allow, deny, or hold for Mark (a card).

export interface HookReply {
  exitCode: number;
  stdout?: string;
  stderr?: string;
}

function preDecision(decision: "allow" | "deny", reason: string): HookReply {
  return {
    exitCode: 0,
    stdout: JSON.stringify({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: reason },
    }),
  };
}

/** What a private turn may use besides tethr's own read tools. */
const PRIVATE_TURN_TOOLS = new Set(["ToolSearch", "TodoWrite"]);

/** tethr's own tools that only send or ask, bringing nothing private back. */
const QUIET_TETHR_TOOLS = new Set(["keyword_ideas", "ask", "checklist", "need_connection", "study", "propose_lesson", "record_decision"]);

/**
 * Whether an allowed call puts private data into the session, so outside pages need
 * an ok for the rest of it (the thread's taint). Connector reads always did; since
 * the security audit (H2, 2026-11-11) so do reading files in 00 Tethr (uploads, CSVs
 * from earlier connector work, filed invoices) and tethr's own tools that return
 * company data (goals, team, Google Ads, scored lists, recall, memory, skills).
 */
export function bringsPrivateData(toolName: string, c: { connector: string | null; server: string | null }): boolean {
  if (c.connector && c.server !== "tethr") return true;
  if (toolName === "Read" || toolName === "Grep") return true;
  if (toolName.startsWith("mcp__tethr__")) return !QUIET_TETHR_TOOLS.has(toolName.slice("mcp__tethr__".length));
  return false;
}

export async function handlePreToolUse(db: Db, ctx: HookTokenContext, payload: Record<string, unknown>): Promise<HookReply> {
  const toolName = String(payload.tool_name ?? "");
  const toolInput = (payload.tool_input ?? {}) as Record<string, unknown>;
  const cfg = getIntegrations(ctx.companyId);
  // Phase 23: in an agent's thread, only its own connectors (and never the
  // shell or tethr's team tools). The turn's deny rules say the same; this is
  // the gate's own check.
  let roster: TeamAgent[];
  try {
    roster = await teamService(db).list(ctx.companyId);
  } catch {
    // An agent's limits can't be checked, so nothing runs (never fall back to tethr's own rights).
    return preDecision("deny", "Tethr approval gate: couldn't check whose chat this is, so this was not done. Try again.");
  }
  const member = roster.find((a) => a.threadId === ctx.threadId) ?? null;
  // Phase 26.6: a sandboxed agent reads and writes only its own sealed folder.
  // The learner's chat with no agent behind it (deleted) gets nothing at all.
  if (!member && sealedThreadTag(ctx.companyId, ctx.threadId)) {
    return preDecision("deny", "Tethr approval gate: blocked. The learner isn't on the team any more, so nothing runs in its chat.");
  }
  // The learner works in one room per turn (desk for a person's message): only that room's tools and folder.
  const room = member?.sandbox ? (ctx.room ?? "desk") : null;
  const sealed = member && room ? roomDir(member.tag, room) : null;
  if (member && room) {
    const refusal = sandboxRefusal(member.tag, toolName, room);
    if (refusal) return preDecision("deny", refusal);
  }
  let c = classify(toolName, toolInput, {
    workspaceDir: sealed ?? workspaceDir().dir,
    readableRoots: sealed ? [sealed] : readableRoots(),
    internalAddresses: cfg.internalAddresses,
    cwd: typeof payload.cwd === "string" && payload.cwd ? payload.cwd : undefined,
  });
  if (member) {
    const refusal = agentToolRefusal({ ...member, setsBudgets: ownsSpendingConnection(cfg, roster, member) }, toolName, c.connector);
    if (refusal) return preDecision("deny", refusal);
  }
  // Phase 33: a connector that comes from a person's Claude login is theirs. Only their
  // own turns use it, or an agent they lent it to. If that can't be checked, nothing runs.
  const turn = { threadId: ctx.threadId, runId: ctx.runId, brain: ctx.brain, job: ctx.job, agent: member };
  try {
    const notTheirs = await connectionRefusal(db, ctx.companyId, toolName, turn);
    if (notTheirs) return preDecision("deny", notTheirs);
  } catch {
    return preDecision("deny", "Tethr approval gate: couldn't check whose connection this is, so this was not done. Try again.");
  }
  // A web page whose name resolves to this Mac or its network is blocked like
  // a literal localhost address (tethr answers loopback requests as Mark). Looked
  // up only for a page about to open: the lookup itself sends the name to its DNS
  // server, so a name that carries data waits for its card first (audit H2).
  const webBlocked = async (): Promise<HookReply | null> => {
    if (c.cls !== "web") return null;
    let host = "";
    try {
      host = new URL(String(toolInput.url ?? "")).hostname.replace(/^\[|\]$/g, "");
    } catch {
      host = "";
    }
    return (await resolvesToPrivateHost(host))
      ? preDecision("deny", "Tethr approval gate: blocked — the chat can't open pages on this computer or its local network, or a page whose address couldn't be looked up.")
      : null;
  };
  // A private turn (the Slack idea check) is built from other people's Slack words,
  // and its answer can land back in that channel: it gets tethr's read tools and
  // nothing else, no connectors, no files, no web (security audit H3, 2026-11-11).
  if (ctx.privateTurn && !PRIVATE_TURN_TOOLS.has(toolName) && !(c.server === "tethr" && c.cls === "read")) {
    return preDecision("deny", "Tethr approval gate: blocked. An idea check only uses tethr's own read tools.");
  }
  // An agent goes by its own settings (a sub-agent by its lead's); tethr by Integrations.
  const lead = member?.leadTag ? (roster.find((a) => a.tag === member.leadTag) ?? null) : null;
  const { mode, autonomy } = member ? effectiveSettings(cfg, settingsOwner(member, lead), c.connector) : { mode: modeFor(cfg, c.connector), autonomy: autonomyFor(cfg, c.connector) };
  // A call that may spend runs its check and its record under one lock per connection,
  // so turns side by side can't each fit under the cap and go over it together (audit M9).
  const spends = !!c.connector && (mode === "auto" || mode === "ask") && (c.cls === "money" || (c.cls === "write" && !!spendAdapterFor(c.connector)));
  const finish = async (): Promise<HookReply> => {
    // Spending: whether this call spends more (an account tethr can read knows a
    // budget cut isn't), and whether it stays under the cap that applies.
    // Money approved on cards and not yet run counts like money spent (audit A4).
    const hash = inputHash(toolName, toolInput);
    let spend: SpendCheck | null = null;
    if (spends) {
      spend = await checkSpend(ctx.companyId, c, toolInput, autonomy, await committedByApprovals(db, ctx.companyId, c.connector!, { threadId: ctx.threadId, hash }));
      c = spend.classified;
    }
    // The learner's research room holds nothing private, so a taint on its chat doesn't hold back its pages.
    const tainted = room === "research" ? false : isTainted(ctx.companyId, ctx.threadId);
    // Someone else owns the account, or changed this last: it asks whatever the settings say.
    let held: string | null;
    try {
      held = await holdFor(db, ctx.companyId, { cfg, roster, classified: c, toolName, toolInput, actor: member });
    } catch {
      return preDecision("deny", "Tethr approval gate: couldn't check who changed this last, so this was not done. Try again.");
    }
    const d = decide(c, { mode, shell: cfg.shell, tainted, autonomy, withinCap: spend?.withinCap, spendNote: spend?.spendNote, held });
    // What a connector did is logged here; tethr's own tools are logged where they run (the tools endpoint).
    const logsHere = !!c.connector && c.server !== "tethr" && c.cls !== "read" && c.cls !== "draft";
    const actorTag = member?.tag ?? "@tethr";
    const logged = { connector: c.connector ?? "", tool: toolName, summary: c.summary, cls: c.cls, by: actorTag, team: teamOf(member), amount: spend?.amount ?? null, threadId: ctx.threadId, runId: ctx.runId };

    if (d.action === "allow") {
      const blocked = await webBlocked();
      if (blocked) return blocked;
      // Once a thread's session has seen connector data, web pages outside Wandr
      // need approval for the rest of that session (a URL can carry data out).
      // Tethr's own tools bring in no private data, so they don't count, except
      // recall: past answers can quote what a connector returned (phase 25).
      if (bringsPrivateData(toolName, c)) {
        try {
          await markTainted(ctx.companyId, ctx.threadId);
        } catch {
          return preDecision("deny", "Tethr approval gate: couldn't note that this chat read private data, so this was not done. Try again.");
        }
      }
      if (d.note === "auto") {
        if (logsHere) {
          try {
            await actionAllowed(ctx.companyId, { ...logged, how: "auto", hash });
          } catch {
            // Money that isn't on the month's record could push a later call past the cap, so it doesn't run.
            if (c.cls === "money") return preDecision("deny", "Tethr approval gate: couldn't record this spending, so it was not done. Try again.");
          }
        }
        await logActivity(db, {
          companyId: ctx.companyId,
          actorType: "agent",
          // The agent that acted, not tethr for every automatic action.
          actorId: actorTag,
          agentId: member?.agentId ?? null,
          action: "tethr_action_auto",
          entityType: "tethr_route_run",
          entityId: ctx.runId,
          details: { tool: toolName, summary: c.summary, connector: c.connector },
        }).catch(() => {});
      }
      return preDecision("allow", "Allowed by Tethr.");
    }
    if (d.action === "deny") return preDecision("deny", d.reason);

    // Needs Mark: run it if he already approved this exact call, else hold it.
    if (canonicalJson(toolInput).length > MAX_APPROVAL_INPUT_CHARS) {
      return preDecision(
        "deny",
        `Tethr approval gate: too long to review on an approval card, so it was not done — ${c.summary}. Make it shorter or split it up.`,
      );
    }
    const outOfBudget = await approvalPastBudget(db, ctx.companyId, ctx.threadId, hash);
    if (outOfBudget) {
      return preDecision(
        "deny",
        `Tethr approval gate: approved, but spending since then puts it past the approved budget, so it waits for an admin now (${shortId(outOfBudget)}) — ${c.summary}. Don't retry it; it runs once an admin approves it.`,
      );
    }
    const granted = await consumeGrant(db, ctx.companyId, ctx.threadId, hash);
    if (granted) {
      const blocked = await webBlocked();
      if (blocked) return blocked;
      if (logsHere) {
        await actionAllowed(ctx.companyId, { ...logged, how: "approved", hash, approvedBy: await approverName(db, ctx.companyId, granted) }).catch(() => {});
      }
      await logActivity(db, {
        companyId: ctx.companyId,
        actorType: "agent",
        actorId: actorTag,
        agentId: member?.agentId ?? null,
        action: "tethr_action_approved_run",
        entityType: "tethr_output",
        entityId: granted,
        details: { tool: toolName, summary: c.summary },
      }).catch(() => {});
      return preDecision("allow", "Approved in tethr.");
    }
    const pending = await findPending(db, ctx.companyId, ctx.threadId, hash);
    if (pending) {
      return preDecision(
        "deny",
        `Tethr approval gate: still waiting for approval in tethr (${shortId(pending.id)}) — ${c.summary}. Don't retry it; it runs once it's approved.`,
      );
    }
    try {
      const card = await createPendingAction(db, {
        ...ctx,
        classified: c,
        toolName,
        toolInput,
        hash,
        note: spend?.spendNote ?? null,
        held,
        // Read here, where the account was just checked: an amount tethr couldn't read is never "inside the budget".
        spend: spend ? { amountUsd: spend.amount, withinBudget: spend.withinCap && spend.amount !== null && !held } : null,
        // A person's own connection: they may decide what goes out through it (card-rights.ts).
        connectionOwnerMemberId: (await personalConnectionOf(db, ctx.companyId, toolName, turn))?.ownerMemberId ?? null,
        ...(member ? { actor: { agentId: member.agentId, tag: member.tag } } : {}),
      });
      return preDecision(
        "deny",
        `Tethr approval gate: sent for approval in tethr (${shortId(card.id)}) — ${c.summary}. It runs once it's approved; don't retry it or work around it.`,
      );
    } catch {
      return preDecision("deny", `Tethr approval gate: couldn't create the approval for this, so it was not done — ${c.summary}.`);
    }
  };
  return spends ? withSpendLock(ctx.companyId, c.connector!, finish) : finish();
}

export async function handlePostToolUse(db: Db, ctx: HookTokenContext, payload: Record<string, unknown>): Promise<HookReply> {
  const toolName = String(payload.tool_name ?? "");
  // A playbook loaded with the Skill tool (phase 28): noted once it has loaded (never a call the gate
  // refused), so Sage and the Skills page see what's used. Never Sage's own rooms or a private turn.
  if (toolName === "Skill" && !ctx.room && !ctx.privateTurn && !responseFailed(payload.tool_response)) {
    const input = (payload.tool_input ?? {}) as Record<string, unknown>;
    const skill = [input.skill, input.name, input.command].find((v): v is string => typeof v === "string" && /^[\w.:-]{1,80}$/.test(v));
    if (skill) {
      const member = await teamService(db).byThread(ctx.companyId, ctx.threadId).catch(() => null);
      if (!member?.sandbox) await recordSkillUse(ctx.companyId, { name: skill.replace(/^.*:/, ""), kind: "playbook", by: member?.tag ?? "@tethr" });
    }
  }
  if (toolName.startsWith("mcp__") || toolName === "Bash" || toolName === "WebFetch") {
    const hash = inputHash(toolName, payload.tool_input ?? {});
    // An approved call that came back with an error is NOT marked sent.
    const failed = responseFailed(payload.tool_response);
    const record = failed ? recordFailure : recordOutcome;
    await record(db, ctx.companyId, ctx.threadId, hash).catch(() => {});
    await actionSettled(db, ctx.companyId, hash, !failed).catch(() => {});
  }
  return { exitCode: 0 };
}

/** Did a tool come back with an error? (MCP results flag isError; some tools
 * return an { error } object.) */
export function responseFailed(response: unknown): boolean {
  if (!response || typeof response !== "object") return false;
  if (Array.isArray(response)) return response.some((r) => responseFailed(r));
  const r = response as Record<string, unknown>;
  return r.isError === true || r.is_error === true || (r.error !== undefined && r.error !== null && r.error !== false);
}
