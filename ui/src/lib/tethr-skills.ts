import type { TethrGrowthArea, TethrGrowthMap, TethrSageStatus, TethrSkillUse } from "@/api/tethr";

// The Skills page (2026-11-11): the growth map as a short list. Mark found the
// galaxy "an overwhelming bunch of dots and content which is useless", and the
// skills shown as plain names unhelpful, so each growth area is one row with its
// level and the skills tethr has there. Pure helpers, so they can be tested.

/** The two halves of the map, in its order. */
export const AREA_GROUPS: Array<{ arm: 0 | 1; title: string }> = [
  { arm: 0, title: "Getting found" },
  { arm: 1, title: "Winning and keeping customers" },
];

/** A level counts the six unlocks. */
export const MAX_LEVEL = 6;

/** The areas of one half, shown ones only, in the map's order. */
export function areasOf(map: Pick<TethrGrowthMap, "areas">, arm: 0 | 1): TethrGrowthArea[] {
  return map.areas.filter((a) => a.arm === arm && !a.hidden).sort((a, b) => a.step - b.step);
}

/** Every skill tethr has for an area: what it learned, then the installed playbooks. */
export function skillCount(area: Pick<TethrGrowthArea, "knowledge" | "playbooks">): number {
  return area.knowledge.skills.length + area.playbooks.length;
}

export function skillCountWords(n: number): string {
  return n === 1 ? "1 skill" : `${n} skills`;
}

const ACRONYMS: Record<string, string> = { seo: "SEO", geo: "GEO", ai: "AI", cro: "CRO", ab: "A/B", ppc: "PPC", gtm: "GTM", ga4: "GA4", b2b: "B2B", ig: "IG", fb: "FB", ui: "UI", ux: "UX" };

/** A skill's file name as words: "telehealth-search-campaign-structure" → "Telehealth search campaign structure". */
export function skillTitle(name: string): string {
  const words = name
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => ACRONYMS[w.toLowerCase()] ?? w.toLowerCase());
  if (!words.length) return name;
  const first = words[0]!;
  words[0] = first === first.toUpperCase() ? first : first[0]!.toUpperCase() + first.slice(1);
  return words.join(" ");
}

function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** The one line under the title: where tethr is strong, and how much is still unexplored. */
export function skillsSummary(map: Pick<TethrGrowthMap, "areas">): string {
  const shown = map.areas.filter((a) => !a.hidden);
  const strong = [...shown].filter((a) => a.level >= 3).sort((a, b) => b.level - a.level).slice(0, 2);
  // Explored = tethr has audited it (the "Mapped" unlock).
  const unexplored = shown.filter((a) => !a.unlocks.some((u) => u.key === "mapped" && u.earned)).length;
  const head = strong.length ? `Strongest in ${joinNames(strong.map((a) => a.name))}` : "Nothing is far along yet";
  const tail =
    unexplored === shown.length
      ? "no area explored yet"
      : unexplored
        ? `${unexplored} ${unexplored === 1 ? "area" : "areas"} not explored yet`
        : "every area explored";
  return `${head}; ${tail}.`;
}

const NAMES = new Set(["Meta", "Google", "LinkedIn", "TikTok", "Instagram", "Facebook", "Stripe", "Shopify", "PostHog", "Mercury"]);

/** A phrase written to start a line, put mid-sentence: "Reviews and support tickets" → "reviews…",
 * but a name stays a name ("Meta and other ad platforms", "Search Console (rankings)"). */
export function midSentence(phrase: string): string {
  const [first = "", second = ""] = phrase.split(/\s+/);
  // A capitalized next word ("Search Console") makes a name; an acronym ("What AI") doesn't.
  if (NAMES.has(first) || /^[A-Z][a-z]/.test(second) || first === first.toUpperCase()) return phrase;
  return phrase.charAt(0).toLowerCase() + phrase.slice(1);
}

/** What earns the next step, as a sentence (older wording named an Explore button that's gone). */
export function nextStepText(detail: string): string {
  const rest = detail.replace(/^Explore it with tethr:\s*/i, "");
  // "tethr" stays lowercase, even first.
  return /^tethr\b/.test(rest) ? rest : rest.charAt(0).toUpperCase() + rest.slice(1);
}

