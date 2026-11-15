import {
  isHeavierTethrModel,
  isHeavyTethrEffort,
  isListedTethrModel,
  isTethrEffort,
  isTethrModelId,
  TETHR_EFFORT_FREE_UP_TO,
  TETHR_EFFORT_LABELS,
  TETHR_MODELS,
  tethrModelLabel,
  type TethrChoiceSource,
  type TethrEffort,
  type TethrJobChoice,
  type TethrModelChoice,
  type TethrModelJob,
} from "@paperclipai/shared";
import * as chats from "../chats.js";
import { getIntegrations, type AssistantSettings } from "../integrations.js";
import { systemThreads } from "../ids.js";

// Phase 29.1: the ONE place that decides what a turn runs on. Every chat turn
// (a person's message, an agent's task, a scheduled run, a private one-off, a
// step of the learner's study) asks here for its model and effort; nothing
// else in tethr reads the model setting.
//
// Each part (the model, the effort) takes the first setting that names it:
//   1. the chat's own pick (a person set it on this chat);
//   2. the agent's own setting, else its lead's;
//   3. the row for this kind of work (Integrations, "Where tethr thinks");
//   4. the chat default.
// An agent's chat has no pick of its own: there the agent's setting is the pick.

/** An agent's own model and effort; null = it follows the next setting down. */
export interface AgentChoice {
  tag: string;
  model: string | null;
  effort: TethrEffort | null;
}

export interface ChoiceInput {
  job: TethrModelJob;
  /** The chat default and the rows per kind of work. */
  assistant: Pick<AssistantSettings, "model" | "effort" | "jobs">;
  /** This chat's own pick, if a person made one. */
  chat?: TethrJobChoice | null;
  /** The agent whose chat this is. */
  agent?: AgentChoice | null;
  /** That agent's lead (a sub-agent follows its lead before the rows). */
  lead?: AgentChoice | null;
  /** The turn runs inside a person's chat: not an agent's, not one of tethr's own (Operations, Ideas). */
  inPersonsChat?: boolean;
}

type Layer = { source: TethrChoiceSource; model?: string | null; effort?: TethrEffort | null };

/**
 * The kind of work whose row a turn's model and effort come from. Scheduled work
 * tethr starts inside a person's chat (a check-in, the daily review) thinks like
 * that chat, as the person's own messages there do: a model other than the chat's
 * would start the chat's session fresh every time. The "scheduled" row is for the
 * routines that run in a chat of their own (the Operations chat). Only the model
 * and effort follow the chat; the login it runs on is still the scheduled row's.
 */
export function rowJob(job: TethrModelJob, inPersonsChat: boolean): TethrModelJob {
  return job === "scheduled" && inPersonsChat ? "chat" : job;
}

/** What a turn runs on, and which setting won for each part. Pure. */
export function resolveModelChoice(input: ChoiceInput): TethrModelChoice {
  const job = rowJob(input.job, input.inPersonsChat === true);
  // The chat default is the "chat" row: that kind of work has no row of its own.
  const row = job === "chat" ? undefined : input.assistant.jobs[job];
  const layers: Layer[] = [
    ...(input.chat ? [{ source: { from: "chat" } as const, ...input.chat }] : []),
    ...(input.agent ? [{ source: { from: "agent", tag: input.agent.tag } as const, model: input.agent.model, effort: input.agent.effort }] : []),
    ...(input.lead ? [{ source: { from: "lead", tag: input.lead.tag } as const, model: input.lead.model, effort: input.lead.effort }] : []),
    ...(row ? [{ source: { from: "job", job } as const, ...row }] : []),
  ];
  const model = layers.find((l) => l.model);
  const effort = layers.find((l) => l.effort);
  return {
    model: model?.model ?? input.assistant.model,
    effort: effort?.effort ?? input.assistant.effort,
    why: { model: model?.source ?? { from: "default" }, effort: effort?.source ?? { from: "default" } },
  };
}

/** Which kind of work a turn is. A caller's word (`asked`) names a system turn; the rest follows from where it runs. */
export function turnJob(turn: { asked?: TethrModelJob | null; studyRoom?: "plan" | "research" | "apply" | null; privateTurn?: boolean; agentThread?: boolean }): TethrModelJob {
  if (turn.studyRoom) return `study_${turn.studyRoom}`;
  if (turn.privateTurn) return "quick";
  if (turn.asked) return turn.asked;
  // Everything in an agent's chat is the agent's work, so its session keeps one model.
  return turn.agentThread ? "agents" : "chat";
}

/** Is this thread a person's chat (main, own or side), not an agent's or one of tethr's own? */
export function isPersonsChat(companyId: string, threadId: string, agentThread: boolean): boolean {
  return !agentThread && !systemThreads(companyId).includes(threadId);
}

