import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrOutputs, tethrRouteRuns } from "@paperclipai/db";
import { isTethrPersonTurn, TETHR_EFFORTS, TETHR_MODELS, tethrChoiceWhyWords, tethrChoiceWords } from "@paperclipai/shared";
import { isPersonalLabel } from "../connections/loans.js";
import { askerOfAgentTurn } from "../connections/owners.js";
import { ownChatsService } from "../own-chats.js";
import { agentRunsOn } from "./brains.js";
import { gatingService } from "../gating.js";
import { goalsService } from "../goals.js";
import { getIntegrations } from "../integrations.js";
import { orgService } from "../org.js";
import { OVERSEER_ROLES } from "../overseers.js";
import { companyProfileService } from "../company.js";
import { findPerson, ownerFor, personWords, type AgentOwner, type PersonRow } from "../people.js";
import { getSetup } from "../setup.js";
import { findConnection, needResolver } from "../connections.js";
import { announceNewAgent, postJoinedCard } from "../team-report.js";
import { taskIssueForRun } from "../team-run.js";
import {
  goalLine,
  lendsLine,
  scheduleWords,
  TEAM_ICON_CHOICES,
  TEAM_LIMITS,
  TeamInputError,
  teamSpecText,
  validateIcon,
  validateTask,
  validateTeamSpec,
  type TeamAgentSpec,
} from "../team-spec.js";
import { describePatch, GIVEN_SKILLS_MAX, raisesLimits, teamConnectorLabels, teamService, toolChoicePatch, validateSkillNames, validateTeamPatch, widensAutonomy, type TeamAgent, type TeamPatch } from "../team.js";
import { aboveChatLimits, choiceForTurn, splitByLimits } from "./model-choice.js";
import { AgentSettingsError, parseAgentSettings } from "../agent-settings.js";
import { canOwn } from "../facts/owners.js";
import { setOwnedConnections } from "../facts/settings-feed.js";
import { byTag } from "../facts/who.js";
import { speakerOfTurn } from "../identity.js";
import { canChangeAgent, type Who } from "../rights.js";
import type { McpToolDef, TethrToolContext, TethrToolResult } from "./tethr-tools.js";

// Phase 23-24: the tools for running tethr's team, on the "tethr" MCP server.
// - tethr (the main chat and side chats) runs the whole team.
// - A LEAD runs only its own sub-team, from its own chat: its team_list shows
//   it and its sub-agents, create_agent makes a sub-agent under it, assign_task
//   hands work to its sub-agents (a sub-task of the task it's working), and
//   update_agent changes only them.
// - Any other agent is refused (deny rules, the gate and the tools endpoint).
// New agents and changes follow Integrations → Team ("Ask me" = an approval
// card that buzzes the person, "Automatic" = within the team's limits); a raise
// in budget or runs always asks; pausing never does.

const GOAL_PROPS = {
  goal_id: { type: "string", description: "The goal it moves, from goals_list." },
  new_goal: {
    type: "object",
    description: "Or a new goal it will own, saved when the agent is approved. Use it when the effort is new (e.g. a paid ads channel).",
    properties: {
      title: { type: "string", description: 'e.g. "Paid acquisition".' },
      description: { type: "string" },
      metric: {
        type: "object",
        description: "Optional. How it's measured: the same fields as save_metric.",
        properties: {
          name: { type: "string" },
          unit: { type: "string", enum: ["count", "usd", "percent", "number"] },
          source: { type: "string", enum: ["stripe", "posthog", "google_ads", "manual", "other"] },
          method: { type: "string" },
          baseline: { type: "number" },
          target: { type: "number" },
          target_date: { type: "string", description: "YYYY-MM-DD" },
          direction: { type: "string", enum: ["up", "down"] },
        },
        required: ["name", "method", "target", "target_date"],
      },
    },
    required: ["title"],
  },
} as const;

const CHOICE_PROPS = {
  model: {
    type: ["string", "null"],
    enum: [...TETHR_MODELS.map((m) => m.id), null],
    description:
      "The model it thinks on, lightest to heaviest: haiku, sonnet, opus, fable. null follows the team's setting. Give simple, repeated work a lighter one. At or below the chat's model it applies at once; a heavier one is a card for the person.",
  },
  effort: {
    type: ["string", "null"],
    enum: [...TETHR_EFFORTS, null],
    description:
      "How hard it thinks: low is quickest and lightest on the limit, auto is the model's own default, null follows the team's setting. Up to high applies at once; xhigh and max are a card for the person.",
  },
} as const;

