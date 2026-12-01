import { describe, expect, it } from "vitest";
import type { TethrConnectorReading, TethrOwnFolderView } from "@/api/tethr";
import { accountLine, connectorTone, connectorWords, currentStep, macSignInLine, missingLines, missingOnOwn, ownFolderLine, ownFolderSteps, switchConfirm } from "./tethr-own-folder";

const TEAM = { checkedAt: "", signedIn: true, email: "tethr@example.test", organization: "Wandr Team", plan: "team", error: null };
const COMMAND = 'CLAUDE_CONFIG_DIR="/x/logins/claude-tethr" claude auth login';
const server = (label: string, state: TethrConnectorReading["state"], claudeAi = true): TethrConnectorReading => ({ name: claudeAi ? `claude.ai ${label}` : label, label, state, claudeAi });
const view = (over: Partial<TethrOwnFolderView> = {}): TethrOwnFolderView => ({
  made: true,
  on: false,
  since: null,
  status: null,
  computerStatus: null,
  command: COMMAND,
  note: "Run this in Terminal.",
  connectors: { own: null, computer: null, pending: false },
  ...over,
});

describe("tethr's own sign-in, in words", () => {
  it("says where tethr signs in, under this computer's login", () => {
    expect(macSignInLine(view())).toBe("Uses your own Claude Code sign-in.");
    expect(macSignInLine(view({ on: true, status: TEAM }))).toBe("tethr signs in separately (Wandr Team · team plan).");
    expect(macSignInLine(view({ on: true, status: null }))).toBe("tethr signs in separately.");
    // Never the email.
    expect(accountLine(TEAM)).toBe("Wandr Team · team plan");
  });

  it("walks the steps in order: make it, the command, Check, connectors, Switch", () => {
    const notMade = view({ made: false, command: null });
    expect(ownFolderSteps(notMade).map((s) => s.label)).toEqual(["Make tethr's folder", "Run the sign-in command in Terminal", "Check it's signed in", "Check its connectors", "Switch tethr onto it"]);
    expect(currentStep(notMade)).toBe("make");
    expect(currentStep(view())).toBe("command");
    expect(currentStep(view({ status: { ...TEAM, signedIn: false } }))).toBe("command");
    expect(currentStep(view({ status: TEAM }))).toBe("connectors");
    const read = { readAt: "", servers: [server("Gmail", "connected")], error: null };
    expect(currentStep(view({ status: TEAM, connectors: { own: read, computer: read, pending: false } }))).toBe("switch");
    expect(currentStep(view({ status: TEAM, on: true, connectors: { own: read, computer: read, pending: false } }))).toBeNull();
    // A reading that failed isn't done.
    expect(currentStep(view({ status: TEAM, connectors: { own: { readAt: "", servers: null, error: "no" }, computer: null, pending: false } }))).toBe("connectors");
  });

  it("says each state's plain line", () => {
    expect(ownFolderLine(view({ made: false }))).toBe(
      "tethr uses the same Claude sign-in as your own Claude Code, so its work counts against your limits. Give it one of its own (your Team account, say), and your own work isn't touched.",
    );
    expect(ownFolderLine(view())).toBe("tethr's folder is made. Run the command below in Terminal, pick the organization in the browser, then press Check.");
    expect(ownFolderLine(view({ status: { ...TEAM, signedIn: false } }))).toBe("Not signed in yet. Run the command below in Terminal, then press Check.");
    expect(ownFolderLine(view({ status: { ...TEAM, signedIn: false, error: "Claude Code isn't installed on this computer." } }))).toBe("Claude Code isn't installed on this computer.");
    expect(ownFolderLine(view({ status: TEAM }))).toBe("Signed in: Wandr Team · team plan. Check its connectors next, to see what the new sign-in has.");
    const read = { readAt: "", servers: [], error: null };
    expect(ownFolderLine(view({ status: TEAM, connectors: { own: read, computer: read, pending: false } }))).toBe(
      "Signed in: Wandr Team · team plan. Ready to switch: tethr's work moves onto it, and your own Claude Code keeps its sign-in.",
    );
    expect(ownFolderLine(view({ status: TEAM, on: true }))).toBe("tethr signs in on its own (Wandr Team · team plan). Your own Claude Code keeps its sign-in and its limits.");
  });

  it("calls out what the new sign-in doesn't have yet, and how to add it", () => {
    const computer = { readAt: "", error: null, servers: [server("Gmail", "connected"), server("PostHog", "connected"), server("Mercury", "connected"), server("Canva", "needs_auth"), server("posthog", "connected", false)] };
    const own = { readAt: "", error: null, servers: [server("Gmail", "connected"), server("Mercury", "needs_auth")] };
    const both = view({ status: TEAM, connectors: { own, computer, pending: false } });
    // Only what is connected on the computer's own sign-in counts; one that needs a sign-in there isn't missing.
    expect(missingOnOwn(both)).toEqual({ claudeAi: ["PostHog", "Mercury"], claudeCode: ["posthog"] });
    expect(missingLines(both)).toEqual([
      "Not on the Wandr Team sign-in yet: PostHog, Mercury. Connect them on claude.ai while signed in to that organization.",
      'Added to your own Claude Code, not to tethr\'s folder: posthog. Add it the same way you did before, with CLAUDE_CONFIG_DIR="/x/logins/claude-tethr" in front of the claude mcp add command.',
    ]);
    // Nothing missing, or nothing read yet: nothing to say.
    expect(missingLines(view({ status: TEAM, connectors: { own: computer, computer, pending: false } }))).toEqual([]);
    expect(missingLines(view({ status: TEAM, connectors: { own: null, computer, pending: false } }))).toEqual([]);
    expect(missingLines(view({ status: { ...TEAM, organization: null }, connectors: { own: { readAt: "", error: null, servers: [] }, computer: { readAt: "", error: null, servers: [server("Gmail", "connected")] }, pending: false } }))).toEqual([
      "Not on tethr's sign-in yet: Gmail. Connect it on claude.ai while signed in to that organization.",
    ]);
  });

  it("words each connector's state, and the confirm before a switch either way", () => {
    expect(["connected", "needs_auth", "failed", "off"].map((s) => connectorWords(s as never))).toEqual(["connected", "needs a sign-in", "not working", "off"]);
    expect(["connected", "needs_auth", "failed", "off"].map((s) => connectorTone(s as never))).toEqual(["ok", "warn", "bad", "idle"]);
    expect(switchConfirm(true)).toContain("Every saved conversation on this computer's login starts over");
    expect(switchConfirm(true)).toContain("Your own Claude Code isn't touched.");
    expect(switchConfirm(false)).toContain("tethr's folder stays signed in");
    expect(switchConfirm(false)).toContain("Your own Claude Code isn't touched.");
  });
});
