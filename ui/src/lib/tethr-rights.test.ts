import { describe, expect, it } from "vitest";
import type { TethrMe } from "@/api/tethr";
import { decidedBy, deciderName, deciderWords, lacksRight, mayDecide, onlyLine, splitNeedsYou, waitingOnLine } from "./tethr-rights";

const me = (over: Partial<TethrMe["rights"]>): TethrMe => ({
  member: { id: "m1", name: "Alec Rivera", title: "COO", position: "coo", role: "member", email: null, slackLinked: false },
  role: "member",
  onTeam: true,
  local: false,
  instanceAdmin: false,
  name: "Alec Rivera",
  rights: { people: false, slackLink: false, integrations: false, setup: false, pause: false, memory: false, learning: false, team: false, work: true, ...over },
});

describe("what the person using the app may do", () => {
  it("switches a control off only once it knows they lack the right", () => {
    expect(lacksRight(undefined, "integrations")).toBe(false);
    expect(lacksRight(null, "integrations")).toBe(false);
    expect(lacksRight(me({}), "integrations")).toBe(true);
    expect(lacksRight(me({}), "work")).toBe(false);
    expect(lacksRight(me({ integrations: true }), "integrations")).toBe(false);
  });

  it("says who can do it instead, in a sentence", () => {
    expect(onlyLine("integrations", "change Integrations")).toBe("Only an admin can change Integrations.");
    expect(onlyLine("work", "use the chat")).toBe("Only someone on the team can use the chat.");
  });
});

describe("whose turn it is on a card", () => {
  it("is theirs when the server says so, or said nothing (an older card)", () => {
    expect(mayDecide({})).toBe(true);
    expect(mayDecide({ decide: { can: true, waitingOn: null } })).toBe(true);
    expect(mayDecide({ decide: { can: false, waitingOn: "Mark Karam" } })).toBe(false);
    expect(waitingOnLine({})).toBeNull();
    expect(waitingOnLine({ decide: { can: true, waitingOn: null } })).toBeNull();
  });

  it("names who it waits on, or an admin when nobody is named", () => {
    expect(waitingOnLine({ decide: { can: false, waitingOn: "Mark Karam" } })).toBe("Waiting on Mark Karam");
    expect(waitingOnLine({ decide: { can: false, waitingOn: null } })).toBe("Waiting on an admin");
    expect(waitingOnLine({ decide: { can: false, waitingOn: "  " } })).toBe("Waiting on an admin");
  });
});

describe("what needs you", () => {
  it("keeps what waits on you apart from what waits on someone else", () => {
    const yours = { can: true, waitingOn: null };
    const marks = { can: false, waitingOn: "Mark Karam" };
    const item = <T extends object>(id: string, decide: typeof yours | typeof marks | undefined, extra: T) => ({ id, decide, ...extra }) as never;
    const { mine, theirs } = splitNeedsYou({
      approvals: [item("a1", yours, {}), item("a2", marks, {})],
      questions: [item("q1", marks, {})],
      connections: [item("c1", undefined, {})],
      checklists: [item("l1", yours, {})],
      count: 3,
      total: 5,
    });
    expect([mine.approvals, mine.questions, mine.connections, mine.checklists].map((list) => list.map((i) => i.id))).toEqual([["a1"], [], ["c1"], ["l1"]]);
    expect([theirs.approvals, theirs.questions, theirs.connections, theirs.checklists].map((list) => list.map((i) => i.id))).toEqual([["a2"], ["q1"], [], []]);
  });
});

describe("who decided a card", () => {
  const card = { meta: { decidedBy: { memberId: "m2", name: "Mark Karam", at: "2026-11-12T10:00:00.000Z" } } };

  it("reads the name tethr kept, and nothing from a card decided before names were kept", () => {
    expect(decidedBy(card)).toEqual({ memberId: "m2", name: "Mark Karam" });
    expect(decidedBy({ meta: {} })).toBeNull();
    expect(decidedBy({ meta: { decidedBy: { name: "" } } })).toBeNull();
    expect(decidedBy({})).toBeNull();
  });

  it("names someone else, and stays quiet when it was the person looking (the card says You)", () => {
    expect(deciderName(card, "m1")).toBe("Mark Karam");
    expect(deciderName(card, "m2")).toBeNull();
    expect(deciderName(card, undefined)).toBeNull();
    expect(deciderName({ meta: {} }, "m1")).toBeNull();
  });

  it("never shows a raw sign-in id on a record", () => {
    expect(deciderWords(card, "user_9f3kq")).toBe("Mark Karam");
    expect(deciderWords(card, "Mark Karam (Slack)")).toBe("Mark Karam (Slack)");
    expect(deciderWords({ meta: {} }, "auto:@ads")).toBe("@ads (automatic)");
    expect(deciderWords({ meta: {} }, "Sam (Slack)")).toBe("Sam (Slack)");
    expect(deciderWords({ meta: {} }, "local-board")).toBe("someone on the team");
    expect(deciderWords({ meta: {} }, null)).toBe("someone on the team");
  });
});
