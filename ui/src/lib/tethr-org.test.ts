import { describe, expect, it } from "vitest";
import { edgeOf, initials, liveLine, orgChart, orgLine, ownerWords } from "./tethr-org";
import { demoScript, demoTeamSize } from "./tethr-live-demo";

const agent = (tag: string, leadTag: string | null = null, sandbox = false) => ({ tag, leadTag, sandbox });

describe("the Team page's org chart", () => {
  it("puts tethr's direct reports on level 3 (Sage last) and each lead's sub-agents on level 4", () => {
    const org = orgChart([agent("@paid-ads"), agent("@sage", null, true), agent("@keywords", "@paid-ads"), agent("@writer"), agent("@reporting", "@paid-ads")]);
    expect(org.top.map((a) => a.tag)).toEqual(["@paid-ads", "@writer", "@sage"]);
    expect(org.subs["@paid-ads"]!.map((a) => a.tag)).toEqual(["@keywords", "@reporting"]);
    expect(org.hasSubs).toBe(true);
  });

  it("a sub-agent whose lead is gone reports straight to tethr", () => {
    const org = orgChart([agent("@writer"), agent("@orphan", "@removed-lead")]);
    expect(org.top.map((a) => a.tag)).toEqual(["@writer", "@orphan"]);
    expect(org.hasSubs).toBe(false);
  });

  it("joins a row from the first node's centre to the last's", () => {
    expect([0, 1, 2].map((i) => edgeOf(i, 3))).toEqual(["first", "middle", "last"]);
    expect(edgeOf(0, 1)).toBe("only");
  });

  it("says when an agent works unless something is news, and whom its approvals go to", () => {
    const quiet = { paused: false, running: false, waitingOnYou: 0, waitingFor: [], schedule: { cron: "0 9 * * 1", brief: "", words: "Mondays at 9:00 am", short: "Mondays 9:00 am" } };
    expect(orgLine(quiet)).toEqual({ tone: null, words: "Mondays 9:00 am" });
    expect(orgLine({ ...quiet, schedule: null })).toEqual({ tone: null, words: "On request" });
    expect(orgLine({ ...quiet, waitingOnYou: 2 })).toEqual({ tone: "warn", words: "2 need you" });
    expect(orgLine({ ...quiet, running: true })).toEqual({ tone: "live", words: "Working now" });
    expect(ownerWords({ ownerRole: "growth", ownerName: "Growth & Ops" })).toBe("Growth & Ops");
    expect(ownerWords({ ownerRole: "tech", ownerName: null })).toBe("the tech lead");
  });

  it("counts the team the Live view shows: the real one, or in the preview the made-up one", () => {
    expect(liveLine(0)).toMatch(/^tethr, your people and 0 agents, live\. /);
    expect(liveLine(1)).toMatch(/^tethr, your people and one agent, live\. /);
    // The preview's map has its own people and agents (the learner isn't counted, as on the real page).
    const script = demoScript().nodes;
    expect(demoTeamSize()).toEqual({ people: script.people.length, agents: script.agents.filter((a) => !a.learner).length });
    expect(liveLine(0, demoTeamSize())).toMatch(/^A preview with made-up names: tethr, 3 people and 6 agents\. A pulse is work moving/);
    expect(liveLine(0, demoTeamSize())).not.toContain("0 agents");
  });

  it("makes initials for a person's avatar", () => {
    expect(initials("Mark Karam")).toBe("MK");
    expect(initials("Alec")).toBe("AL");
    expect(initials("  ")).toBe("?");
  });
});
