import { describe, expect, it } from "vitest";
import { noteAuthor, replacedLine, staleLine } from "./tethr-memory";

describe("the Memory page's marks", () => {
  it("says since when and why a note may be out of date", () => {
    expect(staleLine({ savedBy: "@tethr" })).toBeNull();
    expect(staleLine({ savedBy: "@tethr", staleSince: "2026-11-11T15:00:00.000Z", staleReason: "@paid-ads saved a newer note with a different figure" })).toBe(
      "May be out of date since Nov 11: @paid-ads saved a newer note with a different figure",
    );
    expect(staleLine({ savedBy: "@tethr", staleSince: "2026-11-11T15:00:00.000Z" })).toBe("May be out of date since Nov 11: something newer was recorded");
  });

  it("says who replaced a retired note, when and why", () => {
    expect(replacedLine({ savedBy: "@tethr" })).toBeNull();
    expect(replacedLine({ savedBy: "@tethr", replacedBy: "@paid-ads", replacedAt: "2026-11-11T15:00:00.000Z", replacedReason: "a person said so in that chat" })).toBe(
      "Replaced by @paid-ads on Nov 11: a person said so in that chat",
    );
    expect(replacedLine({ savedBy: "@tethr", replacedBy: "Memory page" })).toBe("Replaced by a person");
    expect(noteAuthor("@sage")).toBe("@sage");
  });
});