/** A skill's text to read: no front matter, and no first heading (the reader's header already names it). */
export function readableSkillBody(content: string): string {
  return content
    .replace(/\r\n/g, "\n")
    .replace(/^---\n[\s\S]*?\n---\n?/, "")
    .trim()
    .replace(/^# [^\n]*\n+/, "")
    .trim();
}

/** The short facts under an open area, each a few words. */
export function areaFacts(area: TethrGrowthArea): string[] {
  const facts: string[] = [];
  const notes = area.knowledge.notes.length;
  if (notes) facts.push(notes === 1 ? "1 note" : `${notes} notes`);
  for (const a of area.agents) facts.push(`${a.tag} ${a.paused ? "(paused) owns it" : a.running ? "is working on it now" : "owns it"}`);
  for (const s of area.schedules) facts.push(s);
  for (const m of area.metrics) facts.push(`measured by ${m.name}`);
  const connected = area.data.filter((d) => d.connected).map((d) => d.label);
  if (connected.length) facts.push(`${joinNames(connected)} connected`);
  if (area.blindSpots.length) facts.push(`can't see ${joinNames(area.blindSpots.map(midSentence))}`);
  return facts;
}

// ---- who uses it, and what Sage is doing (phase 28) ----------------------------

/** Who a skill is for and how often it was loaded this week, in a line. */
export function skillUseWords(use: TethrSkillUse | undefined): string {
  const forWhom = use?.agents.length ? `For ${joinNames(use.agents)}` : "Not given to an agent yet";
  const loaded = use?.uses ? `loaded ${use.uses === 1 ? "once" : `${use.uses} times`} this week${use.by.length ? ` by ${joinNames(use.by)}` : ""}` : "not loaded this week";
  return `${forWhom} · ${loaded}.`;
}

const shortDay = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** The line about Sage under the summary. */
export function sageLine(sage: TethrSageStatus | undefined): { tone: "live" | "ok" | "idle"; text: string } | null {
  if (!sage) return null;
  if (!sage.tag) return { tone: "idle", text: "Sage, the learner, isn't set up yet. Switch it on in Learning and it studies what your agents need." };
  if (!sage.on) return { tone: "idle", text: "Sage is off. Switch it on in Learning and it watches your agents and learns skills for their jobs." };
  const watching = sage.watching ? `watching your ${sage.watching === 1 ? "agent" : `${sage.watching} agents`}` : "watching tethr (no working agents yet)";
  const last = sage.lastSkill ? ` Last learned: ${skillTitle(sage.lastSkill.name)}${sage.lastSkill.forAgent ? `, for ${sage.lastSkill.forAgent}` : ""}, ${shortDay(sage.lastSkill.at)}.` : "";
  return { tone: sage.studying ? "live" : "ok", text: `Sage is ${sage.studying ? "studying now, and " : ""}${watching}.${last}` };
}

// ---- what's new since the last visit -------------------------------------------

/** Area id → the unlocks it has earned. */
export type EarnedUnlocks = Record<string, string[]>;

export function earnedUnlocks(areas: Array<{ id: string; unlocks: Array<{ key: string; earned: boolean }> }>): EarnedUnlocks {
  return Object.fromEntries(areas.map((a) => [a.id, a.unlocks.filter((u) => u.earned).map((u) => u.key)]));
}

/** Unlocks earned now that weren't at the last visit. A first visit has no last visit, so nothing is new. */
export function newUnlocks(seen: EarnedUnlocks | null, now: EarnedUnlocks): EarnedUnlocks {
  if (!seen) return {};
  const out: EarnedUnlocks = {};
  for (const [area, keys] of Object.entries(now)) {
    const fresh = keys.filter((k) => !(seen[area] ?? []).includes(k));
    if (fresh.length) out[area] = fresh;
  }
  return out;
}

// The same key the galaxy used, so what was already seen there stays seen.
const seenKey = (companyId: string) => `tethr.growthMap.seen.${companyId}`;

export function readSeenUnlocks(companyId: string): EarnedUnlocks | null {
  try {
    const raw = window.localStorage.getItem(seenKey(companyId));
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" ? (parsed as EarnedUnlocks) : null;
  } catch {
    return null;
  }
}

export function writeSeenUnlocks(companyId: string, earned: EarnedUnlocks): void {
  try {
    window.localStorage.setItem(seenKey(companyId), JSON.stringify(earned));
  } catch {
    // Storage can be off (a private window); the page still works, nothing is marked new.
  }
}
