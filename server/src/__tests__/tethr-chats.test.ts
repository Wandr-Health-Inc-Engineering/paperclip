import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addSideChat,
  chatTitle,
  isSideChat,
  isTainted,
  listSideChats,
  mainThreadId,
  dismissedCards,
  DISMISSED_KEPT,
  removeSideChat,
  setCardDismissed,
} from "../tethr/chats.js";

// Phase 17 chat model: one ongoing main chat (thread id = company id) plus
// side chats the user opens on purpose, listed in an instance-dir JSON file.

const COMPANY = "7c92c0f9-8ab4-4cb5-aa88-f01ef5dd0705";
const OTHER = "11111111-2222-3333-4444-555555555555";
let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tethr-chats-"));
  process.env.TETHR_CHATS_FILE = path.join(dir, "chats.json");
});

afterEach(() => {
  delete process.env.TETHR_CHATS_FILE;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("tethr chats", () => {
  it("uses the company id as the main chat's thread id", () => {
    expect(mainThreadId(COMPANY)).toBe(COMPANY);
  });

  it("titles a side chat from its first non-empty line, trimmed to 60 chars", () => {
    expect(chatTitle("\n\n  Plan the   Peru push \nwith details")).toBe("Plan the Peru push");
    const long = chatTitle("x".repeat(100));
    expect(long.length).toBe(60);
    expect(long.endsWith("…")).toBe(true);
    expect(chatTitle("   ")).toBe("Side chat");
  });

  it("starts empty when no file exists", () => {
    expect(listSideChats(COMPANY)).toEqual([]);
    expect(isSideChat(COMPANY, "a")).toBe(false);
  });

  it("adds side chats newest first, idempotently, scoped per company", async () => {
    await addSideChat(COMPANY, "t1", "First project");
    await addSideChat(COMPANY, "t2", "Second project");
    const again = await addSideChat(COMPANY, "t1", "renamed?");
    expect(again.title).toBe("First project");
    expect(listSideChats(COMPANY).map((c) => c.threadId)).toEqual(["t2", "t1"]);
    expect(listSideChats(OTHER)).toEqual([]);
    expect(isSideChat(COMPANY, "t2")).toBe(true);
  });

  it("removes a side chat from the list only", async () => {
    await addSideChat(COMPANY, "t1", "First project");
    expect(await removeSideChat(COMPANY, "t1")).toBe(true);
    expect(await removeSideChat(COMPANY, "t1")).toBe(false);
    expect(listSideChats(COMPANY)).toEqual([]);
  });

  it("remembers dismissed cards per company, brings one back, and keeps the newest", async () => {
    expect(await setCardDismissed(COMPANY, "r1", true)).toBe(true);
    expect(await setCardDismissed(COMPANY, "r1", true)).toBe(true); // idempotent
    expect([...dismissedCards(COMPANY)]).toEqual(["r1"]);
    expect(dismissedCards(OTHER).size).toBe(0);
    expect(await setCardDismissed(COMPANY, "r1", false)).toBe(false);
    expect(dismissedCards(COMPANY).size).toBe(0);
    for (let i = 0; i < DISMISSED_KEPT + 3; i++) await setCardDismissed(COMPANY, `x${i}`, true);
    const kept = dismissedCards(COMPANY);
    expect(kept.size).toBe(DISMISSED_KEPT);
    expect(kept.has("x0")).toBe(false);
    expect(kept.has(`x${DISMISSED_KEPT + 2}`)).toBe(true);
  });

  it("never reads an unreadable file as empty: it is kept aside and the taint record fails safe", () => {
    fs.writeFileSync(process.env.TETHR_CHATS_FILE!, "{not json");
    expect(listSideChats(COMPANY)).toEqual([]);
    const kept = fs.readdirSync(dir).filter((n) => n.startsWith("chats.json.corrupt-"));
    expect(kept).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir, kept[0]!), "utf8")).toBe("{not json");
    // The record of which chats read connector data is gone: every chat counts as having read it.
    expect(isTainted(COMPANY, "any-thread")).toBe(true);
  });
});
