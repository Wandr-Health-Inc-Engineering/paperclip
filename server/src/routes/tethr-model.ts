import { Router } from "express";
import type { Db } from "@paperclipai/db";
import { logActivity } from "../services/activity-log.js";
import * as chats from "../tethr/chats.js";
import { choiceForJob, choiceForTurn, ModelChoiceError, parseChoicePatch, turnJob } from "../tethr/assistant/model-choice.js";
import { costDays, usageCost } from "../tethr/assistant/usage-cost.js";
import { teamService } from "../tethr/team.js";
import { assertCompanyAccess, getActorInfo } from "./authz.js";
import { callerOf } from "../tethr/identity.js";
import { requirePerson, requireRight } from "./tethr-people.js";
import { chatGuards } from "./tethr-chat-access.js";

// Phase 29.1: what a chat thinks on (its own model and effort, picked by a
// person), and the cost meter. Mounted by tethrRoutes (routes/tethr.ts).

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function tethrModelRoutes(db: Db): Router {
  const router = Router();

  /** What a person's next message in this chat runs on, its own pick, and whose chat it is. */
  async function chatChoice(companyId: string, threadId: string) {
    const all = await teamService(db).list(companyId);
    const agent = all.find((a) => a.threadId === threadId) ?? null;
    const lead = (agent?.leadTag && all.find((a) => a.tag === agent.leadTag)) || null;
    const base = { companyId, threadId, job: turnJob({ agentThread: !!agent }), lead };
    // An agent's chat has no pick of its own: its setting is the agent's.
    const own = agent ?? chats.getChoice(companyId, threadId);
    return {
      agentTag: agent?.tag ?? null,
      pick: { model: own?.model ?? null, effort: own?.effort ?? null },
      choice: choiceForTurn({ ...base, agent }),
      // What it runs on with no pick here (what Reset goes back to).
      follows: agent ? choiceForTurn({ ...base, agent: { tag: agent.tag, model: null, effort: null } }) : choiceForJob(companyId, base.job),
    };
  }

  router.get("/tethr/:companyId/chats/:threadId/model-choice", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const threadId = req.params.threadId as string;
    if (!UUID_RE.test(threadId)) {
      res.status(400).json({ error: "threadId must be a uuid" });
      return;
    }
    if (!requirePerson(req, res, "open a chat")) return;
    if (!(await chatGuards(db).requireChat(res, companyId, await callerOf(req, db, companyId), threadId, "read"))) return;
    res.json(await chatChoice(companyId, threadId));
  });

  // A person picks the model and effort for one chat. It applies from the next
  // message; null (or both parts null) goes back to following the settings.
  router.put("/tethr/:companyId/chats/:threadId/model-choice", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    const caller = await requireRight(req, res, db, companyId, "work", "choose what a chat runs on");
    if (!caller) return;
    const threadId = req.params.threadId as string;
    if (!UUID_RE.test(threadId)) {
      res.status(400).json({ error: "threadId must be a uuid" });
      return;
    }
    if (!(await chatGuards(db).requireChat(res, companyId, caller, threadId, "manage"))) return;
    const agent = await teamService(db).byThread(companyId, threadId);
    if (agent) {
      res.status(409).json({ error: `This is ${agent.tag}'s chat: it runs on ${agent.tag}'s own setting. Change it in ${agent.tag}'s settings.`, agentTag: agent.tag });
      return;
    }
    const body: unknown = req.body;
    let patch;
    try {
      patch = body && typeof body === "object" ? parseChoicePatch(body as { model?: unknown; effort?: unknown }, { byPerson: true }) : { model: null, effort: null };
    } catch (err) {
      if (err instanceof ModelChoiceError) {
        res.status(400).json({ error: err.message });
        return;
      }
      throw err;
    }
    // Only the parts named change; the pick that results is what's saved.
    const before = chats.getChoice(companyId, threadId) ?? {};
    const model = patch.model === undefined ? before.model : (patch.model ?? undefined);
    const effort = patch.effort === undefined ? before.effort : (patch.effort ?? undefined);
    await chats.setChoice(companyId, threadId, { ...(model ? { model } : {}), ...(effort ? { effort } : {}) });
    await logActivity(db, {
      companyId,
      actorType: "user",
      actorId: getActorInfo(req).actorId,
      action: "tethr_chat_model_choice",
      entityType: "company",
      entityId: companyId,
      details: { threadId, model: model ?? null, effort: effort ?? null },
    }).catch(() => {});
    res.json(await chatChoice(companyId, threadId));
  });

  // The cost meter: what the last days' turns would cost on an API key, by
  // agent, by kind of work and by model.
  router.get("/tethr/:companyId/usage/cost", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (!requirePerson(req, res, "see what tethr's work would cost")) return;
    res.json(await usageCost(db, companyId, costDays(req.query.days)));
  });

  return router;
}
