import { describe, expect, it } from "vitest";
import type { TethrRunLimit } from "@paperclipai/shared";
import type { TethrMe } from "@/api/tethr";
import {
  brainId,
  holdLine,
  keyLine,
  keyPercent,
  limitBody,
  limitButtons,
  limitHeading,
  limitWhat,
  loginLine,
  loginTone,
  mainWindows,
  mayRetry,
  meterTone,
  meterWidth,
  meterWords,
  pillWords,
  signInBody,
  signInCommand,
  signInHeading,
  stillOut,
  switchedLine,
  untilWords,
} from "./tethr-limits";

// Times are built on the device's own clock, as the app shows them.
const NOW = new Date(2026, 10, 13, 10, 15);
const today = (hour: number, minute: number) => new Date(2026, 10, 13, hour, minute).toISOString();
const monday = new Date(2026, 10, 16, 0, 0).toISOString();
const december = new Date(2026, 11, 1, 0, 0).toISOString();
const limit = (over: Partial<TethrRunLimit> = {}): TethrRunLimit => ({ kind: "session", brain: "Personal", until: today(15, 45), switchTo: null, ...over });
const me = (over: Partial<TethrMe> = {}): TethrMe => ({
  member: { id: "alec", name: "Alec Rivera", title: "COO", position: "coo", role: "member", email: null, slackLinked: false },
  role: "member",
  onTeam: true,
  local: false,
  instanceAdmin: false,
  name: "Alec Rivera",
  rights: { people: false, slackLink: false, integrations: false, setup: false, pause: false, memory: false, learning: false, team: false, work: true },
  ...over,
});

