import { Router, type Request, type Response } from "express";
import { desc, eq } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrIdeas } from "@paperclipai/db";
import { logActivity } from "../services/activity-log.js";
import { getAssistantRunner } from "../tethr/assistant/runner.js";
import { logFailure } from "../tethr/best-effort.js";
import * as chats from "../tethr/chats.js";
import { adminFirstName, CompanyInputError, companyProfileService, firstNameOf, type CompanyProfile, type MemberRow } from "../tethr/company.js";
import { actedBy, callerOf, IdentityInputError, placeUser, unlinkUser, unplacedUsers, type Caller } from "../tethr/identity.js";
import type { Right } from "../tethr/rights.js";
import { GROWTH_PACES, PACE_LABEL, PACE_UPLIFT, type GrowthPace } from "../tethr/goal-pace.js";
import { GoalInputError, goalsService } from "../tethr/goals.js";
import { connectionChecks } from "../tethr/connections.js";
import { getIntegrations, sanitizeIntegrationsPatch, updateIntegrations } from "../tethr/integrations.js";
import { jevHealth } from "../tethr/jev.js";
import { foldInterviewIntoMainChat } from "../tethr/main-chat.js";
import { TETHR_MISSION } from "../tethr/mission.js";
import { describeAllowance, getPace, IDEAS_LEVELS, IDEAS_LEVELS_ORDER, type IdeasLevel } from "../tethr/pace.js";
import { POSITIONS } from "../tethr/positions.js";
import { applyRhythm, operationsThreadId, RHYTHMS, runRhythmNow } from "../tethr/rhythm.js";
import {
  getSetup,
  interviewBrief,
  RHYTHM_KEYS,
  type RhythmKey,
  SETUP_STEPS,
  type SetupStep,
  updateSetup,
  validCron,
  validTimezone,
} from "../tethr/setup.js";
import { slackUserByEmail } from "../tethr/slack.js";
import { assertCompanyAccess, getActorInfo } from "./authz.js";
import { requirePerson, requireRight } from "./tethr-people.js";

// Goals with numbers, tethr's setup (onboarding) and the ideas it offers on its
// own (phases 20-21). Mounted by tethrRoutes (routes/tethr.ts). People only; and
// since phase 31 each change asks for a right (tethr/rights.ts): goals and ideas
// are any member's, the people, the Slack links and the setup are an admin's.

