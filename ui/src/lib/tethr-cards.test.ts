import { describe, expect, it } from "vitest";
import { cadenceWords, cardDetails, cardHeading, checklistProgress, checklistQuestionText, connectionCardShape, decidedLine, nextRunShort, waitingCount } from "./tethr-cards";

const AGENT_BODY = `Paid Ads (@paid-ads): Paid acquisition lead
Mission: Owns paid search for new customers.
Goal (new): Paid acquisition. New customers from ads: 0 now, 40 by Mar 31, 2027
Runs: every Monday at 9:00 AM (America/Los_Angeles), and when tethr assigns it work
Limits: up to 3 runs a day, $25 a month (hard stop)
Tools: web search and its files, plus Stripe, Tethr tools. Anything it would send, post, spend or delete still asks first.
Reports to: Mark (growth) on Slack, and to the main chat
Lead: it can build and run a small sub-team of its own (up to 4 agents); each one is a card like this.

Each scheduled run:
Check spend against new customers.

First task: Audit current state
Look for any ads already running.
Then draft the first campaign.

Instructions:
Use keyword_ideas for volumes.

Why: Paid search is the biggest gap.`;

describe("what a waiting card says", () => {
  it("names what it wants in plain words, and why it always asks", () => {
    expect(cardHeading({ kind: "team_agent", status: "gated", sensitivity: "org" })).toBe("Needs your approval: new agent");
    expect(cardHeading({ kind: "team_change", status: "gated", sensitivity: "spend" })).toBe("Needs your approval: change to an agent · spends money");
    expect(cardHeading({ kind: "external_action", status: "gated", sensitivity: "public", meta: { connector: "Gmail" } })).toBe(
      "Needs your approval: Gmail action · goes outside the company",
    );
    expect(cardHeading({ kind: "external_action", status: "gated", sensitivity: "external", meta: { connector: "Slack" } })).toBe("Needs your approval: Slack action");
    expect(cardHeading({ kind: "drive_change", status: "changes_requested", sensitivity: "destructive" })).toBe("Changes requested: delete files · deletes or overwrites");
  });

  it("says what happened once it's decided", () => {
    expect(decidedLine({ kind: "team_agent", status: "gated" })).toBeNull();
    expect(decidedLine({ kind: "team_agent", status: "published" })).toEqual({ tone: "ok", label: "Approved: it's on the team" });
    expect(decidedLine({ kind: "team_change", status: "published" })).toEqual({ tone: "ok", label: "Approved" });
    expect(decidedLine({ kind: "team_agent", status: "rejected" })).toEqual({ tone: "bad", label: "Rejected" });
    // Phase 31: someone else's decision carries their name; the person looking, and older cards, read as before.
    const byMark = { decidedBy: { memberId: "m2", name: "Mark Karam" } };
    expect(decidedLine({ kind: "team_agent", status: "rejected", meta: byMark }, "m1")).toEqual({ tone: "bad", label: "Rejected by Mark Karam" });
    expect(decidedLine({ kind: "team_agent", status: "published", meta: byMark }, "m1")).toEqual({ tone: "ok", label: "Approved by Mark Karam: it's on the team" });
    expect(decidedLine({ kind: "team_agent", status: "rejected", meta: byMark }, "m2")).toEqual({ tone: "bad", label: "Rejected" });
    expect(decidedLine({ kind: "team_agent", status: "rejected", meta: byMark })).toEqual({ tone: "bad", label: "Rejected" });
    expect(decidedLine({ kind: "external_action", status: "rejected", meta: { ...byMark, closedBy: { via: "comment" } } }, "m1")).toEqual({ tone: "idle", label: "Mark Karam commented" });
    expect(decidedLine({ kind: "external_action", status: "rejected", meta: { ...byMark, closedBy: { via: "comment" } } }, "m2")).toEqual({ tone: "idle", label: "You commented" });
    // Closed by a comment, not turned down (Mark, 2026-11-11).
    expect(decidedLine({ kind: "external_action", status: "rejected", meta: { closedBy: { via: "comment" } } })).toEqual({ tone: "idle", label: "You commented" });
    expect(decidedLine({ kind: "team_agent", status: "rejected", meta: { applyError: "that tag is taken" } })).toEqual({
      tone: "bad",
      label: "Couldn't be applied: that tag is taken",
    });
  });
});