describe("the limit card's words", () => {
  it("says a time the way a person would", () => {
    expect(untilWords(today(15, 45), NOW)).toBe("3:45 pm");
    expect(untilWords(monday, NOW)).toBe("Mon 12:00 am");
    expect(untilWords(december, NOW)).toBe("Dec 1");
    expect(stillOut(today(15, 45), NOW)).toBe(true);
    expect(stillOut(today(9, 0), NOW)).toBe(false);
  });

  it("says what ran out and until when", () => {
    expect(limitHeading(limit(), NOW)).toBe("Personal is out of usage until 3:45 pm");
    expect(limitBody(limit(), NOW)).toBe("It reached its session limit. Nothing was lost: your message is kept.");
    expect(limitHeading(limit({ kind: "weekly", until: monday }), NOW)).toBe("Personal is out of usage until Mon 12:00 am");
    expect(limitBody(limit({ kind: "weekly", until: monday }), NOW)).toBe("It reached its weekly limit. Nothing was lost: your message is kept.");
    expect(limitHeading(limit({ kind: "model", model: "opus", until: monday }), NOW)).toBe("Personal is out of Opus until Mon 12:00 am");
    expect(limitBody(limit({ kind: "model", model: "opus", until: monday }), NOW)).toBe("It reached its weekly limit for Opus. Other models still run on it.");
    expect(limitWhat({ kind: "key_budget" })).toBe("its spending limit");
    // A person's own share of the company key.
    const share = limit({ kind: "key_budget", brain: "The company key", until: december, personal: true });
    expect(limitHeading(share, NOW)).toBe("Your share of the company key is used for this month");
    expect(limitBody(share, NOW)).toBe("It starts over Dec 1. An admin can raise your share in Integrations.");
  });

  it("says it should have room again once the reset time has passed", () => {
    const reset = limit({ until: today(9, 0) });
    expect(limitHeading(reset, NOW)).toBe("Personal should have room again");
    expect(limitBody(reset, NOW)).toBe("It reached its session limit, which reset at 9:00 am. Try now to send your message.");
    expect(limitBody(limit({ until: today(9, 0), runsWhenFree: true }), NOW)).toBe("It reached its session limit, which reset at 9:00 am. This runs by itself once there is room.");
    const share = limit({ kind: "key_budget", brain: "The company key", until: today(0, 0), personal: true });
    expect(limitHeading(share, NOW)).toBe("Your share of the company key has started over");
    expect(limitBody(share, NOW)).toBe("It started over at 12:00 am. Send your message again.");
  });

  it("offers only the buttons the person may use", () => {
    const opts = { mayRetry: true, agentChat: false, now: NOW };
    // Nothing else to run on: no button, the card just says when it's back.
    expect(limitButtons(limit(), opts)).toEqual([{ key: "now", label: "Try now" }]);
    expect(limitButtons(limit({ switchTo: "Team" }), opts)).toEqual([
      { key: "switch", label: "Switch to Team" },
      { key: "now", label: "Try now" },
    ]);
    // Only one model ran out: a lighter one is offered, except in an agent's chat (its model is the agent's setting).
    const opus = limit({ kind: "model", model: "opus", lighterModel: "sonnet", switchTo: "Team" });
    expect(limitButtons(opus, opts)).toEqual([
      { key: "switch", label: "Switch to Team" },
      { key: "lighter", label: "Use Sonnet" },
      { key: "now", label: "Try now" },
    ]);
    expect(limitButtons(opus, { ...opts, agentChat: true })).toEqual([
      { key: "switch", label: "Switch to Team" },
      { key: "now", label: "Try now" },
    ]);
    // A follow-up tethr started runs by itself once there is room: no buttons, and the card says so.
    const followUp = limit({ runsWhenFree: true });
    expect(limitButtons(followUp, opts)).toEqual([]);
    expect(limitBody(followUp, NOW)).toBe("It reached its session limit. This runs by itself when it has room again.");
    // A person's own share of the company key starts over with the month: nothing to try now.
    expect(limitButtons(limit({ kind: "key_budget", personal: true }), opts)).toEqual([]);
    // The reset time has passed: Try now stays (the hold may stand until tethr's next minute lifts it).
    expect(limitButtons(limit({ until: today(9, 0), switchTo: "Team" }), opts)).toEqual([{ key: "now", label: "Try now" }]);
    // A person's share started over with the month: simply send it again.
    expect(limitButtons(limit({ kind: "key_budget", personal: true, until: today(0, 0) }), opts)).toEqual([{ key: "again", label: "Send again" }]);
    // Someone else's message: no buttons.
    expect(limitButtons(opus, { ...opts, mayRetry: false })).toEqual([]);
  });

  it("lets the sender or an admin run a message again", () => {
    expect(mayRetry(me(), { from: { memberId: "alec", name: "Alec Rivera" } })).toBe(true);
    expect(mayRetry(me(), { from: { memberId: "bea", name: "Bea Lind" } })).toBe(false);
    expect(mayRetry(me({ role: "admin" }), { from: { memberId: "bea", name: "Bea Lind" } })).toBe(true);
    // A single-user install keeps no sender.
    expect(mayRetry(me(), {})).toBe(true);
    expect(mayRetry(me({ role: "viewer", rights: { ...me().rights, work: false } }), {})).toBe(false);
    // Not while the app doesn't know who is looking yet.
    expect(mayRetry(undefined, {})).toBe(false);
  });

  it("writes the line above an answer that ran on another brain", () => {
    expect(switchedLine({ brain: { kind: "company_key", label: "Team" }, switchedFrom: { label: "Personal", until: today(15, 45) } }, NOW)).toBe("Switched to Team: Personal is out of usage until 3:45 pm.");
    // Back on this computer's login, which a run doesn't name.
    expect(switchedLine({ switchedFrom: { label: "Alec", until: monday } }, NOW)).toBe("Switched to this computer's login: Alec is out of usage until Mon 12:00 am.");
    expect(switchedLine({ brain: { kind: "company_key", label: "Team" } }, NOW)).toBeNull();
  });

  it("names the login and the command when a sign-in is the problem", () => {
    const expired = { reason: "needs_sign_in" as const, loginId: "a1", label: "Alec", command: 'CLAUDE_CONFIG_DIR="/x/claude-a1" claude auth login' };
    expect(signInHeading(expired)).toBe("Alec needs to sign in again");
    expect(signInBody(expired)).toContain("tethr never sees your password");
    expect(signInCommand(expired)).toBe('CLAUDE_CONFIG_DIR="/x/claude-a1" claude auth login');
    expect(signInHeading({ reason: "no_brain" })).toBe("There is no Claude login you can use yet");
    expect(signInBody({ reason: "no_brain" })).toBe("Ask an admin to set up a company key, or link your own Claude login in Integrations.");
    expect(signInCommand({ reason: "no_brain" })).toBeNull();
    expect(signInHeading({ reason: "missing" })).toBe("Claude Code isn't installed on this computer");
    expect(signInCommand({ reason: "missing" })).toBe("claude auth login");
    expect(signInHeading({ reason: "key_refused" })).toBe("The company key was refused");
    expect(signInCommand({ reason: "key_refused" })).toBeNull();
  });
});

