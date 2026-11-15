import type { Db } from "@paperclipai/db";
import { logFailure } from "../best-effort.js";
import { setTurnChangeLookup } from "../memory/evidence.js";
import { flagConflicts, type ConflictInput } from "../memory/notes.js";
import { DESCRIPTION_LEFT_OUT, isMaterial, onChange, recentChanges, type Change } from "./changes.js";

// The change feed tells memory (phase 30). Two links, made once at boot:
// a change recorded in a turn is evidence for replacing a note about the same
// thing in that same turn, and a recorded change marks the notes that state
// another figure for the same thing as possibly out of date. Marking never
// edits a note.

/** The most changes one turn is asked about. */
const CHANGES_PER_TURN = 50;

/** What memory is asked to check for one change, or null when the change says nothing a note could contradict. */
export function conflictInputFor(change: Pick<Change, "kind" | "connector" | "meta" | "summary" | "subject" | "toValue" | "actor" | "at">): ConflictInput | null {
  if (!isMaterial(change) || change.summary === DESCRIPTION_LEFT_OUT) return null;
  return {
    reason: `${change.actor} ${change.summary}`,
    figure: change.toValue,
    // A note rarely names a campaign id, but it does name the connection ("Google Ads").
    subject: change.connector ?? change.subject,
    since: change.at,
  };
}

/** The changes recorded in one turn, as memory checks them (the evidence seam). */
async function changesInTurn(db: Db, companyId: string, runId: string): Promise<ConflictInput[]> {
  const changes = await recentChanges(db, companyId, { runId, limit: CHANGES_PER_TURN });
  return changes.map(conflictInputFor).filter((c): c is ConflictInput => c !== null);
}

let linked = false;

/** Plug the change feed into memory. Safe to call more than once. */
export function linkChangesToMemory(db: Db): void {
  setTurnChangeLookup((companyId, runId) => changesInTurn(db, companyId, runId));
  if (linked) return;
  linked = true;
  onChange((companyId, change) => {
    const input = conflictInputFor(change);
    if (!input) return;
    void flagConflicts(db, companyId, input).catch(logFailure("marking notes a change may have outdated", { companyId, changeId: change.id }));
  });
}
