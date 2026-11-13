import type { Db } from "@paperclipai/db";
import type { AgentSettings } from "../agent-settings.js";
import { autonomyFor, getIntegrations, modeFor, updateIntegrations, type ConnectorAutonomy, type IntegrationsConfig } from "../integrations.js";
import { scheduleWords, type TeamSchedule } from "../team-spec.js";
import { budgetSummary } from "./budget.js";
import { recordChangeSafely, type ChangeHow, type ChangeInput } from "./changes.js";
import { byTag, personName, TETHR, type ChangeBy } from "./who.js";

// Settings that changed, as feed entries (phase 30): a cap or a mode on
// Integrations or in an agent's settings, an agent paused, resumed,
// rescheduled or given a new person. Each is one plain line, so the main chat
// and the agent concerned read the same thing on their next turn.

const MODE_WORDS: Record<string, string> = { off: "Off", read: "Read only", ask: "Approval needed", auto: "Automatic" };
const modeWords = (mode: string) => MODE_WORDS[mode] ?? mode;
const kindWords = (mode: string) => (mode === "auto" ? "run on its own" : "ask first");

export interface FeedWho {
  by: ChangeBy;
  how: ChangeHow;
  approvedBy?: string | null;
  threadId?: string | null;
  runId?: string | null;
}

/** Who changes a team agent (team.ts Actor): a person by hand, a card a person approved, or tethr or a lead on its own. */
export interface FeedActor {
  userId?: string | null;
  /** The agent (or @tethr) that asked for or made the change. */
  tag?: string | null;
  /** The change was approved on a card: `userId` is who approved it, `tag` who asked. */
  viaCard?: boolean;
  threadId?: string | null;
  runId?: string | null;
}

export async function whoFromActor(db: Db, companyId: string, actor: FeedActor): Promise<FeedWho> {
  const where = { threadId: actor.threadId ?? null, runId: actor.runId ?? null };
  if (actor.viaCard && actor.userId) return { by: byTag(actor.tag), how: "approved", approvedBy: await personName(db, companyId, actor.userId), ...where };
  if (actor.userId) return { by: { kind: "person", name: await personName(db, companyId, actor.userId) }, how: "by_hand", ...where };
  return { by: actor.tag ? byTag(actor.tag) : TETHR, how: "auto", ...where };
}

interface ToolSetting {
  mode: string;
  autonomy: ConnectorAutonomy;
}

/** How one tool's setting changed, in lines ("switched Gmail from Approval needed to Automatic"). The budget isn't here: it has its own change. */
function settingLines(tool: string, before: ToolSetting, after: ToolSetting, whose = ""): string[] {
  const of = whose ? `${whose}'s ` : "";
  const lines: string[] = [];
  if (before.mode !== after.mode) lines.push(`switched ${of}${tool} from ${modeWords(before.mode)} to ${modeWords(after.mode)}`);
  if (before.autonomy.spend.mode !== after.autonomy.spend.mode) lines.push(`set ${of}${tool} spending to ${kindWords(after.autonomy.spend.mode)}`);
  if (before.autonomy.outside !== after.autonomy.outside) lines.push(`set ${of}${tool} reaching outside people to ${kindWords(after.autonomy.outside)}`);
  if (before.autonomy.deletes !== after.autonomy.deletes) lines.push(`set ${of}${tool} deleting to ${kindWords(after.autonomy.deletes)}`);
  return lines;
}

/** What a save on Integrations changed: modes, what runs on its own, budgets, owners, the team's limits. */
export function integrationsChanges(before: IntegrationsConfig, after: IntegrationsConfig): Array<Pick<ChangeInput, "kind" | "summary" | "subject" | "connector" | "from" | "to">> {
  const out: Array<Pick<ChangeInput, "kind" | "summary" | "subject" | "connector" | "from" | "to">> = [];
  const setting = (summary: string, subject: string, connector: string | null = null) => out.push({ kind: "setting", summary, subject, connector });
  if (before.defaultMode !== after.defaultMode) setting(`set the default for connected tools from ${modeWords(before.defaultMode)} to ${modeWords(after.defaultMode)}`, "default mode");
  if (before.shell !== after.shell) setting(`switched the shell ${after.shell === "ask" ? "on (each command asks first)" : "off"}`, "shell");
  for (const label of new Set([...Object.keys(before.connectors), ...Object.keys(after.connectors)])) {
    const was = { mode: modeFor(before, label), autonomy: autonomyFor(before, label) };
    const now = { mode: modeFor(after, label), autonomy: autonomyFor(after, label) };
    for (const line of settingLines(label, was, now)) setting(line, label, label);
    if (was.autonomy.spend.monthlyCapUsd !== now.autonomy.spend.monthlyCapUsd) {
      out.push({ kind: "budget", summary: budgetSummary(label, was.autonomy.spend.monthlyCapUsd, now.autonomy.spend.monthlyCapUsd), subject: label, connector: label });
    }
    const [ownerWas, ownerNow] = [before.connectors[label]?.owner ?? null, after.connectors[label]?.owner ?? null];
    if (ownerWas !== ownerNow) setting(ownerNow ? `made ${ownerNow} the owner of ${label}` : `cleared ${label}'s owner (it was ${ownerWas})`, label, label);
  }
  if (before.team.newAgents !== after.team.newAgents) setting(`set new agents to ${after.team.newAgents === "auto" ? "be added on their own, within the team's limits" : "need approval"}`, "team");
  if (before.team.maxAgents !== after.team.maxAgents || before.team.monthlyBudgetUsd !== after.team.monthlyBudgetUsd) {
    setting(`set the team's limits to ${after.team.maxAgents} active agents and $${after.team.monthlyBudgetUsd} a month together`, "team");
  }
  return out;
}

