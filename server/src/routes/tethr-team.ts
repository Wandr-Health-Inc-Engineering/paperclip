import { Router } from "express";
import { and, count, desc, eq, inArray, max } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrOutputs, tethrRouteRuns } from "@paperclipai/db";
import { openQuestions } from "../tethr/assistant/questions.js";
import { needsYou } from "../tethr/needs-you.js";
import { recheckConnections } from "../tethr/team-needs.js";
import { getAssistantRunner } from "../tethr/assistant/runner.js";
import * as chats from "../tethr/chats.js";
import { ownChatsService } from "../tethr/own-chats.js";
import { adminFirstName, companyProfileService } from "../tethr/company.js";
import { autonomyFor, getIntegrations, modeFor } from "../tethr/integrations.js";
import { AgentSettingsError, effectiveSettings, parseAgentSettings, settingsOwner, settingsSummary, SETTINGLESS_TOOLS, widensSettings, type AgentSettings } from "../tethr/agent-settings.js";
import { kindsForConnector } from "../tethr/assistant/policy.js";
import { choiceForTurn, ModelChoiceError, parseChoicePatch } from "../tethr/assistant/model-choice.js";
import { spendAdapterFor } from "../tethr/spend/adapters.js";
import { getRoster } from "../tethr/overseers.js";
import { getSetup } from "../tethr/setup.js";
import { AGENT_REPORT_SOURCE } from "../tethr/team-report.js";
import { scheduleShort, scheduleWords, TEAM_LIMITS, TeamInputError, teamProposalBrief, validateConnectors, validateIcon } from "../tethr/team-spec.js";
import { describePatch, teamConnectorLabels, teamService, type TeamAgent, type TeamPatch } from "../tethr/team.js";
import { assertCompanyAccess, getActorInfo } from "./authz.js";
import { refuse, requirePerson, requireRight } from "./tethr-people.js";
import { loansView } from "./tethr-connections.js";
import { firstNameOf } from "../tethr/company.js";
import { canChangeAgent } from "../tethr/rights.js";
import { cardRightsService } from "../tethr/card-rights.js";
import { callerOf } from "../tethr/identity.js";
import { setApprovedBudget } from "../tethr/facts/budget.js";
import { personBy } from "../tethr/facts/who.js";
import { agentRunsOn } from "../tethr/assistant/brains.js";

// Phase 23: tethr's team for the UI. The roster with what each agent is doing
// right now, pause/resume (a person's call, applied at once), and "propose a
// starting team" (a system turn in the main chat; under "Ask me" it only makes
// approval cards). Mounted by tethrRoutes (routes/tethr.ts).

/** The monthly cap a settings save gives for one tool, as the agent's settings would read it; undefined when it gives none. */
function capGiven(tools: unknown, tool: string): number | null | undefined {
  const spend = ((tools as Record<string, unknown> | null)?.[tool] as { autonomy?: { spend?: unknown } } | null)?.autonomy?.spend;
  if (!spend || typeof spend !== "object" || !("monthlyCapUsd" in spend)) return undefined;
  const raw = (spend as { monthlyCapUsd?: unknown }).monthlyCapUsd;
  const n = raw === null || raw === "" || raw === undefined ? null : Number(raw);
  return n !== null && Number.isFinite(n) ? Math.round(n) : null;
}

/**
 * The tools whose monthly cap a settings save changes (so the connection's one
 * budget follows it). The sheet sends back the cap it shows with every change to
 * a tool; a cap equal to what was shown is not a change (SF.10, 2026-11-13: an
 * icon or a mode saved again used to rewrite the connection's budget).
 */
function capsChanged(tools: unknown, shown: (tool: string) => number | null): string[] {
  if (!tools || typeof tools !== "object") return [];
  return Object.keys(tools as Record<string, unknown>).filter((tool) => {
    const given = capGiven(tools, tool);
    return given !== undefined && given !== shown(tool);
  });
}