export const TEAM_TOOL_DEFS: McpToolDef[] = [
  {
    name: "team_list",
    description:
      "Your team of agents: each one's tag, job, goal, status, schedule, owner, runs used today, open tasks and spend, with sub-teams under their leads, plus the team's limits and whether new agents need approval. Check it before creating or assigning. (A lead sees itself and its sub-team.)",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "create_agent",
    description:
      "Add an agent to the team: one clear job that repeats or needs its own focus. When you recommend an ongoing effort, use this instead of leaving it as advice: e.g. if paid ads look worth trying, propose a lead (lead: true) that owns a new paid-acquisition goal, runs on a schedule, and whose first task is to set up its sub-team (one agent for keywords, one for strategy). It gets its own chat, works the tasks it's given and its schedule, and reports back. Depending on the team setting it's created right away or shown to the person as an approval card under your reply. Never create a duplicate of an agent in team_list. From a lead's chat, this makes a sub-agent on its own team.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: 'A short name, e.g. "Paid Ads".' },
        tag: { type: "string", description: "Optional @tag (lowercase, hyphens). Defaults from the name." },
        title: { type: "string", description: 'Its job title, e.g. "Paid acquisition lead".' },
        mission: { type: "string", description: "One sentence: what it's for and which goal it moves." },
        instructions: {
          type: "string",
          description: "How to do the job: what to look at, how, what to deliver (and where in files/), what good looks like, what to avoid. Written to the agent.",
        },
        lead: {
          type: "boolean",
          description: `true = it can build and run a small sub-team of its own (up to ${TEAM_LIMITS.subAgentsMax} agents). For bigger efforts. Sub-agents can't be leads.`,
        },
        ...GOAL_PROPS,
        connectors: {
          type: "array",
          items: { type: "string" },
          description:
            'The connectors it may use, by their Integrations names (e.g. "Google Drive", "Stripe", "Tethr tools"). Only what the job needs. A sub-agent gets a subset of its lead\'s.',
        },
        schedule: {
          type: "object",
          description: "Optional. When it runs on its own (setup's time zone), at most hourly.",
          properties: {
            cron: { type: "string", description: 'Five-field cron, e.g. "0 9 * * 1" = Mondays at 9:00.' },
            brief: { type: "string", description: "What each scheduled run should do and deliver." },
          },
          required: ["cron", "brief"],
        },
        budget_usd: { type: "number", description: `Monthly spend cap in dollars (default ${TEAM_LIMITS.budgetDefaultUsd}, at most ${TEAM_LIMITS.budgetMaxUsd}).` },
        max_runs_per_day: { type: "number", description: `Most runs a day (default ${TEAM_LIMITS.runsDefault}, at most ${TEAM_LIMITS.runsMax}).` },
        owner: {
          type: "string",
          description:
            "The person on the leadership it answers to, by name (see The company → Your team): its approval cards and questions go to them. Left out, it's whoever's position fits its job. A sub-agent answers to its lead's person.",
        },
        first_task: {
          type: "object",
          description: "Optional. A task to start as soon as it exists (for a lead: often 'set up your sub-team').",
          properties: { title: { type: "string" }, brief: { type: "string" } },
          required: ["title", "brief"],
        },
        icon: { type: "string", enum: TEAM_ICON_CHOICES, description: "Optional: the icon that stands for its job. Left out, one is picked from its name and title." },
        needs: {
          type: "array",
          items: { type: "string" },
          description:
            'Connections the job can\'t be done without, by their names in the Connections section (e.g. "Google Ads", "Stripe"). While one is missing the agent doesn\'t run, and spends nothing, until it\'s connected or the person says to carry on without it. Leave out what it can work without.',
        },
        settings: {
          type: "object",
          additionalProperties: { type: "string", enum: ["read", "ask", "auto"] },
          description:
            'Per tool it has, how far it goes on its own: "read" (looks only), "ask" (each change needs approval, the default) or "auto" (changes run on their own). E.g. { "Google Ads": "auto" }. Spending, reaching outside people and deleting always need approval until a person changes that in the agent\'s settings. Anything on "auto" makes this an approval card. A sub-agent uses its lead\'s settings.',
        },
        ...CHOICE_PROPS,
        why: { type: "string", description: "Why the team needs it, in a sentence or two. Shown on the approval card." },
      },
      required: ["name", "title", "mission", "instructions"],
    },
  },
  {
    name: "assign_task",
    description:
      "Hand one task to an agent on the team. It starts right away in the agent's own chat, and its report comes back to you. Use it for one-off or parallel work that fits an agent's job; keep going meanwhile. From a lead's chat: hand work to your own sub-agents (it becomes a sub-task of the task you're on, and you'll be woken to roll up when they're done).",
    inputSchema: {
      type: "object",
      properties: {
        agent: { type: "string", description: "The agent's @tag." },
        title: { type: "string", description: "The task in a few words." },
        brief: { type: "string", description: "What to do, what to deliver, and anything it needs to know." },
      },
      required: ["agent", "title", "brief"],
    },
  },
  {
    name: "update_agent",
    description:
      "Change an agent on the team: pause or resume it, change its icon, the skills it's given or the model and effort it thinks on, or change its title, mission, instructions, connectors, settings (how far it goes on its own per tool), schedule (null removes it), budget, runs a day or owner. Pausing, a new icon, skills and a lighter model or effort happen at once. Other changes follow the team setting; raising its budget or runs, a heavier model than the chat's, or letting it do more on its own, always asks the person. A lead can change only its own sub-agents.",
    inputSchema: {
      type: "object",
      properties: {
        agent: { type: "string", description: "The agent's @tag." },
        pause: { type: "boolean", description: "true pauses it now; false resumes it." },
        icon: { type: "string", enum: TEAM_ICON_CHOICES, description: "A new icon that fits its job better. Changes at once, no approval." },
        skills: {
          type: ["array", "null"],
          items: { type: "string" },
          description: `The whole list of learned skills (by name, as skill_view shows them, at most ${GIVEN_SKILLS_MAX}) it loads: each task tells it to load them. It replaces the automatic match by its job, so an empty list means none at all; null goes back to the automatic match. Changes at once, no approval.`,
        },
        title: { type: "string" },
        mission: { type: "string" },
        instructions: { type: "string" },
        connectors: { type: "array", items: { type: "string" } },
        schedule: { type: ["object", "null"], properties: { cron: { type: "string" }, brief: { type: "string" } } },
        budget_usd: { type: "number" },
        max_runs_per_day: { type: "number" },
        owner: {
          type: ["string", "null"],
          description: "The person on the leadership it answers to, by name; null goes back to whoever's position fits its job. Changes at once when an admin asked for it; otherwise it's a card for an admin.",
        },
        needs: { type: "array", items: { type: "string" }, description: "The whole list of connections its job can't be done without (replaces the old list)." },
        owns: {
          type: "array",
          items: { type: "string" },
          description:
            'The connections this agent owns, by name, as the whole list (e.g. ["Google Ads"]; an empty list clears it). One agent runs an ad account: a change there by you or another agent then always asks the person first. Left alone, the only lead or solo agent that can change a connection owns it. Only you set this, not a lead. Changes at once when an admin asked for it; otherwise it\'s a card for an admin.',
        },
        settings: {
          type: "object",
          additionalProperties: { type: "string", enum: ["read", "ask", "auto"] },
          description:
            'Per tool it has, how far it goes on its own: "read" (looks only), "ask" (each change needs approval, the default) or "auto" (changes run on their own). E.g. { "Google Ads": "auto" }. Spending, reaching outside people and deleting always need approval until a person changes that in the agent\'s settings. Anything on "auto" makes this an approval card. A sub-agent uses its lead\'s settings.',
        },
        ...CHOICE_PROPS,
        why: { type: "string", description: "Why, in a sentence. Shown on the approval card." },
      },
      required: ["agent"],
    },
  },
];

