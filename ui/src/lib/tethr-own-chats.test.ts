import { describe, expect, it } from "vitest";
import { groupConnectors, lentWords, loanWords, needsYouScopeLine, openAgents, ownsSideChat, sideChatByline } from "./tethr-own-chats";

describe("your own chats and connections, in words", () => {
  it("says whose a side chat is only when it isn't just yours", () => {
    expect(sideChatByline({ mine: true, shared: false }, "2h ago")).toBe("2h ago");
    expect(sideChatByline({ mine: true, shared: true }, "2h ago")).toBe("Shared with the team · 2h ago");
    expect(sideChatByline({ mine: false, shared: true, owner: { memberId: "m", name: "Alec Rivera" } }, "2h ago")).toBe("Alec Rivera's, shared with the team · 2h ago");
    expect(sideChatByline({ system: true }, "2h ago")).toBe("tethr's own · 2h ago");
    // A list from a server that says nothing about owners reads as it always did.
    expect(sideChatByline({}, "2h ago")).toBe("2h ago");
    expect([ownsSideChat({ mine: true }), ownsSideChat({}), ownsSideChat({ mine: false }), ownsSideChat({ mine: true, system: true })]).toEqual([true, true, false, false]);
  });

  it("lists only the agents whose chats are open to the person looking", () => {
    expect(openAgents([{ chatOpen: true }, { chatOpen: false }, {}])).toEqual([{ chatOpen: true }, {}]);
    expect(openAgents(undefined)).toEqual([]);
  });

  it("groups connections as the company's, yours and other people's", () => {
    const login = (mine: boolean) => ({ loginId: "l", login: "Alec", owner: null, mine, seen: true, lentTo: [] });
    const groups = groupConnectors([
      { provider: "company" as const, logins: [], label: "Tethr tools" },
      { provider: "personal" as const, logins: [login(true)], label: "Gmail" },
      { provider: "personal" as const, logins: [login(false)], label: "Google Calendar" },
      { provider: "personal" as const, logins: [], label: "Figma" },
      { provider: null, logins: [], label: "Older server" },
    ]);
    expect(groups.company.map((c) => c.label)).toEqual(["Tethr tools"]);
    expect(groups.yours.map((c) => c.label)).toEqual(["Gmail", "Older server"]);
    expect(groups.others.map((c) => c.label)).toEqual(["Google Calendar"]);
  });

  it("words a loan and the Needs you scope plainly", () => {
    expect(lentWords([])).toBeNull();
    expect(lentWords(["@ads"])).toBe("Lent to @ads");
    expect(lentWords(["@ads", "@scout", "@mailer"])).toBe("Lent to @ads, @scout and @mailer");
    expect(loanWords({ label: "Gmail", login: "Alec", owner: "Alec Rivera" })).toBe("Gmail, lent by Alec Rivera (Alec)");
    expect(loanWords({ label: "Gmail", login: null, owner: null })).toBe("Gmail, lent");
    expect(needsYouScopeLine("mine", { count: 2, total: 5 })).toBe("What waits on you. 3 more wait on other people.");
    expect(needsYouScopeLine("mine", { count: 2, total: 3 })).toBe("What waits on you. 1 more waits on other people.");
    expect(needsYouScopeLine("mine", { count: 2 })).toBe("What waits on you.");
    expect(needsYouScopeLine("everyone", { count: 2, total: 5 })).toBe("Everything waiting on anyone on the team: 5.");
  });
});