/** A save's tools without the caps it only sent back unchanged, so the agent keeps its own. */
function withoutUnchangedCaps(tools: unknown, changed: string[]): unknown {
  if (!tools || typeof tools !== "object" || Array.isArray(tools)) return tools;
  return Object.fromEntries(
    Object.entries(tools as Record<string, unknown>).map(([tool, value]) => {
      const autonomy = (value as { autonomy?: { spend?: unknown } } | null)?.autonomy;
      if (changed.includes(tool) || !autonomy || typeof autonomy.spend !== "object" || !autonomy.spend) return [tool, value];
      const { monthlyCapUsd: _sentBack, ...spend } = autonomy.spend as Record<string, unknown>;
      return [tool, { ...(value as Record<string, unknown>), autonomy: { ...autonomy, spend } }];
    }),
  );
}

/**
 * What an agent's person asked for goes past what an admin set (security audit
 * 2026-11-13, A3): new tools, a wider mode, kinds that run on their own, a bigger
 * budget, more runs. Only an admin lets an agent do more.
 */
class WiderThanAdminSet extends Error {}

export function tethrTeamRoutes(db: Db): Router {
  const router = Router();

  router.get("/tethr/:companyId/team", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const team = teamService(db);
    const caller = await callerOf(req, db, companyId);
    const agents = await team.list(companyId);
    // Phase 33: which agents' chats the person looking may open (theirs, or all of them for an admin).
    const openChats = await ownChatsService(db).readable(companyId, caller, agents.map((a) => a.threadId));
    const ids = agents.map((a) => a.agentId);
    const tz = getSetup(companyId).timezone;
    const roster = getRoster(companyId);
    const [running, waiting, reports] = ids.length
      ? await Promise.all([
          db
            .select({ agentId: tethrRouteRuns.agentId, n: count() })
            .from(tethrRouteRuns)
            .where(and(inArray(tethrRouteRuns.agentId, ids), inArray(tethrRouteRuns.status, ["queued", "running"])))
            .groupBy(tethrRouteRuns.agentId),
          db
            .select({ agentId: tethrOutputs.agentId, n: count() })
            .from(tethrOutputs)
            .where(and(inArray(tethrOutputs.agentId, ids), inArray(tethrOutputs.status, ["gated", "changes_requested"])))
            .groupBy(tethrOutputs.agentId),
          db
            .select({ agentId: tethrRouteRuns.agentId, at: max(tethrRouteRuns.createdAt) })
            .from(tethrRouteRuns)
            .where(and(inArray(tethrRouteRuns.agentId, ids), eq(tethrRouteRuns.sourceKey, AGENT_REPORT_SOURCE)))
            .groupBy(tethrRouteRuns.agentId),
        ])
      : [[], [], []];
    const by = <T extends { agentId: string | null }>(rows: T[], id: string) => rows.find((r) => r.agentId === id);
    // Its newest report (the card in tethr's chat): the Team page leads with what it last did.
    const latestReport = async (agentId: string) => {
      const [r] = await db
        .select({ runId: tethrRouteRuns.id, body: tethrRouteRuns.resultText, at: tethrRouteRuns.createdAt })
        .from(tethrRouteRuns)
        .where(and(eq(tethrRouteRuns.companyId, companyId), eq(tethrRouteRuns.agentId, agentId), eq(tethrRouteRuns.sourceKey, AGENT_REPORT_SOURCE)))
        .orderBy(desc(tethrRouteRuns.createdAt))
        .limit(1);
      return r ? { runId: r.runId, body: (r.body ?? "").slice(0, 800), at: r.at.toISOString() } : null;
    };
    res.json({
      settings: getIntegrations(companyId).team,
      agents: await Promise.all(
        agents.map(async (a) => ({
          agentId: a.agentId,
          tag: a.tag,
          name: a.name,
          title: a.title,
          mission: a.mission,
          icon: a.icon,
          paused: a.paused,
          threadId: a.threadId,
          chatOpen: openChats.has(a.threadId),
          lead: a.lead,
          leadTag: a.leadTag,
          // The learner (its chat and settings show its studies and pace).
          sandbox: a.sandbox,
          subTeam: agents.filter((s) => s.leadTag === a.tag).map((s) => s.tag),
          goal: a.goalId ? { id: a.goalId, title: a.goalTitle } : null,
          connectors: a.connectors,
          schedule: a.schedule
            ? { ...a.schedule, words: scheduleWords(a.schedule.cron, tz), short: scheduleShort(a.schedule.cron), nextRunAt: (await team.nextRunAt(a))?.toISOString() ?? null }
            : null,
          ownerRole: a.ownerRole,
          ownerName: a.owner?.name ?? (roster[a.ownerRole]?.name || null),
          // The person on the leadership it answers to (people.ts): picked, or whoever fits its job.
          owner: a.owner ? { memberId: a.owner.memberId, name: a.owner.name, title: a.owner.title, chosen: a.owner.chosen } : null,
          // Phase 31: may the person looking change its settings or pause it (an admin, or its person)?
          canChange: canChangeAgent(caller, { ownerMemberId: a.owner?.memberId ?? null }),
          maxRunsPerDay: a.maxRunsPerDay,
          runsToday: await team.runsToday(a.agentId),
          openTasks: await team.openTasks(a.agentId),
          running: Number(by(running, a.agentId)?.n ?? 0) > 0,
          // Approval cards it's waiting on, plus questions it asked that nobody has answered.
          waitingOnYou: Number(by(waiting, a.agentId)?.n ?? 0) + openQuestions(companyId, { agentTag: a.tag }).length,
          lastReportAt: by(reports, a.agentId)?.at ?? null,
          lastReport: await latestReport(a.agentId),
          // Phase 27: connections its job needs that are missing. While any is, it doesn't run.
          waitingFor: [...new Set((await team.unmetNeeds(companyId, a)).map((n) => n.key))],
          budgetMonthlyCents: a.budgetMonthlyCents,
          spentMonthlyCents: a.spentMonthlyCents,
          // What runs on its own and what needs approval (a sub-agent: its lead's settings).
          settingsSummary: summaryFor(a, agents),
          // Phase 28: the learned skills it's told to load.
          skills: a.skills.map((s) => s.name),
          // Phase 29.1: what its turns think on, and which setting decides it.
          modelChoice: modelChoiceFor(companyId, a, agents),
        })),
      ),
    });
  });

  // ---- an agent's own settings (Mark: "if there's a paid ad agent that's the head that's where all the settings should live") ----

  function summaryFor(a: TeamAgent, all: TeamAgent[]) {
    const owner = settingsOwner(a, all.find((x) => x.tag === a.leadTag) ?? null);
    return settingsSummary(Object.keys(owner.settings).length ? owner.settings : undefined, a.connectors);
  }

  /** What an agent thinks on now, its own setting, and what it would follow without one. */
  function modelChoiceFor(companyId: string, a: TeamAgent, all: TeamAgent[]) {
    const lead = all.find((x) => x.tag === a.leadTag) ?? null;
    const base = { companyId, threadId: a.threadId, job: "agents" as const, lead };
    return {
      own: { model: a.model, effort: a.effort },
      now: choiceForTurn({ ...base, agent: a }),
      follows: choiceForTurn({ ...base, agent: { tag: a.tag, model: null, effort: null } }),
    };
  }

  router.get("/tethr/:companyId/team/:tag/settings", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const all = await teamService(db).list(companyId);
    const agent = all.find((a) => a.tag === String(req.params.tag));
    if (!agent) {
      res.status(404).json({ error: "There's no such agent on the team." });
      return;
    }
    const cfg = getIntegrations(companyId);
    const viewer = await callerOf(req, db, companyId);
    const lead = all.find((a) => a.tag === agent.leadTag) ?? null;
    const owner = settingsOwner(agent, lead);
    const tools = agent.connectors.filter((c) => !SETTINGLESS_TOOLS.has(c));
    res.json({
      tag: agent.tag,
      name: agent.name,
      icon: agent.icon,
      // A sub-agent's settings live on its lead.
      settingsFrom: lead ? lead.tag : null,
      // Phase 31: its person or an admin changes it; the approved budget and its person are an admin's.
      canChange: canChangeAgent(viewer, { ownerMemberId: agent.owner?.memberId ?? null }),
      adminOnly: viewer.role !== "admin" ? ["ownerMemberId", "monthlyCapUsd"] : [],
      connectors: agent.connectors,
      tools: tools.map((connector) => {
        const effective = effectiveSettings(cfg, owner, connector);
        return {
          connector,
          // What the company has it at (Off there is off for everyone).
          company: modeFor(cfg, connector),
          own: owner.settings[connector] ?? null,
          mode: effective.mode,
          autonomy: effective.autonomy,
          kinds: kindsForConnector(connector),
          readsAccount: !!spendAdapterFor(connector),
        };
      }),
      // Tools it could be given: on in the company and not its own yet (a sub-agent: only its lead's).
      canAdd: teamConnectorLabels(companyId).filter(
        (c) => !SETTINGLESS_TOOLS.has(c) && !agent.connectors.includes(c) && modeFor(cfg, c) !== "off" && (!lead || lead.connectors.includes(c)),
      ),
      summary: summaryFor(agent, all),
      limits: { budgetMonthlyUsd: agent.budgetMonthlyCents / 100, maxRunsPerDay: agent.maxRunsPerDay, spentMonthlyUsd: agent.spentMonthlyCents / 100 },
      // Its own model and effort (a sub-agent may have its own), and what it follows without them.
      modelChoice: modelChoiceFor(companyId, agent, all),
      // Phase 32: where its work runs, once agents' work was moved off this Mac's login.
      runsOn: agentRunsOn(companyId, agent),
      // Phase 33: the personal connections lent to it, and whose each is.
      loans: await loansView(db, companyId, agent.tag),
      paused: agent.paused,
      // Whom it answers to, and who could be picked (a sub-agent answers to its lead's person).
      owner: agent.owner ? { memberId: agent.owner.memberId, name: agent.owner.name, title: agent.owner.title, chosen: agent.owner.chosen } : null,
      ownerFrom: lead ? lead.tag : null,
      people: ((await companyProfileService(db).get(companyId))?.members ?? [])
        .filter((m) => m.status === "active")
        .map((m) => ({ id: m.id, name: m.name, title: m.title })),
      subTeam: all
        .filter((s) => s.leadTag === agent.tag)
        .map((s) => ({ tag: s.tag, name: s.name, title: s.title, icon: s.icon, paused: s.paused, connectors: s.connectors, budgetMonthlyUsd: s.budgetMonthlyCents / 100, maxRunsPerDay: s.maxRunsPerDay })),
    });
  });

  // A person changes an agent's settings: applied at once (they're the one deciding).
  router.put("/tethr/:companyId/team/:tag/settings", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "change an agent's settings");
    if (!caller) return;
    const actor = getActorInfo(req);
    const team = teamService(db);
    const agent = await team.get(companyId, String(req.params.tag));
    if (!agent) {
      res.status(404).json({ error: "There's no such agent on the team." });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    // Phase 31: an agent's settings are its person's or an admin's. Its person works inside what an
    // admin set: the connection's approved budget and who the agent answers to stay an admin's.
    if (!canChangeAgent(caller, { ownerMemberId: agent.owner?.memberId ?? null })) {
      refuse(res, `Only an admin or ${agent.owner?.name ?? "the person it answers to"} can change ${agent.tag}'s settings.`);
      return;
    }
    // The caps the sheet showed: what this agent runs under now.
    const shownCap = (tool: string) => effectiveSettings(getIntegrations(companyId), agent, tool).autonomy.spend.monthlyCapUsd;
    const newCaps = capsChanged(body.tools, shownCap);
    if (caller.role !== "admin" && (body.ownerMemberId !== undefined || newCaps.length)) {
      refuse(res, body.ownerMemberId !== undefined ? `Only an admin can change who ${agent.tag} answers to.` : "Only an admin can change a connection's approved budget.");
      return;
    }
    try {
      const patch: TeamPatch = {};
      const cfg = getIntegrations(companyId);
      if (body.connectors !== undefined) {
        const lead = agent.leadTag ? await team.get(companyId, agent.leadTag) : null;
        const wanted = validateConnectors(body.connectors, teamConnectorLabels(companyId));
        const off = wanted.filter((c) => !agent.connectors.includes(c) && modeFor(cfg, c) === "off");
        if (off.length) throw new TeamInputError(`${off.join(", ")} ${off.length === 1 ? "is" : "are"} off in Integrations; switch it on there first.`);
        const beyondLead = lead ? wanted.filter((c) => !lead.connectors.includes(c)) : [];
        if (beyondLead.length) throw new TeamInputError(`A sub-agent can only use tools its lead has; ${lead!.tag} doesn't have ${beyondLead.join(", ")}.`);
        const added = wanted.filter((c) => !agent.connectors.includes(c));
        if (caller.role !== "admin" && added.length) throw new WiderThanAdminSet(`new tools (${added.join(", ")})`);
        patch.connectors = wanted;
      }
      if (body.tools !== undefined) {
        if (agent.leadTag) {
          res.status(409).json({ error: `${agent.tag}'s settings live on its lead, ${agent.leadTag}.`, settingsFrom: agent.leadTag });
          return;
        }
        const tools = patch.connectors ?? agent.connectors;
        // An agent that has been following tethr's settings starts from them, so setting one
        // tool doesn't quietly change the others.
        const before: AgentSettings = Object.keys(agent.settings).length
          ? agent.settings
          : Object.fromEntries(
              tools
                .filter((t) => !SETTINGLESS_TOOLS.has(t))
                .map((t) => {
                  const mode = modeFor(cfg, t);
                  return [t, { mode: mode === "off" ? "read" : mode, autonomy: autonomyFor(cfg, t) }];
                }),
            );
        patch.settings = { ...before, ...parseAgentSettings(withoutUnchangedCaps(body.tools, newCaps), tools, { byPerson: true, before }) };
        if (caller.role !== "admin" && widensSettings(before, patch.settings)) throw new WiderThanAdminSet("a wider mode, or something running on its own");
        // There is one budget per connection (phase 30): a cap typed in an agent's sheet is the
        // connection's approved budget, for tethr and every agent that uses it.
        const who = { by: caller.name ? { kind: "person" as const, name: caller.name } : await personBy(db, companyId, actor.actorId), how: "by_hand" as const };
        for (const tool of newCaps) {
          const cap = patch.settings[tool]?.autonomy.spend.monthlyCapUsd ?? null;
          await setApprovedBudget(db, companyId, tool, cap, who);
        }
      }
      if (body.budgetMonthlyUsd !== undefined) {
        const n = Number(body.budgetMonthlyUsd);
        if (!Number.isFinite(n) || n < 1 || n > TEAM_LIMITS.budgetMaxUsd) throw new TeamInputError(`The monthly budget is 1 to ${TEAM_LIMITS.budgetMaxUsd} dollars.`);
        patch.budgetMonthlyUsd = Math.round(n * 100) / 100;
        if (caller.role !== "admin" && Math.round(patch.budgetMonthlyUsd * 100) > agent.budgetMonthlyCents) throw new WiderThanAdminSet("a bigger monthly budget");
      }
      if (body.maxRunsPerDay !== undefined) {
        const n = Number(body.maxRunsPerDay);
        if (!Number.isInteger(n) || n < 1 || n > TEAM_LIMITS.runsMax) throw new TeamInputError(`Runs a day is a whole number from 1 to ${TEAM_LIMITS.runsMax}.`);
        patch.maxRunsPerDay = n;
        if (caller.role !== "admin" && n > agent.maxRunsPerDay) throw new WiderThanAdminSet("more runs a day");
      }
      // Its icon is its own, a sub-agent's too (it's not one of the settings that live on a lead).
      if (body.icon !== undefined) patch.icon = validateIcon(body.icon);
      // So are its model and effort. A person may set anything, a typed model id included; null follows.
      Object.assign(patch, parseChoicePatch({ model: body.model, effort: body.effort }, { byPerson: true }));
      // The person it answers to: someone on the leadership, or null for whoever fits its job.
      if (body.ownerMemberId !== undefined) {
        if (agent.leadTag) {
          res.status(409).json({ error: `${agent.tag} answers to ${agent.leadTag}'s person; change ${agent.leadTag}'s instead.`, ownerFrom: agent.leadTag });
          return;
        }
        if (body.ownerMemberId === null) patch.ownerMemberId = null;
        else {
          const people = (await companyProfileService(db).get(companyId))?.members ?? [];
          const person = people.find((m) => m.id === body.ownerMemberId && m.status === "active");
          if (!person) throw new TeamInputError("That person isn't on the leadership any more.");
          patch.ownerMemberId = person.id;
        }
      }
      if (!Object.keys(patch).length) {
        res.status(400).json({ error: "Nothing to change." });
        return;
      }
      const updated = await team.update(companyId, agent.tag, patch, { userId: actor.actorId, name: caller.name });
      // Its tools, settings, limits, schedule and person reach tethr through the change feed
      // (team.update). Its job's wording isn't in the feed, so tethr gets a note for that.
      const { title, mission, instructions, needs, skills } = patch;
      const job = describePatch(agent, { title, mission, instructions, needs, skills });
      if (job.length) {
        await chats.addNote(companyId, chats.mainThreadId(companyId), `${updated.tag}'s job was changed by hand in tethr: ${job.join("; ")}.`).catch(() => {});
      }
      res.json({ tag: updated.tag, icon: updated.icon, settings: updated.settings, connectors: updated.connectors, owner: updated.owner, model: updated.model, effort: updated.effort });
    } catch (err) {
      if (err instanceof WiderThanAdminSet) {
        refuse(res, `Only an admin can let ${agent.tag} do more than an admin set: ${err.message}. Nothing was changed. Ask an admin, or ask tethr to send them a card.`);
        return;
      }
      if (err instanceof TeamInputError || err instanceof AgentSettingsError || err instanceof ModelChoiceError) {
        res.status(400).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  // Phase 27: everything that waits on a person, as one list (the chat's pill, the
  // Needs you page, the sidebar count).
  router.get("/tethr/:companyId/needs-you", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!requirePerson(req, res, "see what needs a person")) return;
    const caller = await callerOf(req, db, companyId);
    const all = await needsYou(db, companyId, caller);
    // Phase 31: each item says whether the person looking may act on it.
    const asks = [...all.questions, ...all.connections, ...all.checklists];
    const mark = await cardRightsService(db).marker(companyId, caller, all.approvals, asks);
    const marked = {
      approvals: all.approvals.map(mark.card),
      questions: all.questions.map(mark.ask),
      connections: all.connections.map(mark.ask),
      checklists: all.checklists.map(mark.ask),
    };
    // Phase 33: the list is the caller's own (their chats' cards, their agents' cards, what is put to
    // the admins when they are one). An admin may ask for everyone's; `count` is always what is theirs.
    const everyone = caller.role === "admin" && req.query.scope === "everyone";
    const shown = <T extends { yours: boolean }>(items: T[]) => (everyone ? items : items.filter((item) => item.yours));
    const mine = [...marked.approvals, ...marked.questions, ...marked.connections, ...marked.checklists].filter((item) => item.yours).length;
    res.json({
      approvals: shown(marked.approvals),
      questions: shown(marked.questions),
      connections: shown(marked.connections),
      checklists: shown(marked.checklists),
      count: mine,
      total: all.count,
      scope: everyone ? "everyone" : "mine",
    });
  });

  // After a key or a connector setting was saved from a card: close the cards it
  // answers and start what was only waiting on that.
  router.post("/tethr/:companyId/team/recheck", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "work", "check the connections again"))) return;
    res.json(await recheckConnections(db, companyId));
  });

  // Pause or resume an agent. A person deciding this needs no card.
  router.post("/tethr/:companyId/team/:tag/pause", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "pause or resume an agent");
    if (!caller) return;
    const actor = getActorInfo(req);
    const target = await teamService(db).get(companyId, String(req.params.tag));
    if (target && !canChangeAgent(caller, { ownerMemberId: target.owner?.memberId ?? null })) {
      refuse(res, `Only an admin or ${target.owner?.name ?? "the person it answers to"} can pause or resume ${target.tag}.`);
      return;
    }
    try {
      // tethr hears through the change feed (team.setPaused).
      const agent = await teamService(db).setPaused(companyId, String(req.params.tag), req.body?.paused !== false, { userId: actor.actorId, name: caller.name });
      res.json({ tag: agent.tag, paused: agent.paused });
    } catch (err) {
      if (err instanceof TeamInputError) {
        res.status(404).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  // Ask tethr to propose a starting team, in the asker's own main chat.
  router.post("/tethr/:companyId/team/propose", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "ask tethr to suggest agents");
    if (!caller) return;
    const actor = getActorInfo(req);
    const profile = await companyProfileService(db).get(companyId);
    // Phase 33: in the chat of the person who asked.
    const ids = await getAssistantRunner(db).send({
      companyId,
      threadId: (await ownChatsService(db).mainThreadFor(companyId, caller)) ?? chats.mainThreadId(companyId),
      kind: "system",
      text: teamProposalBrief(firstNameOf(caller.member?.name) ?? adminFirstName(profile)),
      requestedByUserId: actor.actorType === "user" ? actor.actorId : null,
    });
    res.json(ids);
  });

  return router;
}
