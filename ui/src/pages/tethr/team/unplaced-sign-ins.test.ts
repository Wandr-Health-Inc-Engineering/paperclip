import { describe, expect, it } from "vitest";
import type { TethrMember } from "@/api/tethr";
import { signInWords } from "./person-sheet";
import { linkable } from "./unplaced-sign-ins";

const person = (over: Partial<TethrMember>): TethrMember => ({ id: "m1", name: "Alec Rivera", email: null, position: "coo", title: "COO", role: "member", status: "active", slackUserId: null, ...over });

describe("sign-ins and the people on the team", () => {
  it("offers only people with no sign-in yet to link one to", () => {
    const people = [person({ id: "a", signInLinked: true }), person({ id: "b", signInLinked: false }), person({ id: "c" })];
    expect(linkable(people).map((p) => p.id)).toEqual(["b", "c"]);
  });

  it("says whether a sign-in is linked, and how one gets linked", () => {
    expect(signInWords(person({ signInLinked: true }), false)).toMatch(/^A sign-in is linked/);
    expect(signInWords(person({ email: "alec@example.test" }), false)).toContain("when they sign in with alec@example.test");
    expect(signInWords(person({}), false)).toMatch(/^No sign-in linked yet\. Add their email/);
    // A single-user install: nobody signs in at all.
    expect(signInWords(person({ signInLinked: false }), true)).toMatch(/^Nobody signs in on this install/);
  });
});