export function tethrSetupRoutes(db: Db): Router {
  const router = Router();

  // ---- Goals with numbers (phase 20) ------------------------------------------
  const answerInputErrors = async (res: Response, run: () => Promise<void>) => {
    try {
      await run();
    } catch (err) {
      if (err instanceof GoalInputError || err instanceof CompanyInputError || err instanceof IdentityInputError) {
        res.status(400).json({ error: err.message });
        return;
      }
      throw err;
    }
  };
  /** A read: any person. */
  const goalRoute =
    (fn: (req: Request, res: Response, companyId: string) => Promise<void>) => async (req: Request, res: Response) => {
      const companyId = req.params.companyId as string;
      assertCompanyAccess(req, companyId);
      if (!requirePerson(req, res)) return;
      await answerInputErrors(res, () => fn(req, res, companyId));
    };
  /** A change: a person who holds the right. */
  const changeRoute =
    (right: Right, what: string, fn: (req: Request, res: Response, companyId: string, caller: Caller) => Promise<void>) => async (req: Request, res: Response) => {
      const companyId = req.params.companyId as string;
      assertCompanyAccess(req, companyId);
      const caller = await requireRight(req, res, db, companyId, right, what);
      if (!caller) return;
      await answerInputErrors(res, () => fn(req, res, companyId, caller));
    };

  router.get("/tethr/:companyId/goals", goalRoute(async (_req, res, companyId) => {
    res.json(await goalsService(db).list(companyId));
  }));
  router.post("/tethr/:companyId/goals", changeRoute("work", "change the goals", async (req, res, companyId) => {
    res.json(await goalsService(db).saveGoal(companyId, (req.body ?? {}) as Record<string, unknown>));
  }));
  router.post("/tethr/:companyId/goals/metrics", changeRoute("work", "change the goals", async (req, res, companyId, caller) => {
    // A target a person moves by hand goes into the change feed under their name.
    const { personBy } = await import("../tethr/facts/who.js");
    const by = caller.name ? { kind: "person" as const, name: caller.name } : await personBy(db, companyId, getActorInfo(req).actorId);
    const who = { by, how: "by_hand" as const };
    res.json(await goalsService(db).saveMetric(companyId, (req.body ?? {}) as Record<string, unknown>, who));
  }));
  router.post("/tethr/:companyId/goals/metrics/:metricId/measurements", changeRoute("work", "record a measurement", async (req, res, companyId) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { recordMeasurementAndReviewTarget } = await import("../tethr/goal-pace.js");
    res.json(await recordMeasurementAndReviewTarget(db, companyId, req.params.metricId as string, { value: body.value, at: body.at, note: body.note }));
  }));
  router.delete("/tethr/:companyId/goals/metrics/:metricId", changeRoute("work", "change the goals", async (req, res, companyId) => {
    await goalsService(db).deleteMetric(companyId, req.params.metricId as string);
    res.json({ ok: true });
  }));

  // ---- Setup / onboarding (phase 20) -------------------------------------------
  /** What the "On its own" step shows: where each switch stands now. */
  const autonomyNow = async (companyId: string) => {
    const cfg = getIntegrations(companyId);
    const { learningStore } = await import("../tethr/learn/store.js");
    return {
      newAgents: cfg.team.newAgents,
      actOnReports: cfg.team.autonomy.actOnReports,
      dailyReview: cfg.team.autonomy.dailyReview,
      learner: learningStore.get(companyId).enabled === true,
      defaultMode: cfg.defaultMode,
    };
  };

  /**
   * A person as the app sees them: whether a sign-in is tied to them, never the sign-in's id.
   * Their email and Slack ID go only to an admin (security audit 2026-11-13, A8): everyone
   * else, and an agent's key, sees whether Slack is linked.
   */
  const personView = ({ userId, ...person }: MemberRow, forAdmin = true) => ({
    ...person,
    ...(forAdmin ? {} : { email: null, slackUserId: null }),
    signInLinked: !!userId,
    slackLinked: !!person.slackUserId,
  });
  const profileView = (profile: CompanyProfile | null, forAdmin = true) =>
    profile ? { ...profile, admin: profile.admin ? personView(profile.admin, forAdmin) : null, members: profile.members.map((m) => personView(m, forAdmin)) } : null;
  /** Is an admin asking (an agent's key never is)? */
  const adminAsks = async (req: Request, companyId: string) => getActorInfo(req).actorType === "user" && (await callerOf(req, db, companyId)).role === "admin";

  router.get("/tethr/:companyId/setup", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const forAdmin = await adminAsks(req, companyId);
    // The pending Slack claim is a stranger's Slack ID and name: an admin's to look at.
    const state = forAdmin ? getSetup(companyId) : { ...getSetup(companyId), slackClaim: null };
    const profile = await companyProfileService(db).get(companyId);
    const pace = getPace(companyId, state.ideas);
    // Phase 32: the "Claude is signed in" row goes by what this Mac's login last said; ask again when that is old.
    const { refreshMacLogin } = await import("../tethr/assistant/logins.js");
    await refreshMacLogin(companyId).catch(() => null);
    res.json({
      state,
      checks: connectionChecks(companyId, profile?.admin?.slackUserId ?? null, await jevHealth()),
      goals: await goalsService(db).list(companyId),
      rhythms: RHYTHMS,
      profile: profileView(profile, forAdmin),
      mission: TETHR_MISSION,
      positions: POSITIONS,
      growthPaces: GROWTH_PACES.map((key) => ({ key, label: PACE_LABEL[key], uplift: PACE_UPLIFT[key] })),
      ideasLevels: IDEAS_LEVELS_ORDER.map((key) => ({ key, label: IDEAS_LEVELS[key].label, blurb: IDEAS_LEVELS[key].blurb })),
      ideasPace: { allowance: pace.allowance, now: describeAllowance(pace.allowance), recent: pace.recent.slice(-10) },
      autonomy: await autonomyNow(companyId),
    });
  });

  // Phase 27: link the admin's Slack member ID by itself (Connections → "That's me"),
  // so Slack reaches the same tethr as the app. Clears the claim it answers.
  router.put("/tethr/:companyId/setup/admin-slack", changeRoute("slackLink", "link the admin's Slack account", async (req, res, companyId, caller) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    // "That's me" links the admin who taps it; on a single-user install that's the first admin.
    const profile = await companyProfileService(db).setAdminSlackId(companyId, body.slackUserId, caller.member?.role === "admin" ? caller.member.id : null);
    const state = await updateSetup(companyId, (s) => ({ ...s, slackClaim: null }));
    await logActivity(db, {
      companyId,
      actorType: "user",
      actorId: getActorInfo(req).actorId,
      action: "tethr_admin_slack_linked",
      entityType: "company",
      entityId: companyId,
      details: { slackUserId: body.slackUserId ?? null, ...actedBy(caller) },
    }).catch(logFailure("activity log"));
    res.json({ state, profile: profileView(profile) });
  }));

  // "Find me in Slack": look the admin up by the email they gave in step 1. Only on
  // a person's click, and only inside the company's own Slack workspace.
  router.post("/tethr/:companyId/setup/slack-lookup", changeRoute("slackLink", "look an admin up in Slack", async (_req, res, companyId, caller) => {
    const email = caller.member?.email ?? (await companyProfileService(db).get(companyId))?.admin?.email ?? null;
    if (!email) {
      res.json({ found: null, reason: "Add your email in Setup → Your company first." });
      return;
    }
    const found = await slackUserByEmail(email);
    res.json({ found, reason: found ? null : "Slack didn't find that email (the Slack app may lack the users:read.email permission). Paste your member ID instead." });
  }));

  // The leadership (the Team page's level 1, 2026-11-11): the people tethr answers to and
  // its agents answer to. Adding, changing and removing them; there's always one admin.
  // Phase 31: only an admin changes who is on the team, their role, their Slack account or
  // which sign-in is theirs, so nobody can raise their own role.
  const peopleChanged = (req: Request, companyId: string, caller: Caller, action: string, person: { id: string; name: string; role: string }) =>
    logActivity(db, {
      companyId,
      actorType: "user",
      actorId: getActorInfo(req).actorId,
      action,
      entityType: "company",
      entityId: companyId,
      details: { personId: person.id, name: person.name, role: person.role, ...actedBy(caller) },
    }).catch(logFailure("activity log"));
  router.get("/tethr/:companyId/people", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!requirePerson(req, res)) return;
    const caller = await callerOf(req, db, companyId);
    const profile = await companyProfileService(db).get(companyId);
    const forAdmin = caller.role === "admin";
    res.json({
      people: (profile?.members ?? []).map((m) => personView(m, forAdmin)),
      positions: POSITIONS,
      // Sign-ins that can open this company and aren't anyone on the team yet: an admin places them.
      unplaced: caller.role === "admin" && !caller.local ? await unplacedUsers(db, companyId) : [],
    });
  });
  router.post("/tethr/:companyId/people", changeRoute("people", "add people", async (req, res, companyId, caller) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const svc = companyProfileService(db);
    let person = await svc.addPerson(companyId, body);
    // Placing a sign-in that isn't on the team yet: the new person is tied to it at once.
    if (typeof body.userId === "string" && body.userId) {
      try {
        person = await placeUser(db, companyId, person.id, body.userId);
      } catch (err) {
        await svc.removePerson(companyId, person.id);
        throw err;
      }
    }
    await peopleChanged(req, companyId, caller, "tethr_person_added", person);
    res.json({ person: personView(person) });
  }));
  router.patch("/tethr/:companyId/people/:id", changeRoute("people", "change people", async (req, res, companyId, caller) => {
    const person = await companyProfileService(db).updatePerson(companyId, req.params.id as string, (req.body ?? {}) as Record<string, unknown>);
    await peopleChanged(req, companyId, caller, "tethr_person_changed", person);
    res.json({ person: personView(person) });
  }));
  router.delete("/tethr/:companyId/people/:id", changeRoute("people", "remove people", async (req, res, companyId, caller) => {
    const person = await companyProfileService(db).removePerson(companyId, req.params.id as string);
    await peopleChanged(req, companyId, caller, "tethr_person_removed", person);
    res.json({ removed: person.id });
  }));
  // Tie a sign-in to a person on the team, or take it off them.
  router.post("/tethr/:companyId/people/:id/link", changeRoute("people", "link a sign-in to a person", async (req, res, companyId, caller) => {
    const person = await placeUser(db, companyId, req.params.id as string, req.body?.userId);
    await peopleChanged(req, companyId, caller, "tethr_person_sign_in_linked", person);
    res.json({ person: personView(person) });
  }));
  router.delete("/tethr/:companyId/people/:id/link", changeRoute("people", "unlink a sign-in", async (req, res, companyId, caller) => {
    const person = await unlinkUser(db, companyId, req.params.id as string);
    await peopleChanged(req, companyId, caller, "tethr_person_sign_in_unlinked", person);
    res.json({ person: personView(person) });
  }));

  // Step 1 (phase 21): the company and you, its admin. The mission is built
  // in; the root goal follows the company's name.
  router.put("/tethr/:companyId/setup/company", changeRoute("setup", "change the company profile", async (req, res, companyId) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const profile = await companyProfileService(db).saveCompanyStep(companyId, body);
    const timezone = validTimezone(body.timezone) ? body.timezone : getSetup(companyId).timezone;
    if (Array.isArray(body.internalAddresses)) {
      const patch = sanitizeIntegrationsPatch({ internalAddresses: body.internalAddresses });
      await updateIntegrations(companyId, { internalAddresses: patch.internalAddresses ?? [] });
    }
    const state = await updateSetup(companyId, (s) => ({ ...s, timezone, steps: { ...s.steps, company: new Date().toISOString() } }));
    await logActivity(db, {
      companyId,
      actorType: "user",
      actorId: getActorInfo(req).actorId,
      action: "tethr_company_profile_saved",
      entityType: "company",
      entityId: companyId,
      details: { name: profile.name, position: profile.admin?.position ?? null },
    }).catch(logFailure("activity log"));
    res.json({ state, profile: profileView(profile) });
  }));

  // Step 2: what to work on first, and how hard the goals push.
  router.put("/tethr/:companyId/setup/focus", changeRoute("setup", "change what tethr works on first", async (req, res, companyId) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const areas = (Array.isArray(body.areas) ? body.areas : [])
      .map((a) => String(a ?? "").replace(/\s+/g, " ").trim().slice(0, 80))
      .filter(Boolean)
      .slice(0, 6);
    if (!areas.length) {
      res.status(400).json({ error: "Pick at least one goal area." });
      return;
    }
    const growthPace = GROWTH_PACES.includes(body.growthPace as GrowthPace) ? (body.growthPace as GrowthPace) : getSetup(companyId).growthPace;
    const autoAdjust = typeof body.autoAdjust === "boolean" ? body.autoAdjust : getSetup(companyId).autoAdjust;
    const goals = await goalsService(db).syncAreas(companyId, areas);
    const state = await updateSetup(companyId, (s) => ({ ...s, areas, growthPace, autoAdjust, steps: { ...s.steps, focus: new Date().toISOString() } }));
    res.json({ state, goals });
  }));

  router.post("/tethr/:companyId/setup/steps/:step", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "setup"))) return;
    const step = req.params.step as SetupStep;
    if (!SETUP_STEPS.includes(step)) {
      res.status(400).json({ error: "Unknown step" });
      return;
    }
    const done = req.body?.done !== false;
    res.json(
      await updateSetup(companyId, (s) => {
        const steps = { ...s.steps };
        if (done) steps[step] = new Date().toISOString();
        else delete steps[step];
        return { ...s, steps };
      }),
    );
  });

  router.post("/tethr/:companyId/setup/interview", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "setup");
    if (!caller) return;
    // The interview runs in the main chat, the one ongoing conversation (an
    // older side-chat interview is folded into it while the main chat is empty).
    await foldInterviewIntoMainChat(db, companyId);
    const state = getSetup(companyId);
    if (state.interviewThreadId && req.body?.restart !== true) {
      res.json({ threadId: state.interviewThreadId, started: false });
      return;
    }
    const actor = getActorInfo(req);
    const profile = await companyProfileService(db).get(companyId);
    const ids = await getAssistantRunner(db).send({
      companyId,
      threadId: chats.mainThreadId(companyId),
      text: interviewBrief(state.areas, { person: firstNameOf(caller.member?.name) ?? adminFirstName(profile), company: profile?.name ?? null, pace: state.growthPace }),
      kind: "system",
      requestedByUserId: actor.actorType === "user" ? actor.actorId : null,
    });
    // The interview is the last step and it's a conversation: once it starts, the
    // setup's forms are done, so the chat doesn't ask the person to "finish setup".
    await updateSetup(companyId, (s) => ({ ...s, interviewThreadId: ids.threadId, completedAt: s.completedAt ?? new Date().toISOString() }));
    res.json({ threadId: ids.threadId, started: true });
  });

  // Phase 27, "On its own": the switches that decide how much tethr does without
  // being asked, in one save. Each goes through the same code as its own page
  // (Integrations → Team, Integrations → Learning).
  router.put("/tethr/:companyId/setup/autonomy", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "setup");
    if (!caller) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const review = (body.dailyReview && typeof body.dailyReview === "object" ? body.dailyReview : {}) as Record<string, unknown>;
    const patch = sanitizeIntegrationsPatch({
      ...(body.defaultMode === "ask" || body.defaultMode === "auto" ? { defaultMode: body.defaultMode } : {}),
      team: {
        newAgents: body.newAgents,
        autonomy: { actOnReports: body.actOnReports, dailyReview: { enabled: review.enabled, time: review.time, weekdaysOnly: review.weekdaysOnly } },
      },
    });
    const before = getIntegrations(companyId);
    const after = await updateIntegrations(companyId, patch);
    const actor = getActorInfo(req);
    const { recordIntegrationsChanges } = await import("../tethr/facts/settings-feed.js");
    await recordIntegrationsChanges(db, companyId, before, after, actor.actorId, caller.name).catch(() => {});
    if (typeof body.learner === "boolean") {
      const { enableLearner, disableLearner, LearnerError } = await import("../tethr/learn/learner.js");
      const who = { userId: actor.actorType === "user" ? actor.actorId : null };
      try {
        if (body.learner) await enableLearner(db, companyId, who);
        else await disableLearner(db, companyId, who);
      } catch (err) {
        if (err instanceof LearnerError) {
          res.status(409).json({ error: err.message });
          return;
        }
        throw err;
      }
    }
    await logActivity(db, {
      companyId,
      actorType: "user",
      actorId: actor.actorId,
      action: "tethr_setup_autonomy_saved",
      entityType: "company",
      entityId: companyId,
      details: { newAgents: patch.team?.newAgents ?? null, learner: typeof body.learner === "boolean" ? body.learner : null, ...actedBy(caller) },
    }).catch(logFailure("activity log"));
    res.json(await updateSetup(companyId, (s) => ({ ...s, steps: { ...s.steps, autonomy: new Date().toISOString() } })));
  });

  router.put("/tethr/:companyId/setup/rhythm", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "setup"))) return;
    const body = (req.body ?? {}) as { timezone?: unknown; rhythm?: Record<string, Record<string, unknown>>; ideas?: Record<string, unknown> };
    const current = getSetup(companyId);
    const timezone = body.timezone === undefined ? current.timezone : body.timezone;
    if (!validTimezone(timezone)) {
      res.status(400).json({ error: "That time zone isn't recognized." });
      return;
    }
    const rhythm = { ...current.rhythm };
    for (const key of RHYTHM_KEYS) {
      const raw = body.rhythm?.[key];
      if (!raw) continue;
      const cron = raw.cron === undefined ? rhythm[key].cron : raw.cron;
      if (!validCron(cron)) {
        res.status(400).json({ error: `${RHYTHMS[key].label}: that schedule isn't valid.` });
        return;
      }
      rhythm[key] = { ...rhythm[key], enabled: raw.enabled === true, slack: raw.slack === true, cron };
    }
    const ideas = { ...current.ideas };
    if (body.ideas && typeof body.ideas === "object") {
      if (IDEAS_LEVELS_ORDER.includes(body.ideas.level as IdeasLevel)) ideas.level = body.ideas.level as IdeasLevel;
      if (typeof body.ideas.adaptive === "boolean") ideas.adaptive = body.ideas.adaptive;
      if (typeof body.ideas.slackListen === "boolean") ideas.slackListen = body.ideas.slackListen;
    }
    const actor = getActorInfo(req);
    const applied = await applyRhythm(db, companyId, rhythm, timezone, { userId: actor.actorId });
    res.json(await updateSetup(companyId, (s) => ({ ...s, timezone, rhythm: applied, ideas, steps: { ...s.steps, rhythm: new Date().toISOString() } })));
  });

  router.post("/tethr/:companyId/setup/rhythm/:key/run", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "setup"))) return;
    const key = req.params.key as RhythmKey;
    if (!RHYTHM_KEYS.includes(key)) {
      res.status(400).json({ error: "Unknown rhythm item" });
      return;
    }
    const actor = getActorInfo(req);
    res.json({ ...(await runRhythmNow(db, companyId, key, { userId: actor.actorId })), threadId: operationsThreadId(companyId) });
  });

  router.post("/tethr/:companyId/setup/complete", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "setup"))) return;
    const done = req.body?.done !== false;
    res.json(await updateSetup(companyId, (s) => ({ ...s, completedAt: done ? new Date().toISOString() : null })));
  });

  // ---- Ideas tethr offered on its own (phase 21) ----------------------------------
  router.get("/tethr/:companyId/ideas", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const { tethrIdeas } = await import("@paperclipai/db");
    const rows = await db.select().from(tethrIdeas).where(eq(tethrIdeas.companyId, companyId)).orderBy(desc(tethrIdeas.createdAt)).limit(50);
    res.json(rows);
  });

  router.post("/tethr/:companyId/ideas/:ideaId/feedback", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "work", "say what you think of an idea"))) return;
    const verdict = req.body?.verdict;
    if (verdict !== "useful" && verdict !== "not_now") {
      res.status(400).json({ error: "verdict must be useful or not_now" });
      return;
    }
    const { resolveIdea } = await import("../tethr/watch.js");
    const idea = await resolveIdea(db, companyId, req.params.ideaId as string, verdict);
    if (!idea) {
      res.status(404).json({ error: "No such idea" });
      return;
    }
    res.json(idea);
  });

  return router;
}
