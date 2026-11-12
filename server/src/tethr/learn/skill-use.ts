import { companyStore } from "../company-store.js";
import { logFailure } from "../best-effort.js";

// Which skills get loaded, and by whom (phase 28, 2026-11-11). Mark asked that
// Sage "truly learn and improve" and give the agents "better skills to do their
// job": without knowing whether a skill is ever loaded, nobody can tell. Every
// skill_view (a learned skill) and every Skill call (an installed playbook) is
// noted here with who made it: an agent's tag or @tethr. Sage's own rooms never
// count. Only the last MAX_USES are kept.

export type SkillKind = "learned" | "playbook";

export interface SkillUse {
  name: string;
  kind: SkillKind;
  /** An agent's tag, or "@tethr". */
  by: string;
  at: string;
}

interface SkillUseState {
  uses?: SkillUse[];
}

const MAX_USES = 500;

export const skillUseStore = companyStore<SkillUseState>("TETHR_SKILL_USE_FILE", "tethr-skill-use.json");

/** Note one load. Never throws: a failed write must not fail the call that loaded the skill. */
export async function recordSkillUse(companyId: string, use: Omit<SkillUse, "at">, now = new Date()): Promise<void> {
  if (!companyId || !use.name) return;
  await skillUseStore
    .update(companyId, (s) => ({ ...s, uses: [...(s.uses ?? []), { ...use, at: now.toISOString() }].slice(-MAX_USES) }))
    .then(() => undefined)
    .catch(logFailure("recording a skill use"));
}

export interface SkillUseSummary {
  count: number;
  lastAt: string;
  by: string[];
}

/** Loads per skill since a time, keyed `kind:name`. */
export function skillUseSince(companyId: string, since: Date): Map<string, SkillUseSummary> {
  const out = new Map<string, SkillUseSummary>();
  for (const u of skillUseStore.get(companyId).uses ?? []) {
    if (Date.parse(u.at) < since.getTime()) continue;
    const key = `${u.kind}:${u.name}`;
    const s = out.get(key) ?? { count: 0, lastAt: u.at, by: [] };
    s.count += 1;
    if (u.at > s.lastAt) s.lastAt = u.at;
    if (!s.by.includes(u.by)) s.by.push(u.by);
    out.set(key, s);
  }
  return out;
}

/** What one agent (or @tethr) loaded since a time: skill name → times. */
export function loadedBy(companyId: string, by: string, since: Date): Map<string, number> {
  const out = new Map<string, number>();
  for (const u of skillUseStore.get(companyId).uses ?? []) {
    if (u.by !== by || Date.parse(u.at) < since.getTime()) continue;
    out.set(u.name, (out.get(u.name) ?? 0) + 1);
  }
  return out;
}