export const TEAM_TOOL_SET = new Set(TEAM_TOOL_DEFS.map((d) => d.name));

/** The agent kinds an approval card can carry. */
export const TEAM_AGENT_KIND = "team_agent" as const;
export const TEAM_CHANGE_KIND = "team_change" as const;
/** A task someone who may not change the agent asked for: the agent's person decides (rights.ts). */
export const TEAM_TASK_KIND = "team_task" as const;

/** Who is calling: tethr (whole team) or a lead (its own sub-team). */
type Caller = { kind: "tethr" } | { kind: "lead"; agent: TeamAgent };

type Scoped = TethrToolContext & { companyId: string; db: Db };

async function peopleOf(ctx: Scoped): Promise<PersonRow[]> {
  return (await companyProfileService(ctx.db).get(ctx.companyId))?.members ?? [];
}

/**
 * The `owner` of create_agent / update_agent: a person on the leadership (by name), null or
 * "auto" for whoever fits the job, or an old role key (tech, exec, growth). Error text when
 * nobody matches.
 */
function ownerArg(raw: unknown, people: PersonRow[]): { memberId: string | null } | { role: string } | { error: string } | null {
  if (raw === undefined) return null;
  if (raw === null || (typeof raw === "string" && /^(auto|automatic)$/i.test(raw.trim()))) return { memberId: null };
  if (typeof raw === "string" && (OVERSEER_ROLES as readonly string[]).includes(raw.trim().toLowerCase())) return { role: raw.trim().toLowerCase() };
  const found = findPerson(raw, people);
  if (found && "ambiguous" in found) return { error: `more than one person is called ${String(raw)} (${found.ambiguous.join(", ")}); use the full name.` };
  if (found) return { memberId: found.id };
  const names = people.filter((p) => p.status === "active").map((p) => personWords(p));
  return { error: `there's nobody called ${String(raw)} on the leadership${names.length ? `; it's ${names.join(", ")}` : ""}.` };
}

/**
 * What approving would lend the agent, for its card (security re-review R3): a person's
 * own connections among its tools, lent only by the yes of the person it answers to.
 * Said only on a team of several (on a team of one the loan goes without saying).
 */
function lendsOn(connectors: string[], owner: AgentOwner | null, people: PersonRow[]): string | null {
  if (people.filter((p) => p.status === "active").length <= 1) return null;
  const person = owner ? people.find((p) => p.id === owner.memberId) : undefined;
  return lendsLine(
    connectors.filter((label) => isPersonalLabel(label)),
    owner ? { name: owner.name, admin: person?.role === "admin" } : null,
  );
}

/** Who an agent would answer to, in words: a person on the leadership, or whoever fits its job. */
function answersToWords(people: PersonRow[], memberId: string | null): string {
  const person = memberId ? people.find((p) => p.id === memberId) : undefined;
  return person ? personWords(person) : "whoever's position fits its job";
}

const dollars = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;

/** update_agent `owns`: the connections an agent is named the owner of. tethr's call, for a lead or a solo agent, among its own tools. */
function ownsArg(raw: unknown, companyId: string, caller: Caller, agent: TeamAgent): { labels: string[] } | { error: string } {
  if (caller.kind !== "tethr") return { error: "only tethr or a person names an owner." };
  if (!Array.isArray(raw)) return { error: 'give the whole list of connection names, e.g. ["Google Ads"].' };
  if (agent.leadTag) return { error: `${agent.tag} works on ${agent.leadTag}'s team; the lead owns what its team runs.` };
  const labels: string[] = [];
  for (const name of raw) {
    const key = typeof name === "string" ? findConnection(companyId, name)?.key : undefined;
    if (!key || !canOwn(agent, key)) return { error: `${String(name)} isn't one of ${agent.tag}'s tools (${agent.connectors.join(", ") || "none"}).` };
    if (!labels.includes(key)) labels.push(key);
  }
  return { labels };
}

async function callerOf(ctx: Scoped): Promise<Caller | { kind: "refused"; text: string }> {
  if (!ctx.threadId) return { kind: "tethr" };
  const member = await teamService(ctx.db).byThread(ctx.companyId, ctx.threadId);
  if (!member) return { kind: "tethr" };
  if (!member.lead) return { kind: "refused", text: `Only tethr and team leads create agents or hand out work; ${member.tag} isn't a lead.` };
  return { kind: "lead", agent: member };
}

/** The agents a caller may manage. */
function manageable(caller: Caller, agents: TeamAgent[]): TeamAgent[] {
  return caller.kind === "tethr" ? agents : agents.filter((a) => a.leadTag === caller.agent.tag);
}

/**
 * Who the tool acts for (security audit 2026-11-13, A2): the person whose message
 * started this turn, with their rights; null when tethr or a lead acts on its own.
 * What a route keeps for an admin (who an agent answers to, which agent owns a
 * connection, new tools for an agent) applies at once only when an admin is
 * speaking; otherwise it is a card an admin decides.
 */
const speakerOf = (ctx: Scoped): Promise<Who | null> => speakerOfTurn(ctx.db, ctx.companyId, ctx.runId);
const adminSpeaking = (speaker: Who | null) => speaker?.role === "admin";

async function goalTitles(db: Db, companyId: string): Promise<Map<string, string>> {
  const { goals } = await goalsService(db).list(companyId);
  return new Map(goals.map((g) => [g.id, g.title]));
}

async function teamList(ctx: Scoped, caller: Caller): Promise<TethrToolResult> {
  const team = teamService(ctx.db);
  const all = await team.list(ctx.companyId);
  const settings = getIntegrations(ctx.companyId).team;
  const tz = getSetup(ctx.companyId).timezone;
  const describe = async (a: TeamAgent, indent: string) => {
    const [runs, open] = await Promise.all([team.runsToday(a.agentId), team.openTasks(a.agentId)]);
    const reports = `${a.leadTag ?? "tethr"} · answers to ${a.owner ? personWords(a.owner) : "the admin"}`;
    const choice = agentChoice(ctx.companyId, a, all);
    // Phase 32: said only once agents' work was moved off this Mac's login.
    const runsOn = agentRunsOn(ctx.companyId, a);
    return [
      `${indent}- ${a.tag} · ${a.name} · ${a.title}${a.lead ? " · lead" : ""} · ${a.paused ? "paused" : "active"} · ${a.schedule ? scheduleWords(a.schedule.cron, tz) : "on assignment only"}`,
      `${indent}  Mission: ${a.mission}${a.goalTitle ? ` · Goal: ${a.goalTitle}` : ""}`,
      `${indent}  Tools: ${a.connectors.join(", ") || "web search and files only"} · reports to ${reports}`,
      `${indent}  Thinks on: ${tethrChoiceWords(choice)} (${tethrChoiceWhyWords(choice.why)})`,
      ...(runsOn ? [`${indent}  Runs on: ${runsOn.staysOn ?? runsOn.label}`] : []),
      `${indent}  Skills: ${a.skills.length ? a.skills.map((s) => `${s.name}${s.given ? "" : " (its area's)"}`).join(", ") : "no learned skill for its job yet"}${a.playbooks.length ? ` · playbooks: ${a.playbooks.join(", ")}` : ""}`,
      `${indent}  Today: ${runs} of ${a.maxRunsPerDay} runs · open tasks: ${open} of ${TEAM_LIMITS.openTasksMax} · spend: ${dollars(a.spentMonthlyCents)} of ${dollars(a.budgetMonthlyCents)} this month`,
    ];
  };
  if (caller.kind === "lead") {
    const subs = all.filter((a) => a.leadTag === caller.agent.tag);
    const lines = [`Your sub-team: ${subs.length} of ${TEAM_LIMITS.subAgentsMax}. New agents: ${settings.newAgents === "auto" ? "automatic (within the team's limits)" : "need the person's approval"}.`];
    lines.push(...(await describe(caller.agent, "")));
    for (const s of subs) lines.push(...(await describe(s, "  ")));
    if (!subs.length) lines.push("  (No sub-agents yet.)");
    return { text: lines.join("\n") };
  }
  const active = all.filter((a) => !a.paused);
  const header = `Your team: ${active.length} active, ${all.length - active.length} paused. Limits: ${settings.maxAgents} active agents, $${settings.monthlyBudgetUsd} a month together. New agents: ${settings.newAgents === "auto" ? "automatic (within the limits)" : "need the person's approval"}.`;
  if (!all.length) return { text: `${header}\nNo agents yet.` };
  const lines = [header];
  for (const a of all.filter((x) => !x.leadTag)) {
    lines.push(...(await describe(a, "")));
    for (const s of all.filter((x) => x.leadTag === a.tag)) lines.push(...(await describe(s, "  ")));
  }
  return { text: lines.join("\n") };
}

/** What an agent's turns run on, and which setting decides it. */
function agentChoice(companyId: string, agent: TeamAgent, all: TeamAgent[]) {
  return choiceForTurn({ companyId, threadId: agent.threadId, job: "agents", agent, lead: all.find((a) => a.tag === agent.leadTag) ?? null });
}

/** A card for this tag already waiting on the person? */
async function pendingCardFor(db: Db, companyId: string, kind: string, tag: string): Promise<boolean> {
  const rows = await db
    .select({ id: tethrOutputs.id })
    .from(tethrOutputs)
    .where(
      and(
        eq(tethrOutputs.companyId, companyId),
        eq(tethrOutputs.kind, kind),
        eq(tethrOutputs.status, "gated"),
        sql`coalesce(${tethrOutputs.meta}->'spec'->>'tag', ${tethrOutputs.meta}->>'tag') = ${tag}`,
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** Stage an approval card, from tethr or from the lead asking (so its owner is the one buzzed). */
async function stageCard(
  ctx: Scoped,
  caller: Caller,
  card: { kind: typeof TEAM_AGENT_KIND | typeof TEAM_CHANGE_KIND; title: string; body: string; sensitivity: "org" | "spend"; meta: Record<string, unknown> },
) {
  const router = await orgService(ctx.db).getRouterProfile(ctx.companyId);
  if (!router) throw new Error("No @tethr agent in this company.");
  const asker = caller.kind === "lead" ? { agentId: caller.agent.agentId, agentTag: caller.agent.tag } : { agentId: router.agent.id, agentTag: router.profile.tag };
  return gatingService(ctx.db).createOutput({
    companyId: ctx.companyId,
    ...asker,
    routeRunId: ctx.runId ?? null,
    kind: card.kind,
    title: card.title.slice(0, 160),
    body: card.body,
    sensitivity: card.sensitivity,
    meta: { ...card.meta, threadId: ctx.threadId ?? null },
  });
}

/** Is there room under Automatic? Returns why not, or null. */
async function overTeamLimits(ctx: Scoped, budgetUsd: number): Promise<string | null> {
  const settings = getIntegrations(ctx.companyId).team;
  const team = teamService(ctx.db);
  const active = (await team.list(ctx.companyId)).filter((a) => !a.paused);
  if (active.length >= settings.maxAgents) return `the team already has ${active.length} active agents (limit ${settings.maxAgents})`;
  if ((await team.activeBudgetCents(ctx.companyId)) + Math.round(budgetUsd * 100) > settings.monthlyBudgetUsd * 100) {
    return `it would take the team past its $${settings.monthlyBudgetUsd} a month`;
  }
  return null;
}

async function createAgent(ctx: Scoped, caller: Caller, args: Record<string, unknown>): Promise<TethrToolResult> {
  const team = teamService(ctx.db);
  const lead = caller.kind === "lead" ? caller.agent : null;
  if (lead && (await team.subTeam(ctx.companyId, lead.tag)).length >= TEAM_LIMITS.subAgentsMax) {
    return { text: `${lead.tag} already has ${TEAM_LIMITS.subAgentsMax} agents on its team; change one with update_agent instead.`, isError: true };
  }
  // The person it answers to: a name becomes their id (a sub-agent answers to its lead's person).
  const people = await peopleOf(ctx);
  const owner = lead ? null : ownerArg(args.owner, people);
  if (owner && "error" in owner) return { text: `create_agent: owner: ${owner.error}`, isError: true };
  if (owner && "memberId" in owner) {
    const { owner: _owner, ...rest } = args;
    args = { ...rest, ownerMemberId: owner.memberId };
  }
  const spec = validateTeamSpec(args, {
    takenTags: await team.takenTags(ctx.companyId),
    connectors: teamConnectorLabels(ctx.companyId),
    goals: await goalTitles(ctx.db, ctx.companyId),
    lead: lead ? { tag: lead.tag, connectors: lead.connectors } : null,
    ...needResolver(ctx.companyId),
  });
  const needs = spec.needs.map((key) => ({ key, ok: findConnection(ctx.companyId, key)?.ok === true }));
  const missing = needs.filter((n) => !n.ok).map((n) => n.key);
  const waits = missing.length ? ` It needs ${missing.join(", ")}, which ${missing.length === 1 ? "isn't" : "aren't"} connected: it won't run, or spend anything, until that's connected or the person says to carry on without it. Say so.` : "";
  if (await pendingCardFor(ctx.db, ctx.companyId, TEAM_AGENT_KIND, spec.tag)) {
    return { text: `${spec.tag} is already waiting for approval. Don't propose it again.`, isError: true };
  }
  const why = typeof args.why === "string" ? args.why.trim().slice(0, 600) : "";
  const settings = getIntegrations(ctx.companyId).team;
  const tz = getSetup(ctx.companyId).timezone;
  const forTeam = lead ? ` for ${lead.tag}'s team` : "";

  let overLimit: string | null = null;
  // Anything on Automatic is a person's call: it comes as a card even when new agents are automatic.
  const proposesAuto = Object.values(spec.settings).some((s) => s.mode === "auto");
  // So is a heavier model than the chat's, or effort above High: it spends the shared limit faster.
  const heavier = aboveChatLimits(ctx.companyId, { model: spec.model, effort: spec.effort });
  // And who it answers to, when someone is named: an admin's call, unless an admin asked.
  const namesOwner = !!owner && !adminSpeaking(await speakerOf(ctx));
  if (settings.newAgents === "auto" && !proposesAuto && !heavier.length && !namesOwner) {
    overLimit = await overTeamLimits(ctx, spec.budgetMonthlyUsd);
    if (!overLimit) {
      const router = await orgService(ctx.db).getRouterProfile(ctx.companyId);
      const agent = await team.create(ctx.companyId, spec, { via: "auto", agentId: lead?.agentId ?? router?.agent.id ?? null }, { lead });
      await announceNewAgent(ctx.db, ctx.companyId, agent, why);
      const { openNeedCards } = await import("../team-needs.js");
      const unmet = await team.unmetNeeds(ctx.companyId, agent);
      await openNeedCards(ctx.db, ctx.companyId, unmet, ctx.runId ?? null);
      await postJoinedCard(ctx.db, ctx.companyId, agent, { firstTask: unmet.length ? null : (spec.firstTask?.title ?? null), waitingFor: [...new Set(unmet.map((n) => n.key))] });
      return {
        text: [
          `Created ${agent.tag} (${agent.name}, ${agent.title})${forTeam}. It's live${agent.schedule ? ` and runs ${scheduleWords(agent.schedule.cron, tz)}` : ""}.`,
          spec.goal ? `${goalLine(spec.goal, { pending: false })}.` : "",
          waits.trim(),
          missing.length
            ? ""
            : spec.firstTask
              ? `Its first task, "${spec.firstTask.title}", has started; the report will come back to ${lead?.tag ?? "you"}.`
              : "Give it work with assign_task.",
          lead ? "" : "Tell the person what you created and why (a card under your reply already says when it runs).",
        ]
          .filter(Boolean)
          .join(" "),
        meta: { tag: agent.tag, via: "auto" },
      };
    }
  }
  const answersTo = ownerFor(lead ?? spec, people);
  const output = await stageCard(ctx, caller, {
    kind: TEAM_AGENT_KIND,
    title: `New agent${forTeam}: ${spec.name} (${spec.tag}), ${spec.title}`,
    body: teamSpecText(spec, { ownerName: answersTo ? personWords(answersTo) : undefined, timezone: tz, why, leadTag: lead?.tag ?? null, needs, lends: lendsOn(spec.connectors, answersTo, people) }),
    sensitivity: "org",
    meta: { spec, why, leadTag: lead?.tag ?? null },
  });
  return {
    text: `Sent ${spec.tag} for approval${overLimit ? ` (automatic creation is on, but ${overLimit})` : settings.newAgents !== "auto" ? "" : proposesAuto ? " (it would change things on its own, which is the person's call)" : heavier.length ? ` (${heavier.join(" and ")}, which is the person's call)` : namesOwner ? " (who it answers to is an admin's call)" : ""}: a card with its full spec${spec.goal ? " and its goal" : ""} is right under your reply, where they approve or reject it (say "the card below", not Slack or another page). It's created when they approve; don't call create_agent for it again.${waits}${lead ? "" : " Tell them in a line what it's for."}`,
    meta: { tag: spec.tag, outputId: output.id, via: "card" },
  };
}

/**
 * Who asked for a task handed out in this turn (security re-review R1): in tethr's
 * chats, whoever's turn it is (their message, or the chat tethr started it in). In a
 * lead's chat (phase 36), whoever asked for the work the lead is doing, by the same
 * rule the gate uses for the lead itself (connections/owners.ts askerOfAgentTurn): the
 * task it is on while that task is still what its asker asked, the person writing,
 * and for its own schedule or a follow-up tethr started in its chat, the lead's own
 * person. So a sub-agent's work counts as the same ask as its lead's. An edited or
 * reassigned task, one made on core's Issues page, or someone else's message gives
 * the sub-task nobody, as before.
 */
async function askerOfAssign(ctx: Scoped, caller: Caller): Promise<string | null> {
  if (caller.kind === "lead") {
    if (!ctx.runId) return null;
    // The task it is on (the sub-task's parent) is read there, with its print checked.
    const asker = await askerOfAgentTurn(ctx.db, ctx.companyId, caller.agent, { runId: ctx.runId });
    return asker === "own" ? (caller.agent.owner?.memberId ?? null) : asker;
  }
  if (!ctx.runId || !ctx.threadId) return null;
  const [run] = await ctx.db
    .select({ sourceKey: tethrRouteRuns.sourceKey, memberId: tethrRouteRuns.requestedByMemberId })
    .from(tethrRouteRuns)
    .where(and(eq(tethrRouteRuns.id, ctx.runId), eq(tethrRouteRuns.companyId, ctx.companyId)));
  if (run?.memberId && isTethrPersonTurn(run.sourceKey)) return run.memberId;
  // A turn tethr started in tethr's chats is the chat's person's (own-chats.ts turnPerson); in a lead's chat, nobody's.
  return caller.kind === "tethr" && run ? ((await ownChatsService(ctx.db).turnPerson(ctx.companyId, ctx.threadId, ctx.runId))?.memberId ?? null) : null;
}

/** Someone who may not change the agent asked for this task: a card its person decides. */
async function stageTaskCard(ctx: Scoped, agent: TeamAgent, task: { title: string; brief: string }, askedByMemberId: string | null, people: PersonRow[]): Promise<TethrToolResult> {
  const asker = people.find((p) => p.id === askedByMemberId);
  const decider = agent.owner ? agent.owner.name : "an admin";
  const output = await gatingService(ctx.db).createOutput({
    companyId: ctx.companyId,
    agentId: agent.agentId,
    agentTag: agent.tag,
    routeRunId: ctx.runId ?? null,
    kind: TEAM_TASK_KIND,
    title: `Task for ${agent.tag}: ${task.title}`.slice(0, 160),
    body: [`${asker ? personWords(asker) : "Someone"} asked tethr to hand ${agent.tag} this task.`, "", `Task: ${task.title}`, "", task.brief].join("\n"),
    sensitivity: "org",
    meta: { tag: agent.tag, task, askedByMemberId, threadId: ctx.threadId ?? null },
  });
  return {
    text: `${agent.tag} answers to ${decider}, so the task went to ${decider} as a card (right under your reply); ${agent.tag} takes it on when they approve it. Don't hand it over another way. Tell the person that in a line.`,
    meta: { tag: agent.tag, outputId: output.id, via: "card" },
  };
}

async function assignTask(ctx: Scoped, caller: Caller, args: Record<string, unknown>): Promise<TethrToolResult> {
  const tag = typeof args.agent === "string" ? args.agent : "";
  if (!tag.trim()) return { text: "assign_task: give agent (its @tag).", isError: true };
  const task = validateTask(args, "task");
  const team = teamService(ctx.db);
  if (caller.kind === "lead") {
    const target = await team.get(ctx.companyId, tag);
    if (!target || target.leadTag !== caller.agent.tag) return { text: `assign_task: ${tag} isn't on your sub-team. Check team_list.`, isError: true };
  }
  // A person who may not change this agent doesn't hand it work (and its borrowed connections) at once: its person decides.
  const speaker = await speakerOf(ctx);
  const target = speaker && speaker.role !== "admin" ? await team.get(ctx.companyId, tag) : null;
  if (target && speaker && !canChangeAgent(speaker, { ownerMemberId: target.owner?.memberId ?? null })) {
    return stageTaskCard(ctx, target, task, speaker.memberId, await peopleOf(ctx));
  }
  if (caller.kind === "lead") {
    const parentIssueId = ctx.runId ? taskIssueForRun(ctx.runId) : null;
    const askedByMemberId = await askerOfAssign(ctx, caller);
    const { identifier, agent } = await team.assign(ctx.companyId, tag, task, { agentId: caller.agent.agentId, parentIssueId, askedByMemberId });
    return {
      text: `Assigned ${identifier ?? "the task"} to ${agent.tag}: "${task.title}".${parentIssueId ? " It's a sub-task of the task you're on; you'll be woken to roll up when your sub-team is done." : " Its report will come back to your chat."}`,
      meta: { tag: agent.tag, identifier, sub: !!parentIssueId },
    };
  }
  const router = await orgService(ctx.db).getRouterProfile(ctx.companyId);
  const askedByMemberId = await askerOfAssign(ctx, caller);
  const { identifier, agent } = await team.assign(ctx.companyId, tag, task, { agentId: router?.agent.id ?? null, askedByMemberId });
  return {
    text: `Assigned ${identifier ?? "the task"} to ${agent.tag}: "${task.title}". It's starting in its own chat; its report will come back to ${agent.leadTag ?? "this chat"}. Carry on meanwhile.`,
    meta: { tag: agent.tag, identifier },
  };
}

async function updateAgent(ctx: Scoped, caller: Caller, args: Record<string, unknown>): Promise<TethrToolResult> {
  const team = teamService(ctx.db);
  const agent = manageable(caller, await team.list(ctx.companyId)).find(
    (a) => a.tag === `@${String(args.agent ?? "").trim().replace(/^@+/, "").toLowerCase()}`,
  );
  if (!agent) return { text: `update_agent: there's no agent ${String(args.agent ?? "")} you can change. Check team_list.`, isError: true };
  const { agent: _a, pause, icon: rawIcon, skills: rawSkills, why: rawWhy, owner: rawOwner, owns: rawOwns, model: rawModel, effort: rawEffort, ...rest } = args;
  const why = typeof rawWhy === "string" ? rawWhy.trim().slice(0, 600) : "";
  // A person (or "auto") changes whom it answers to, at once; an old role key goes the usual way.
  const people = await peopleOf(ctx);
  const owner = ownerArg(rawOwner, people);
  if (owner && "error" in owner) return { text: `update_agent: owner: ${owner.error}`, isError: true };
  if (owner && "memberId" in owner && agent.leadTag) {
    return { text: `update_agent: ${agent.tag} answers to ${agent.leadTag}'s person; change ${agent.leadTag}'s owner instead.`, isError: true };
  }
  const fields = owner && "role" in owner ? { ...rest, owner: owner.role } : rest;
  // Check everything first, so a bad field never leaves half the change applied.
  // Skills: undefined = untouched, null = back to the automatic match, a list = its whole list.
  let skillNames: string[] | null | undefined;
  if (rawSkills === null) skillNames = null;
  else if (rawSkills !== undefined) {
    skillNames = validateSkillNames(rawSkills);
    const { listSkills } = await import("../hermes/memory-layer.js");
    const known = new Set(listSkills(ctx.companyId).map((s) => s.name));
    const missing = skillNames.filter((n) => !known.has(n));
    if (missing.length) return { text: `update_agent: there's no learned skill called ${missing.join(", ")}. Check the names with skill_view.`, isError: true };
  }
  const icon = rawIcon !== undefined ? validateIcon(rawIcon) : undefined;
  // Model and effort: at or below the chat's model and up to High effort apply at once; the rest is a card.
  const thinking = splitByLimits(ctx.companyId, toolChoicePatch({ model: rawModel, effort: rawEffort }));
  const owns = rawOwns !== undefined ? ownsArg(rawOwns, ctx.companyId, caller, agent) : undefined;
  if (owns && "error" in owns) return { text: `update_agent: owns: ${owns.error}`, isError: true };
  const { settings: rawSettings, ...plainFields } = fields;
  const patch: TeamPatch = { ...validateTeamPatch(plainFields, ctx.companyId), ...thinking.needsPerson };
  if (rawSettings !== undefined) {
    if (agent.leadTag) return { text: `update_agent: ${agent.tag} works under ${agent.leadTag}'s settings; change ${agent.leadTag}'s instead.`, isError: true };
    try {
      patch.settings = parseAgentSettings(rawSettings, patch.connectors ?? agent.connectors, { byPerson: false, before: agent.settings });
    } catch (err) {
      if (err instanceof AgentSettingsError) return { text: `update_agent: ${err.message}`, isError: true };
      throw err;
    }
  }
  if (caller.kind === "lead" && patch.connectors) {
    const extra = patch.connectors.filter((c) => !caller.agent.connectors.includes(c));
    if (extra.length) return { text: `update_agent: a sub-agent can only use tools you have; you don't have ${extra.join(", ")}.`, isError: true };
  }
  // tethr acts for whoever is speaking (audit A2): someone who may not change this agent
  // gets nothing changed at once for them, and an admin's part goes to an admin's card.
  const speaker = await speakerOf(ctx);
  const byAdmin = adminSpeaking(speaker);
  // Security re-review R2: whatever they ask for, the rest of their call is an admin's card too (below).
  const mayChange = !speaker || canChangeAgent(speaker, { ownerMemberId: agent.owner?.memberId ?? null });
  if (!mayChange && (pause !== undefined || skillNames !== undefined || icon !== undefined || Object.keys(thinking.atOnce).length)) {
    const who = agent.owner ? `${agent.owner.name} or an admin` : "an admin";
    return { text: `update_agent: only ${who} can pause, resume or change ${agent.tag}, and that's not the person writing. Nothing was changed; tell them to ask ${who}.`, isError: true };
  }
  // Who it answers to, which connections it owns and new tools are an admin's (the routes say so).
  const forAdmin: { ownerMemberId?: string | null; owns?: string[] } = {};
  if (!byAdmin && owner && "memberId" in owner && owner.memberId !== agent.ownerMemberId) forAdmin.ownerMemberId = owner.memberId;
  if (!byAdmin && owns) forAdmin.owns = owns.labels;
  const adminsPart =
    "ownerMemberId" in forAdmin || !!forAdmin.owns || (!byAdmin && (patch.ownerRole !== undefined || !!patch.connectors?.some((c) => !agent.connectors.includes(c))));

  // What applies at once: pausing, skills (knowledge, not new powers) and an icon (only how it looks).
  const done: string[] = [];
  // For the change feed: who made the change, and in which turn.
  const actor = { tag: caller.kind === "lead" ? caller.agent.tag : "@tethr", threadId: ctx.threadId ?? null, runId: ctx.runId ?? null };
  if (pause === true && !agent.paused) {
    await team.setPaused(ctx.companyId, agent.tag, true, actor);
    done.push(`Paused ${agent.tag}: no scheduled or assigned runs until it's resumed.`);
  }
  if (skillNames === null) {
    await team.update(ctx.companyId, agent.tag, { skills: [], curated: false }, {});
    done.push(`${agent.tag} is back to the automatic match: the learned skills that fit its job reach it.`);
  } else if (skillNames) {
    // tethr (or a lead) decided: this list is the agent's whole list from now on.
    await team.update(ctx.companyId, agent.tag, { skills: skillNames, curated: true }, {});
    done.push(
      skillNames.length
        ? `${agent.tag} now loads ${skillNames.join(", ")}; each task tells it to. That's its whole list, with no automatic match on top.`
        : `${agent.tag} has no learned skills now, not even ones that fit its job; skills: null goes back to the automatic match.`,
    );
  }
  if (icon !== undefined && icon !== agent.icon) {
    await team.update(ctx.companyId, agent.tag, { icon }, {});
    done.push(`${agent.tag}'s icon is now ${icon}.`);
  }
  if (Object.keys(thinking.atOnce).length) {
    const changed = await team.update(ctx.companyId, agent.tag, thinking.atOnce, {});
    const choice = agentChoice(ctx.companyId, changed, await team.list(ctx.companyId));
    done.push(`${agent.tag} now thinks on ${tethrChoiceWords(choice)} (${tethrChoiceWhyWords(choice.why)}), from its next turn.`);
  }
  // Whom it answers to is who hears from it, not a new power: it changes at once when an admin asked.
  if (byAdmin && owner && "memberId" in owner && owner.memberId !== agent.ownerMemberId) {
    const changed = await team.update(ctx.companyId, agent.tag, { ownerMemberId: owner.memberId }, actor);
    done.push(`${agent.tag} answers to ${changed.owner ? personWords(changed.owner) : "the admin"} now: its cards and questions go to them.`);
  }
  // Who owns a connection only ever holds the others back, so it changes at once when an admin asked.
  if (byAdmin && owns) {
    await setOwnedConnections(ctx.db, ctx.companyId, agent.tag, owns.labels, { by: byTag(actor.tag), how: "auto", threadId: actor.threadId, runId: actor.runId });
    done.push(
      owns.labels.length
        ? `${agent.tag} owns ${owns.labels.join(", ")} now: a change there by anyone else asks the person first.`
        : `${agent.tag} is no longer named as an owner; a connection only one agent can change is still that agent's.`,
    );
  }
  const resume = pause === false && agent.paused;
  if (!Object.keys(patch).length && !resume && !adminsPart) {
    return done.length ? { text: done.join(" ") } : { text: "update_agent: nothing to change.", isError: true };
  }
  const settings = getIntegrations(ctx.companyId).team;
  // A heavier model or more effort spends the shared limit faster: like a raise, it always asks.
  const heavier = aboveChatLimits(ctx.companyId, thinking.needsPerson);
  const raises = raisesLimits(agent, patch) || heavier.length > 0;
  // Letting it do more on its own is always a person's call, and so is anything asked by someone who may not change it.
  if (settings.newAgents === "auto" && mayChange && !raises && !widensAutonomy(agent, patch) && !adminsPart) {
    if (Object.keys(patch).length) await team.update(ctx.companyId, agent.tag, patch, actor);
    if (resume) await team.setPaused(ctx.companyId, agent.tag, false, actor);
    done.push(`Updated ${agent.tag}${resume ? " and resumed it" : ""}.`);
    return { text: `${done.join(" ")}${caller.kind === "tethr" ? " Tell the person what changed and why." : ""}` };
  }
  const tz = getSetup(ctx.companyId).timezone;
  const cardPatch: TeamPatch = { ...patch, ...("ownerMemberId" in forAdmin ? { ownerMemberId: forAdmin.ownerMemberId } : {}) };
  const lines = [
    ...(resume ? ["Resume it (scheduled and assigned runs start again)"] : []),
    ...describePatch(agent, patch, tz),
    ...("ownerMemberId" in forAdmin ? [`Answers to: ${answersToWords(people, forAdmin.ownerMemberId ?? null)} (was ${agent.owner ? personWords(agent.owner) : "the admin"})`] : []),
    ...(forAdmin.owns ? [`Owns: ${forAdmin.owns.join(", ") || "nothing"} (a change there by anyone else asks first)`] : []),
  ];
  const lends = lendsOn(patch.connectors?.filter((c) => !agent.connectors.includes(c)) ?? [], agent.owner, people);
  if (lends) lines.push(lends);
  if (heavier.length) lines.push(`This asks you because ${heavier.join(" and ")}: it uses up the shared limit faster.`);
  if (why) lines.push("", `Why: ${why}`);
  const output = await stageCard(ctx, caller, {
    kind: TEAM_CHANGE_KIND,
    title: `Change ${agent.tag}: ${[resume ? "resume" : "", ...Object.keys(cardPatch), ...(forAdmin.owns ? ["owns"] : [])].filter(Boolean).join(", ")}`,
    body: [`${agent.name} (${agent.tag}): ${agent.title}`, "", ...lines].join("\n"),
    // A raise in what it may spend or how often it runs rides the money gate (always a person).
    sensitivity: raises ? "spend" : "org",
    meta: { tag: agent.tag, patch: cardPatch, resume, why, ...(forAdmin.owns ? { owns: forAdmin.owns } : {}) },
  });
  done.push(`Sent the change to ${agent.tag} for approval (the card is right under your reply); it applies when approved.`);
  return { text: done.join(" "), meta: { tag: agent.tag, outputId: output.id } };
}

/** Run one team tool. Errors in the input come back as error results. */
export async function runTeamTool(name: string, args: Record<string, unknown>, ctx: TethrToolContext): Promise<TethrToolResult> {
  if (!ctx.db || !ctx.companyId) return { text: `${name} isn't available here.`, isError: true };
  const scoped: Scoped = { ...ctx, companyId: ctx.companyId, db: ctx.db };
  try {
    const caller = await callerOf(scoped);
    if (caller.kind === "refused") return { text: `${name}: ${caller.text}`, isError: true };
    if (name === "team_list") return await teamList(scoped, caller);
    if (name === "create_agent") return await createAgent(scoped, caller, args);
    if (name === "assign_task") return await assignTask(scoped, caller, args);
    if (name === "update_agent") return await updateAgent(scoped, caller, args);
    return { text: `There's no team tool called ${name}.`, isError: true };
  } catch (err) {
    if (err instanceof TeamInputError) return { text: `${name}: ${err.message}`, isError: true };
    throw err;
  }
}

/** For gating (approve a card): the agent spec a card carries. */
export function specFromCard(meta: unknown): TeamAgentSpec | null {
  const spec = (meta as { spec?: TeamAgentSpec } | null)?.spec;
  return spec && typeof spec.tag === "string" ? spec : null;
}