describe("an agent card's details", () => {
  it("reads every part of the spec back: the labelled lines, then the longer blocks", () => {
    const details = cardDetails(AGENT_BODY)!;
    expect(details.rows.map(([label]) => label)).toEqual(["Mission", "Goal (new)", "Runs", "Limits", "Tools", "Reports to", "Lead"]);
    expect(details.rows[0]).toEqual(["Mission", "Owns paid search for new customers."]);
    expect(details.rows[2]![1]).toContain("every Monday at 9:00 AM");
    expect(details.blocks).toEqual([
      { heading: "Each scheduled run", text: "Check spend against new customers." },
      { heading: "First task", text: "Audit current state\nLook for any ads already running.\nThen draft the first campaign." },
      { heading: "Instructions", text: "Use keyword_ideas for volumes." },
      { heading: "Why", text: "Paid search is the biggest gap." },
    ]);
  });

  it("leaves a body that isn't shaped like a spec to be shown whole", () => {
    expect(cardDetails("# Brief\n\nSome prose about a plan.")).toBeNull();
    expect(cardDetails("")).toBeNull();
  });
});

describe("an agent's report, the way an assistant would bring it", () => {
  it("leads with the report's first sentence, as plain words", async () => {
    const { reportLead, reportHasMore } = await import("./tethr-cards");
    const body = "**Shortlisted 6 topics** with real demand; [two](files/x.md) need your OK. Then the details:\n\n- one\n- two";
    expect(reportLead(body)).toBe("Shortlisted 6 topics with real demand; two need your OK.");
    expect(reportHasMore(body)).toBe(true);
    expect(reportHasMore("Done.")).toBe(false);
    expect(reportLead("")).toBe("");
    expect(reportLead("**Report:** Drafted the 3 remaining topics. More below.")).toBe("Drafted the 3 remaining topics.");
    const long = `${"word ".repeat(80)}end.`;
    expect(reportLead(long).length).toBeLessThanOrEqual(221);
    expect(reportLead(long).endsWith("…")).toBe(true);
  });

  it("puts reports that land one after another together, and leaves everything else alone", async () => {
    const { groupReports } = await import("./tethr-cards");
    const r = (id: string, sourceKey: string | null) => ({ id, sourceKey });
    const segments = groupReports([r("a", null), r("b", "tethr-agent-report"), r("c", "tethr-agent-report"), r("d", null), r("e", "tethr-agent-report")]);
    expect(segments.map((s) => (s.kind === "one" ? s.run.id : s.runs.map((x) => x.id).join("+")))).toEqual(["a", "b+c", "d", "e"]);
  });

  it("says plainly what a file cleanup card wants, and what happened", async () => {
    const { cardHeading, decidedLine } = await import("./tethr-cards");
    expect(cardHeading({ kind: "drive_change", status: "gated", sensitivity: "destructive" })).toBe("Needs your approval: delete files · deletes or overwrites");
    expect(decidedLine({ kind: "drive_change", status: "published" })).toEqual({ tone: "ok", label: "Deleted: moved to the archive" });
  });
});

describe("checklists", () => {
  it("counts what's ticked and points at the next step", () => {
    expect(checklistProgress([{ done: true }, { done: false }, { done: false }])).toEqual({ done: 1, total: 3, next: 1 });
    expect(checklistProgress([{ done: true }, { done: true }])).toEqual({ done: 2, total: 2, next: -1 });
  });

  it("says which checklist, and which step, a question is about", () => {
    expect(checklistQuestionText("Launch the campaign", 1, "Where's the budget setting?")).toBe('About the checklist "Launch the campaign", step 2: Where\'s the budget setting?');
    expect(checklistQuestionText("x".repeat(130), null, "Hi")).toBe(`About the checklist "${"x".repeat(120)}…": Hi`);
  });
});

