import { describe, expect, it } from "vitest";
import { aboutLine } from "./note-about";

describe("who a note is about", () => {
  it("says nothing for a shared note, and whose it is for a personal one", () => {
    expect(aboutLine({ about: null })).toBeNull();
    expect(aboutLine({})).toBeNull();
    expect(aboutLine({ about: { memberId: "m1", name: "Alec Rivera", you: true } })).toBe("About you: it comes with your own chats only");
    expect(aboutLine({ about: { memberId: "m1", name: "Alec Rivera", you: false } })).toBe("About Alec Rivera: it comes with their own chats only");
    expect(aboutLine({ about: { memberId: "m9", name: null, you: false } })).toBe("About someone who left the team: it comes with their own chats only");
  });
});