describe("meters and accounts", () => {
  it("turns a limit's percent into a calm, warning or full meter", () => {
    expect(meterTone(null)).toBe("idle");
    expect(meterTone(0)).toBe("ok");
    expect(meterTone(74)).toBe("ok");
    expect(meterTone(75)).toBe("warn");
    expect(meterTone(95)).toBe("bad");
    expect(meterWidth(42.4)).toBe(42);
    expect(meterWidth(140)).toBe(100);
    expect(meterWidth(-3)).toBe(0);
    expect(meterWidth(null)).toBe(0);
  });

  it("words a meter with its reset time", () => {
    expect(meterWords({ label: "Session", usedPercent: 42, resetsAt: today(15, 45) }, NOW)).toBe("42% used · resets 3:45 pm");
    expect(meterWords({ label: "Week", usedPercent: 17, resetsAt: monday }, NOW)).toBe("17% used · resets Mon 12:00 am");
    // No reset known, or one already past: just the percent.
    expect(meterWords({ label: "Week", usedPercent: 3, resetsAt: null }, NOW)).toBe("3% used");
    expect(meterWords({ label: "Session", usedPercent: 3, resetsAt: today(9, 0) }, NOW)).toBe("3% used");
    expect(meterWords({ label: "Session", usedPercent: null, resetsAt: null }, NOW)).toBe("not reported");
    // The session and the week come first; a model's own week is a detail.
    const windows = [
      { label: "Session", usedPercent: 1, resetsAt: null },
      { label: "Week", usedPercent: 2, resetsAt: null },
      { label: "Week (Opus)", usedPercent: 3, resetsAt: null },
    ];
    expect(mainWindows(windows).map((w) => w.label)).toEqual(["Session", "Week"]);
    expect(mainWindows(null)).toEqual([]);
  });

  it("says where a login stands", () => {
    const status = { checkedAt: NOW.toISOString(), signedIn: true, email: "team@example.test", organization: "Example Co", plan: "team", error: null };
    expect(loginLine({ status })).toBe("team@example.test · Example Co · Team plan");
    expect(loginLine({ status: { ...status, email: null, organization: null, plan: null } })).toBe("Signed in");
    expect(loginLine({ status: { ...status, signedIn: false } })).toBe("Not signed in");
    expect(loginLine({ status: { ...status, signedIn: false, error: "Claude Code isn't installed on this computer." } })).toBe("Claude Code isn't installed on this computer.");
    expect(loginLine({ status: null })).toBe("Not checked yet");
    expect(loginTone({ status: null, holds: [] }, NOW)).toBe("idle");
    expect(loginTone({ status, holds: [] }, NOW)).toBe("ok");
    expect(loginTone({ status, holds: [{ kind: "session", model: null, until: today(15, 45) }] }, NOW)).toBe("warn");
    // A hold whose time has come no longer counts.
    expect(loginTone({ status, holds: [{ kind: "session", model: null, until: today(9, 0) }] }, NOW)).toBe("ok");
    expect(loginTone({ status: { ...status, signedIn: false }, holds: [] }, NOW)).toBe("bad");
    expect(holdLine({ kind: "session", model: null, until: today(15, 45) }, NOW)).toBe("Out of usage until 3:45 pm (session limit)");
    expect(holdLine({ kind: "weekly", model: null, until: monday }, NOW)).toBe("Out of usage until Mon 12:00 am (weekly limit)");
    expect(holdLine({ kind: "model", model: "opus", until: monday }, NOW)).toBe("Out of Opus until Mon 12:00 am");
  });

  it("shows the company key's month against its limit", () => {
    expect(keyLine({ spentUsd: 41.2, limitUsd: 300 })).toBe("$41.20 of $300 this month");
    expect(keyLine({ spentUsd: 0, limitUsd: 300 })).toBe("$0 of $300 this month");
    expect(keyLine({ spentUsd: 310.4, limitUsd: 300 })).toBe("$310 of $300 this month");
    expect(keyPercent({ spentUsd: 41.2, limitUsd: 300 })).toBe(14);
    expect(keyPercent({ spentUsd: 400, limitUsd: 300 })).toBe(100);
  });

  it("words the pill, and tells brains apart", () => {
    expect(pillWords(today(15, 45), NOW)).toBe("claude limit · back 3:45 pm");
    expect(brainId({ kind: "company_key" })).toBe("key");
    expect(brainId({ kind: "login", loginId: "a1" })).toBe("login:a1");
  });
});
