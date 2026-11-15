import { Router } from "express";
import type { Db } from "@paperclipai/db";
import { panelPathFor } from "../tethr/assistant/attachments.js";
import { getAssistantRunner } from "../tethr/assistant/runner.js";
import { workspaceDir } from "../tethr/assistant/workspace.js";
import * as chats from "../tethr/chats.js";
import { ownChatsService } from "../tethr/own-chats.js";
import { isAreaId } from "../tethr/growth-map/areas.js";
import { growthMap } from "../tethr/growth-map/evidence.js";
import { readPlaybook } from "../tethr/growth-map/playbooks.js";
import { skillUseSince } from "../tethr/learn/skill-use.js";
import { learningStore } from "../tethr/learn/store.js";
import { listStudies } from "../tethr/learn/studies.js";
import { teamService } from "../tethr/team.js";
import { DAY } from "../tethr/time.js";
import { setAreaHidden } from "../tethr/growth-map/store.js";
import type { GrowthMapView } from "../tethr/growth-map/map.js";
import { exploreBrief } from "../tethr/growth-map/text.js";
import { mirrorDir } from "../tethr/mirror.js";
import { logActivity } from "../services/activity-log.js";
import { assertCompanyAccess, getActorInfo } from "./authz.js";
import { requireRight } from "./tethr-people.js";

// Phase 26.9: the growth map for the UI. Read the map (worked out from
// evidence every time; nothing is stored but audits and links), start an audit
// of one area in the main chat ("Explore with tethr", a person's click only),
// and hide or show an area that doesn't apply. Mounted by tethrRoutes.

/** The map for the page: each audit write-up also gets where it opens in the side panel (relative to 00 Tethr). */
function forPage(view: GrowthMapView) {
  const ws = workspaceDir().dir;
  const mirror = mirrorDir();
  return {
    ...view,
    areas: view.areas.map((a) => ({
      ...a,
      lastAudit: a.lastAudit ? { ...a.lastAudit, panelPath: a.lastAudit.file ? panelPathFor(a.lastAudit.file, ws, mirror) : null } : null,
    })),
  };
}

/**
 * Phase 28, for the Skills page: who works with each skill and how often it was loaded
 * this week (keyed `learned:<name>` / `playbook:<name>`), and what Sage is doing.
 */
async function pageExtras(db: Db, companyId: string) {
  const team = await teamService(db).list(companyId);
  const working = team.filter((a) => !a.sandbox && !a.paused);
  const skillUse: Record<string, { uses: number; by: string[]; agents: string[] }> = {};
  const entry = (key: string) => (skillUse[key] ??= { uses: 0, by: [], agents: [] });
  for (const [key, u] of skillUseSince(companyId, new Date(Date.now() - 7 * DAY))) Object.assign(entry(key), { uses: u.count, by: u.by });
  for (const a of working) {
    for (const s of a.skills) entry(`learned:${s.name}`).agents.push(a.tag);
    for (const p of a.playbooks) entry(`playbook:${p}`).agents.push(a.tag);
  }
  const state = learningStore.get(companyId);
  const learner = state.agentTag ? (team.find((a) => a.tag === state.agentTag) ?? null) : null;
  const studies = listStudies(companyId);
  const lastSkill =
    studies
      .flatMap((s) => s.skills.filter((k) => k.status === "applied").map((k) => ({ name: k.name, at: k.at, forAgent: s.forAgent ?? null })))
      .sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
  return {
    skillUse,
    sage: {
      tag: learner?.tag ?? null,
      on: !!state.enabled && !!learner && !learner.paused,
      watching: working.length,
      studying: studies.some((s) => !s.finishedAt),
      lastSkill,
    },
  };
}

export function tethrGrowthMapRoutes(db: Db): Router {
  const router = Router();

  router.get("/tethr/:companyId/growth-map", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    res.json({ ...forPage(await growthMap(db, companyId)), ...(await pageExtras(db, companyId)) });
  });

  router.post("/tethr/:companyId/growth-map/:area/explore", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "change the growth map");
    if (!caller) return;
    const areaId = req.params.area;
    if (!isAreaId(areaId)) {
      res.status(404).json({ error: "There's no such area on the growth map." });
      return;
    }
    const area = (await growthMap(db, companyId)).areas.find((a) => a.id === areaId)!;
    const actor = getActorInfo(req);
    const ids = await getAssistantRunner(db).send({
      companyId,
      threadId: (await ownChatsService(db).mainThreadFor(companyId, caller)) ?? chats.mainThreadId(companyId),
      kind: "system",
      text: exploreBrief(area),
      requestedByUserId: actor.actorType === "user" ? actor.actorId : null,
    });
    res.json(ids);
  });

  // An installed playbook's text, opened from the Skills page. Read-only, and only a
  // growth area's playbook that's installed (readPlaybook checks the name).
  router.get("/tethr/:companyId/growth-map/playbooks/:name", (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const playbook = readPlaybook(String(req.params.name));
    if (!playbook) {
      res.status(404).json({ error: "That playbook isn't installed here." });
      return;
    }
    res.json(playbook);
  });

  router.post("/tethr/:companyId/growth-map/:area/hidden", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!(await requireRight(req, res, db, companyId, "work", "change the growth map"))) return;
    const areaId = req.params.area;
    if (!isAreaId(areaId)) {
      res.status(404).json({ error: "There's no such area on the growth map." });
      return;
    }
    const hidden = req.body?.hidden !== false;
    await setAreaHidden(companyId, areaId, hidden);
    const actor = getActorInfo(req);
    await logActivity(db, {
      companyId,
      actorType: "user",
      actorId: actor.actorId,
      action: hidden ? "tethr_growth_area_hidden" : "tethr_growth_area_shown",
      entityType: "company",
      entityId: companyId,
      details: { area: areaId },
    }).catch(() => undefined);
    res.json({ ...forPage(await growthMap(db, companyId)), ...(await pageExtras(db, companyId)) });
  });

  return router;
}
