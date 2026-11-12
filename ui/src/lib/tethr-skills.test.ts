import { describe, expect, it } from "vitest";
import type { TethrGrowthArea } from "@/api/tethr";
import { areaFacts, areasOf, midSentence, nextStepText, readableSkillBody, sageLine, skillUseWords, earnedUnlocks, newUnlocks, skillCount, skillCountWords, skillTitle, skillsSummary } from "./tethr-skills";

const KEYS = ["mapped", "equipped", "informed", "aimed", "staffed", "proven"] as const;

function area(over: Partial<TethrGrowthArea> & { id: TethrGrowthArea["id"]; name: string; earned?: string[] }): TethrGrowthArea {
  const earned = over.earned ?? [];
  return {
    short: over.name,
    blurb: "",
    arm: 0,
    step: 0,
    level: earned.length,
    levelName: "Discovered",
    unlocks: KEYS.map((key) => ({ key, label: key, earned: earned.includes(key), detail: "" })),
    next: null,
    hidden: false,
    focus: false,
    active: false,
    knowledge: { notes: [], skills: [] },
    metrics: [],
    agents: [],
    schedules: [],
    playbooks: [],
    data: [],
    dataNote: "",
    blindSpots: [],
    lastAudit: null,
    scoreChange: null,
    audits: [],
    ...over,
  } as TethrGrowthArea;
}

describe("the Skills page (the growth map as a list)", () => {
  it("names skills in words, keeping acronyms", () => {
    expect(skillTitle("telehealth-search-campaign-structure")).toBe("Telehealth search campaign structure");
    expect(skillTitle("seo-audit")).toBe("SEO audit");
    expect(skillTitle("ai-seo")).toBe("AI SEO");
    expect(skillTitle("ab-test-setup")).toBe("A/B test setup");
    expect(skillTitle("page-cro")).toBe("Page CRO");
  });

  it("counts learned skills and playbooks together", () => {
    const paid = area({ id: "paid_ads", name: "Paid ads", playbooks: ["paid-ads", "ad-creative"], knowledge: { notes: [], skills: [{ name: "a", description: "", placedBy: "tethr" }] } });
    expect(skillCount(paid)).toBe(3);
    expect(skillCountWords(1)).toBe("1 skill");
    expect(skillCountWords(0)).toBe("0 skills");
  });

  it("sums it up in a line: the strongest areas and how many aren't explored", () => {
    const areas = [
      area({ id: "content", name: "Content & social", earned: ["mapped", "equipped", "informed", "staffed"] }),
      area({ id: "paid_ads", name: "Paid ads", earned: ["equipped", "informed", "staffed"] }),
      area({ id: "seo", name: "Search (SEO)", earned: ["equipped"] }),
      area({ id: "retention", name: "Retention", hidden: true }),
    ];
    expect(skillsSummary({ areas })).toBe("Strongest in Content & social and Paid ads; 2 areas not explored yet.");
    expect(skillsSummary({ areas: [area({ id: "seo", name: "Search (SEO)" })] })).toBe("Nothing is far along yet; no area explored yet.");
  });

  it("lists each half's shown areas in the map's order", () => {
    const areas = [
      area({ id: "seo", name: "Search (SEO)", step: 2 }),
      area({ id: "positioning", name: "Positioning", step: 0 }),
      area({ id: "geo", name: "AI search (GEO)", step: 3, hidden: true }),
      area({ id: "pricing", name: "Pricing", arm: 1, step: 2 }),
    ];
    expect(areasOf({ areas }, 0).map((a) => a.id)).toEqual(["positioning", "seo"]);
    expect(areasOf({ areas }, 1).map((a) => a.id)).toEqual(["pricing"]);
  });

  it("says an open area's facts in a few words each", () => {
    const paid = area({
      id: "paid_ads",
      name: "Paid ads",
      knowledge: { notes: [{ text: "x", placedBy: "tethr" }, { text: "y", placedBy: "tethr" }], skills: [] },
      agents: [{ tag: "@paid-ads", name: "Paid Ads", paused: false, running: true, placedBy: "tethr" }],
      data: [
        { source: "google_ads", label: "Google Ads", connected: true, detail: "" },
        { source: "meta", label: "Meta", connected: false, detail: "" },
      ],
      blindSpots: ["Meta and other ad platforms"],
    });
    expect(areaFacts(paid)).toEqual(["2 notes", "@paid-ads is working on it now", "Google Ads connected", "can't see Meta and other ad platforms"]);
  });

  it("puts a blind spot mid-sentence without lowercasing a name", () => {
    expect(midSentence("Social account analytics")).toBe("social account analytics");
    expect(midSentence("Meta and other ad platforms")).toBe("Meta and other ad platforms");
    expect(midSentence("Search Console (rankings and clicks)")).toBe("Search Console (rankings and clicks)");
    expect(midSentence("What AI search engines actually say about the company")).toBe("what AI search engines actually say about the company");
  });

  it("doesn't repeat the Explore button in the next step, or the title in a skill's text", () => {
    expect(nextStepText("Explore it with tethr: an audit scores it out of 100.")).toBe("An audit scores it out of 100.");
    expect(nextStepText("An audit by tethr scores it out of 100.")).toBe("An audit by tethr scores it out of 100.");
    expect(nextStepText("tethr needs a goal number for it.")).toBe("tethr needs a goal number for it.");
    expect(nextStepText("A goal number measures it.")).toBe("A goal number measures it.");
    expect(readableSkillBody("---\nname: x\n---\n# Paid Ads\n\nStart small.\n## Steps")).toBe("Start small.\n## Steps");
    expect(readableSkillBody("No heading here.")).toBe("No heading here.");
  });

  // Phase 28: the page shows Sage at work and who each skill is for.
  it("says what Sage is doing and who uses a skill", () => {
    expect(sageLine({ tag: "@sage", on: true, watching: 5, studying: false, lastSkill: { name: "telehealth-search-campaign-structure", at: "2026-11-11T17:00:00.000Z", forAgent: "@paid-ads" } })?.text).toBe(
      "Sage is watching your 5 agents. Last learned: Telehealth search campaign structure, for @paid-ads, Nov 11.",
    );
    expect(sageLine({ tag: "@sage", on: true, watching: 1, studying: true, lastSkill: null })).toEqual({ tone: "live", text: "Sage is studying now, and watching your agent." });
    expect(sageLine({ tag: "@sage", on: false, watching: 3, studying: false, lastSkill: null })?.tone).toBe("idle");
    expect(skillUseWords({ uses: 3, by: ["@paid-ads"], agents: ["@paid-ads"] })).toBe("For @paid-ads · loaded 3 times this week by @paid-ads.");
    expect(skillUseWords(undefined)).toBe("Not given to an agent yet · not loaded this week.");
  });

  it("marks what's new since the last visit, never on a first visit", () => {
    const before = earnedUnlocks([area({ id: "seo", name: "SEO", earned: ["equipped"] })]);
    const now = earnedUnlocks([area({ id: "seo", name: "SEO", earned: ["equipped", "mapped"] })]);
    expect(newUnlocks(null, now)).toEqual({});
    expect(newUnlocks(before, now)).toEqual({ seo: ["mapped"] });
    expect(newUnlocks(now, now)).toEqual({});
  });
});