/** Put what a person changed on Integrations into the feed. Best effort. */
export async function recordIntegrationsChanges(db: Db, companyId: string, before: IntegrationsConfig, after: IntegrationsConfig, userId: string | null): Promise<void> {
  const changes = integrationsChanges(before, after);
  if (!changes.length) return;
  const by: ChangeBy = { kind: "person", name: await personName(db, companyId, userId) };
  for (const change of changes) await recordChangeSafely(db, companyId, { ...change, by, how: "by_hand" });
}

/** The fields of a team agent a change to it is described from. */
export interface AgentFacts {
  tag: string;
  paused: boolean;
  connectors: string[];
  settings: AgentSettings;
  schedule: TeamSchedule | null;
  budgetMonthlyCents: number;
  maxRunsPerDay: number;
  owner: { name: string } | null;
}

const dollars = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;

/** What changed about an agent, as feed entries. Looks, skills and its job's wording aren't facts the others plan around, so they're left out. */
export function agentChanges(before: AgentFacts, after: AgentFacts, timezone?: string): Array<Pick<ChangeInput, "kind" | "summary" | "from" | "to">> {
  const tag = after.tag;
  const out: Array<Pick<ChangeInput, "kind" | "summary" | "from" | "to">> = [];
  if (before.paused !== after.paused) out.push({ kind: "agent", summary: after.paused ? `paused ${tag}: no scheduled or assigned runs until it's resumed` : `resumed ${tag}` });
  const [was, now] = [before.schedule?.cron ?? null, after.schedule?.cron ?? null];
  if (was !== now) {
    out.push({
      kind: "agent",
      summary: now ? `rescheduled ${tag}: it runs ${scheduleWords(now, timezone)} now` : `took ${tag} off its schedule: it runs only when it's handed work`,
      from: was ? scheduleWords(was, timezone) : "no schedule",
      to: now ? scheduleWords(now, timezone) : "no schedule",
    });
  }
  if ((before.owner?.name ?? null) !== (after.owner?.name ?? null)) out.push({ kind: "agent", summary: `${tag} answers to ${after.owner?.name ?? "the admin"} now`, from: before.owner?.name ?? null, to: after.owner?.name ?? null });
  if (before.budgetMonthlyCents !== after.budgetMonthlyCents) {
    out.push({ kind: "setting", summary: `set ${tag}'s own monthly budget from ${dollars(before.budgetMonthlyCents)} to ${dollars(after.budgetMonthlyCents)}`, from: dollars(before.budgetMonthlyCents), to: dollars(after.budgetMonthlyCents) });
  }
  if (before.maxRunsPerDay !== after.maxRunsPerDay) out.push({ kind: "setting", summary: `set ${tag}'s runs a day from ${before.maxRunsPerDay} to ${after.maxRunsPerDay}`, from: String(before.maxRunsPerDay), to: String(after.maxRunsPerDay) });
  if (before.connectors.join("|") !== after.connectors.join("|")) out.push({ kind: "setting", summary: `changed ${tag}'s tools to ${after.connectors.join(", ") || "none"}`, from: before.connectors.join(", ") || "none", to: after.connectors.join(", ") || "none" });
  for (const [tool, next] of Object.entries(after.settings)) {
    const prev = before.settings[tool];
    // A tool it just got starts on its default: the tools line above already says it has it.
    if (!prev) continue;
    for (const summary of settingLines(tool, prev, next, tag)) out.push({ kind: "setting", summary });
  }
  return out;
}

/** Put a change to a team agent into the feed. Best effort. */
export async function recordAgentChanges(db: Db, companyId: string, before: AgentFacts, after: AgentFacts, actor: FeedActor, timezone?: string): Promise<void> {
  const changes = agentChanges(before, after, timezone);
  if (!changes.length) return;
  const who = await whoFromActor(db, companyId, actor);
  for (const change of changes) await recordChangeSafely(db, companyId, { ...change, ...who, subject: after.tag, meta: { agentTag: after.tag } });
}

/**
 * Name the agent that owns a connection (null clears it, back to whoever is the
 * only one that can change it), and put that in the feed. Ownership only ever
 * holds others back: a change to an ad account by anyone but its owner asks first.
 */
export async function setConnectionOwner(db: Db, companyId: string, connector: string, ownerTag: string | null, who: FeedWho): Promise<void> {
  const cfg = getIntegrations(companyId);
  const was = cfg.connectors[connector]?.owner ?? null;
  if (was === ownerTag) return;
  await updateIntegrations(companyId, { connectors: { [connector]: { ...cfg.connectors[connector], mode: modeFor(cfg, connector), owner: ownerTag } } });
  await recordChangeSafely(db, companyId, {
    ...who,
    kind: "setting",
    subject: connector,
    connector,
    from: was,
    to: ownerTag,
    summary: ownerTag ? `made ${ownerTag} the owner of ${connector}` : `cleared ${connector}'s owner (it was ${was})`,
    meta: ownerTag ? { agentTag: ownerTag } : {},
  });
}
