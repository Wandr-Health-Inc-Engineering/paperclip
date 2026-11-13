import type { Db } from "@paperclipai/db";
import { parseMcpTool, type Classified } from "../assistant/policy.js";
import type { IntegrationsConfig } from "../integrations.js";
import { spendAdapterFor } from "../spend/adapters.js";
import { DAY } from "../time.js";
import { recentChanges, type Change } from "./changes.js";
import { ownerHold, type OwnerCandidate } from "./owners.js";
import { shortDay } from "./when.js";

// Why a change can't run on its own whatever the settings say (phase 30). Two
// reasons, both about not stepping on someone else's work:
// - someone else owns the account (facts/owners.ts);
// - the thing it would change was last changed by another actor in the last
//   two weeks. The Google Ads check already asks before undoing a person's own
//   edit there; this is the same rule for tethr and the agents, read from the
//   change feed. One approved change takes it over: after that the latest
//   change is the actor's own, and its changes run on their own again.

const EDIT_WINDOW_DAYS = 14;
/** The gate's classes that change something outside tethr. */
const CHANGES = new Set(["write", "money", "public", "destructive"]);

type Actor = OwnerCandidate;

/** A lead and its sub-agents act as one: the lead's tag, else the agent's own, else tethr. */
export function teamOf(actor: { tag: string; leadTag: string | null } | null): string {
  return actor?.leadTag ?? actor?.tag ?? "@tethr";
}

function subjectsOf(change: Pick<Change, "subject" | "meta">): string[] {
  const many = (change.meta as { subjects?: unknown } | null)?.subjects;
  return [...(Array.isArray(many) ? many.filter((s): s is string => typeof s === "string") : []), ...(change.subject ? [change.subject] : [])];
}

/** The latest change to any of these subjects, when another team made it. */
async function otherActorHold(db: Db, companyId: string, connector: string, subjects: string[], actor: Actor | null, now: Date): Promise<string | null> {
  if (!subjects.length) return null;
  const recent = await recentChanges(db, companyId, { connector, kinds: ["spend", "action"], since: new Date(now.getTime() - EDIT_WINDOW_DAYS * DAY), limit: 200 });
  const last = recent.find((c) => subjectsOf(c).some((s) => subjects.includes(s)));
  if (!last) return null;
  const lastTeam = (last.meta as { team?: unknown } | null)?.team;
  if (lastTeam === teamOf(actor)) return null;
  return `${last.actor} changed this on ${shortDay(last.at)} and this change is by ${actor?.tag ?? "tethr"}, so it asks first`;
}

/** Why this call asks whatever its settings, or null. Reads and drafts are never held. */
export async function holdFor(
  db: Db,
  companyId: string,
  input: { cfg: IntegrationsConfig; roster: Actor[]; classified: Classified; toolName: string; toolInput: Record<string, unknown>; actor: Actor | null; now?: Date },
): Promise<string | null> {
  const connector = input.classified.connector;
  if (!connector || !CHANGES.has(input.classified.cls)) return null;
  const owned = ownerHold(input.cfg, input.roster, connector, input.actor);
  if (owned) return owned;
  const tool = parseMcpTool(input.toolName)?.name ?? input.toolName;
  const subjects = spendAdapterFor(connector)?.subjects?.(tool, input.toolInput) ?? [];
  return otherActorHold(db, companyId, connector, subjects, input.actor, input.now ?? new Date());
}