/** What a turn in this chat runs on, from the saved settings. */
export function choiceForTurn(input: { companyId: string; threadId: string; job: TethrModelJob; agent?: AgentChoice | null; lead?: AgentChoice | null }): TethrModelChoice {
  return resolveModelChoice({
    job: input.job,
    assistant: getIntegrations(input.companyId).assistant,
    chat: input.agent ? null : chats.getChoice(input.companyId, input.threadId),
    agent: input.agent ?? null,
    lead: input.lead ?? null,
    inPersonsChat: isPersonsChat(input.companyId, input.threadId, !!input.agent),
  });
}

/** What a kind of work runs on when nothing narrower is set (for run labels with no chat behind them). */
export function choiceForJob(companyId: string, job: TethrModelJob): TethrModelChoice {
  return resolveModelChoice({ job, assistant: getIntegrations(companyId).assistant });
}

/**
 * Was this saved session made with the model the turn runs on? A session on
 * another model isn't resumed (the turn starts fresh, with the recap). Effort
 * never matters. A session saved before models were recorded was made with the
 * chat default.
 */
export function sessionFitsChoice(companyId: string, session: { model?: string }, choice: Pick<TethrModelChoice, "model">): boolean {
  return (session.model ?? getIntegrations(companyId).assistant.model) === choice.model;
}

export class ModelChoiceError extends Error {}

const LISTED = TETHR_MODELS.map((m) => m.id).join(", ");
const FOLLOW = new Set(["", "follow", "same", "default", "inherit"]);

/** A change to an agent's (or a chat's) model and effort. A field left out is untouched; null = follow. */
export interface ChoicePatch {
  model?: string | null;
  effort?: TethrEffort | null;
}

/**
 * Read `model` and `effort` from a request. A person may type any model id;
 * tethr and leads pick from the listed names only. null (or "follow") clears
 * the setting.
 */
export function parseChoicePatch(raw: { model?: unknown; effort?: unknown }, opts: { byPerson: boolean }): ChoicePatch {
  const patch: ChoicePatch = {};
  const follows = (v: unknown) => v === null || (typeof v === "string" && FOLLOW.has(v.trim().toLowerCase()));
  if (raw.model !== undefined) {
    if (follows(raw.model)) patch.model = null;
    else {
      const model = typeof raw.model === "string" ? raw.model.trim() : "";
      const ok = opts.byPerson ? isTethrModelId(model) : isListedTethrModel(model.toLowerCase());
      if (!ok) throw new ModelChoiceError(opts.byPerson ? "That isn't a model name tethr can pass on (letters, digits, dots and dashes)." : `model must be one of ${LISTED}, or null to follow the team's setting.`);
      patch.model = opts.byPerson ? model : model.toLowerCase();
    }
  }
  if (raw.effort !== undefined) {
    if (follows(raw.effort)) patch.effort = null;
    else {
      const effort = typeof raw.effort === "string" ? raw.effort.trim().toLowerCase() : "";
      if (!isTethrEffort(effort)) throw new ModelChoiceError(`effort must be one of ${Object.keys(TETHR_EFFORT_LABELS).join(", ")}, or null to follow the team's setting.`);
      patch.effort = effort;
    }
  }
  return patch;
}

/**
 * tethr's tier rule: a model at or below the chat's tier, and effort up to
 * High, apply at once. Anything above spends the shared limit faster, which is
 * a person's call. Returns the reasons (empty when a person isn't needed).
 */
export function aboveChatLimits(companyId: string, change: ChoicePatch): string[] {
  const chatModel = getIntegrations(companyId).assistant.model;
  const reasons: string[] = [];
  if (change.model && isHeavierTethrModel(change.model, chatModel)) {
    reasons.push(`${tethrModelLabel(change.model)} is a heavier model than the chat's ${tethrModelLabel(chatModel)}`);
  }
  if (change.effort && isHeavyTethrEffort(change.effort)) {
    reasons.push(`${TETHR_EFFORT_LABELS[change.effort]} effort is above ${TETHR_EFFORT_LABELS[TETHR_EFFORT_FREE_UP_TO]}`);
  }
  return reasons;
}

/** The parts of a change that are above the limits (they go on a card), and the parts that aren't (they apply at once). */
export function splitByLimits(companyId: string, change: ChoicePatch): { atOnce: ChoicePatch; needsPerson: ChoicePatch } {
  const atOnce: ChoicePatch = {};
  const needsPerson: ChoicePatch = {};
  if (change.model !== undefined) (aboveChatLimits(companyId, { model: change.model }).length ? needsPerson : atOnce).model = change.model;
  if (change.effort !== undefined) (aboveChatLimits(companyId, { effort: change.effort }).length ? needsPerson : atOnce).effort = change.effort;
  return { atOnce, needsPerson };
}
