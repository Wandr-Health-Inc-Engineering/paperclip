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
  opts: { curated?: boolean; areaFrom?: string } = {},
): AgentSkill[] {
  const byName = new Map(learned.map((s) => [s.name, s]));
  const out: AgentSkill[] = [];
  for (const name of given) {
    const s = byName.get(name);
    if (s && !out.some((x) => x.name === name)) out.push({ name, description: s.description, given: true });
  }
  // Once the team has decided this agent's skills (Sage's fit review, or tethr), its list is
  // the whole list: no guessing on top.
  if (opts.curated) return out.slice(0, AGENT_SKILLS_MAX);
  for (const m of matchSkillsToJob(job, learned, areas, opts.areaFrom)) {
    if (!out.some((x) => x.name === m.name)) out.push({ name: m.name, description: m.description, given: false });
  }
  return out.slice(0, AGENT_SKILLS_MAX);
}

// ---- matching a skill to a job (until the team has decided) ------------------------
//
// Mark, 2026-11-11: "tighten it": an agent got every skill on its growth area, so the
// Drive organizer was told about Instagram formats. A skill now reaches an agent when
// their words clearly overlap: words shared by the skill's name and description and the
// agent's title, mission and instructions, each worth more the fewer skills use it. Within
// the agent's own area one telling word is enough; across areas it takes two.

const FILLER = new Set(
  "about after again against also and any are because been before being both build built but can cannot company could create created current customer customers daily data does doesn done each even every for from goal goals good have help into just keep keeps like make makes many month monthly more most much need needs new not now once one only other our out over per plan real ready run runs same should small so some steady such team tethr than that the their them then there these they thing things this those through turn turns under until use used using very via wandr want week weekly what when where which while who will with without work works would year your".split(" "),
);
const SHORT_WORDS = new Set(["ad", "ab", "seo", "geo", "cpa", "cpc", "roi", "api", "crm", "sms", "ig", "fb"]);
const SAME_WORD: Record<string, string> = { ads: "ad", paid: "ad", ppc: "ad", advertising: "ad", adwords: "ad", advert: "ad", adverts: "ad" };

/** A text's telling words, lightly stemmed so "campaigns" meets "campaign" and "tracking" meets "track". */
export function jobWords(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (!raw || /\d/.test(raw) || FILLER.has(raw)) continue;
    let w = SAME_WORD[raw] ?? raw;
    if (w.length < 4 && !SHORT_WORDS.has(w)) continue;
    if (w.endsWith("ies") && w.length > 5) w = `${w.slice(0, -3)}y`;
    else if (w.endsWith("ing") && w.length > 6) w = w.slice(0, -3);
    else if (w.endsWith("ed") && w.length > 5) w = w.slice(0, -2);
    else if (w.endsWith("s") && !w.endsWith("ss") && w.length > 4) w = w.slice(0, -1);
    if (!FILLER.has(w)) out.add(w);
  }
  return out;
}

/**
 * The learned skills whose words clearly overlap a job's, best first. `job` is the job in
 * short (title and mission); `areaFrom` (its whole description, instructions too) places it
 * on an area.
 */
export function matchSkillsToJob(
  job: string,
  learned: Array<{ name: string; description: string }>,
  areas: Record<string, string>,
  areaFrom: string = job,
): Array<{ name: string; description: string; score: number }> {
  const jobSet = jobWords(job);
  const area = sortIntoArea(areaFrom) ?? sortIntoArea(job);
  const skillSets = learned.map((s) => ({ s, words: jobWords(`${s.name} ${s.description}`), named: jobWords(s.name) }));
  // How many skills use each word: a word every skill has says little.
  const df = new Map<string, number>();
  for (const { words } of skillSets) for (const w of words) df.set(w, (df.get(w) ?? 0) + 1);
  const common = Math.max(3, Math.ceil(learned.length / 4));
  const out: Array<{ name: string; description: string; score: number }> = [];
  for (const { s, words, named } of skillSets) {
    let score = 0;
    // A word in the skill's name says more about it than one in its description.
    for (const w of words) if (jobSet.has(w)) score += ((df.get(w) ?? 0) >= common ? 0.5 : 1) * (named.has(w) ? 1.5 : 1);
    const sameArea = !!area && areas[s.name] === area;
    if (score >= (sameArea ? 1 : 2)) out.push({ name: s.name, description: s.description, score });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** The installed playbooks for whatever area a job description is clearly about (none when it isn't clear). */
export function playbooksForJob(job: string, installed: Set<string>): string[] {
  const area = sortIntoArea(job);
  return area ? areaById(area).playbooks.filter((p) => installed.has(p)) : [];
}
