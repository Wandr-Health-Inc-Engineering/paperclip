import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GROWTH_AREAS, areaById } from "./areas.js";
import { sortIntoArea } from "./sort.js";

// The playbooks (Claude Code skills) behind each growth area, and the rule that
// tethr and its agents load them before they plan or write in that area. Mark,
// 2026-11-10: a small-budget Google Ads ask came back as five ad groups; the
// paid-ads playbook (installed, never loaded that turn) warns against exactly
// that. The playbooks are how tethr knows a channel well; general knowledge is
// the fallback.

/** Where the playbooks live on this machine. */
export function playbooksDir(): string {
  return process.env.TETHR_SKILLS_DIR || path.join(os.homedir(), ".claude", "skills");
}

/** The growth areas' playbooks that are installed here. */
export function installedPlaybooks(): Set<string> {
  const wanted = new Set(GROWTH_AREAS.flatMap((a) => a.playbooks));
  const dir = playbooksDir();
  return new Set([...wanted].filter((name) => fs.existsSync(path.join(dir, name, "SKILL.md"))));
}

/** The longest playbook file the Skills page will read. */
const PLAYBOOK_MAX_BYTES = 256 * 1024;

/**
 * One installed playbook, for the Skills page (Mark, 2026-11-11: skills shown as
 * plain names weren't helpful). Only a growth area's playbook that's installed
 * can be read, so the name never reaches the file system unchecked. Its front
 * matter's `description` comes back on its own; the rest is the Markdown body.
 */
export function readPlaybook(name: string): { name: string; description: string; content: string } | null {
  if (!installedPlaybooks().has(name)) return null;
  const file = path.join(playbooksDir(), name, "SKILL.md");
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > PLAYBOOK_MAX_BYTES) return null;
    const raw = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    const front = /^---\n([\s\S]*?)\n---\n?/.exec(raw);
    return { name, description: front ? frontMatterDescription(front[1]!) : "", content: (front ? raw.slice(front[0].length) : raw).trim() };
  } catch {
    return null;
  }
}

/** A skill's `description:` from its front matter, one line or YAML's folded/literal block (`>` / `|`). */
export function frontMatterDescription(front: string): string {
  const lines = front.split("\n");
  const i = lines.findIndex((l) => /^description:/.test(l));
  if (i < 0) return "";
  const value = lines[i]!.replace(/^description:\s*/, "").trim();
  if (!/^[>|][-+]?$/.test(value)) return value.replace(/^["']|["']$/g, "");
  const block: string[] = [];
  for (const line of lines.slice(i + 1)) {
    if (!/^\s+\S/.test(line) && line.trim()) break;
    block.push(line.trim());
  }
  return block.join(" ").replace(/\s+/g, " ").trim();
}

/** A skill tethr or the learner saved, placed on a growth-map area (skill_view loads it). */
export interface LearnedSkill {
  name: string;
  area: string;
}

/**
 * The CLAUDE.md section that names each area's playbooks and learned skills and
 * says to load them first. Null when there are neither.
 */
export function playbooksContextText(installed: Set<string>, learned: LearnedSkill[] = []): string | null {
  const rows = GROWTH_AREAS.map((a) => ({
    name: a.name,
    playbooks: a.playbooks.filter((p) => installed.has(p)),
    learned: learned.filter((l) => l.area === a.id).map((l) => l.name),
  })).filter((r) => r.playbooks.length || r.learned.length);
  if (!rows.length) return null;
  const parts = (r: (typeof rows)[number]) =>
    [r.playbooks.join(", "), r.learned.length ? `learned: ${r.learned.join(", ")} (skill_view)` : ""].filter(Boolean).join("; ");
  return [
    "## Playbooks",
    "Expert playbooks are installed as skills, and the learned skills are what this company learned for itself. They're how you know a channel well; your general knowledge is only the fallback. They're methods that work at any size: a number in one (a budget, a bid, a count of campaigns) is an example or a range, never this company's setting.",
    "- Before you plan, size, recommend, write or review anything in one of these areas, load its playbook with the Skill tool and its learned skills with skill_view in that turn, and follow them. Once per conversation is enough. Where a learned skill and a playbook differ, the learned skill is about this company: it wins.",
    '- Say in a clause which playbook or skill a recommendation follows ("per the paid-ads playbook, …").',
    "- When the playbook asks for something you don't know (budget, goal, what's been tried), check goals, memory and the connectors first; ask the person only for what's still missing, with the ask tool.",
    ...rows.map((r) => `- ${r.name}: ${parts(r)}`),
  ].join("\n");
}

/** Learned skills placed on an area, for the Playbooks section. */
export function learnedSkills(skills: Array<{ name: string }>, areas: Record<string, string>): LearnedSkill[] {
  return skills.filter((s) => typeof areas[s.name] === "string").map((s) => ({ name: s.name, area: areas[s.name]! }));
}

/** A learned skill an agent works with (phase 28). */
export interface AgentSkill {
  name: string;
  description: string;
  /** Given to it on purpose (by Sage for its job, tethr or a lead), not only placed on its area. */
  given: boolean;
}

/** The most skills an agent is told about in a task. */
export const AGENT_SKILLS_MAX = 8;

/**
 * The learned skills an agent works with: the ones given to it, then the ones placed
 * on its job's growth area. A given skill that no longer exists is left out.
 */
export function skillsForJob(
  job: string,
  learned: Array<{ name: string; description: string }>,
  areas: Record<string, string>,
  given: string[] = [],
): AgentSkill[] {
  const byName = new Map(learned.map((s) => [s.name, s]));
  const out: AgentSkill[] = [];
  for (const name of given) {
    const s = byName.get(name);
    if (s && !out.some((x) => x.name === name)) out.push({ name, description: s.description, given: true });
  }
  const area = sortIntoArea(job);
  if (area) {
    for (const s of learned) {
      if (areas[s.name] === area && !out.some((x) => x.name === s.name)) out.push({ name: s.name, description: s.description, given: false });
    }
  }
  return out.slice(0, AGENT_SKILLS_MAX);
}

/** The installed playbooks for whatever area a job description is clearly about (none when it isn't clear). */
export function playbooksForJob(job: string, installed: Set<string>): string[] {
  const area = sortIntoArea(job);
  return area ? areaById(area).playbooks.filter((p) => installed.has(p)) : [];
}