describe("how often an agent runs", () => {
  const schedule = { words: "every Monday at 9:00 am (America/Los_Angeles)", short: "Mondays 9:00 am", nextRunAt: "2026-11-16T17:00:00.000Z" };
  it("says the cadence in a few words, and the next run when asked", () => {
    expect(cadenceWords({ schedule })).toBe("Mondays 9:00 am");
    const next = cadenceWords({ schedule }, { next: true, now: new Date("2026-11-10T12:00:00Z") });
    expect(next.startsWith("Mondays 9:00 am · next Mon, Nov 16, ")).toBe(true);
    expect(cadenceWords({ schedule: { ...schedule, short: undefined } })).toBe(schedule.words);
    expect(cadenceWords({ schedule: null })).toBe("When tethr assigns it");
    expect(cadenceWords({ schedule: null, leadTag: "@paid-ads" })).toBe("When @paid-ads assigns it");
    expect(cadenceWords({ schedule, paused: true })).toBe("Paused");
  });

  it("adds the year only when the next run is in another one", () => {
    expect(nextRunShort("2027-01-04T17:00:00.000Z", new Date("2026-11-10T12:00:00Z"))).toMatch(/2027/);
    expect(nextRunShort("not a date")).toBe("");
  });

  it("counts what a card holds that waits on a person", () => {
    expect(waitingCount(null)).toBe(0);
    expect(waitingCount({ approvals: [1], questions: [1, 2], checklists: [1] })).toBe(4);
    expect(waitingCount({ approvals: [], questions: [] })).toBe(0);
  });
});

describe("connection cards say what tethr found (phase 36)", () => {
  it("offers the fix in place only when the setting is what's wrong", () => {
    expect(connectionCardShape({ agentTag: "@funnel", question: "@funnel needs PostHog", connection: { key: "PostHog" } })).toEqual({
      eyebrow: "@funnel is waiting on a connection",
      heading: "@funnel needs PostHog",
      fix: true,
      integrations: false,
      done: "I've connected it",
      pause: true,
    });
    expect(connectionCardShape({ agentTag: null, question: "Connect PostHog", connection: { key: "PostHog" } }).heading).toBe("Connect PostHog");
  });

  it("makes one card for every agent waiting on a connection that didn't load, fixed on claude.ai, not here", () => {
    const shape = connectionCardShape({
      agentTag: "@errors",
      question: "PostHog didn't load for tethr's Claude login",
      connection: { key: "PostHog", login: { id: "mac", state: "missing" }, waiting: ["@errors", "@signups", "@retention"] },
    });
    expect(shape).toEqual({ eyebrow: "3 agents are waiting on a connection", heading: "PostHog didn't load for tethr's Claude login", fix: false, integrations: false, done: "I've connected it", pause: false });
    // One agent on it: it can still be paused by name.
    expect(connectionCardShape({ agentTag: "@errors", question: "x", connection: { key: "PostHog", login: { id: "mac", state: "needs_auth" }, waiting: ["@errors"] } }).pause).toBe(true);
  });

  it("points at Integrations when the connection loaded but isn't lent to the agent", () => {
    expect(connectionCardShape({ agentTag: "@reports", question: "@reports needs PostHog", connection: { key: "PostHog", blocked: "not_lent" } })).toMatchObject({ fix: false, integrations: true, done: "It's lent now" });
    expect(connectionCardShape({ agentTag: "@digest", question: "@digest needs PostHog", connection: { key: "PostHog", blocked: "asked_by_other" } })).toMatchObject({ fix: false, integrations: false, done: "It's sorted" });
    expect(connectionCardShape({ agentTag: null, question: "x", connection: { key: "Gmail", blocked: "not_theirs" } }).heading).toBe("Gmail isn't available in this chat");
  });
});
