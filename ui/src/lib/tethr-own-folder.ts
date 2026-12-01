import type { TethrConnectorReading, TethrConnectorState, TethrLoginStatus, TethrOwnFolderView } from "@/api/tethr";

// Phase 36: the words for tethr's own Claude sign-in (Integrations → Logins and
// usage → This computer's login → "Give tethr its own sign-in"). tethr used to
// run on the same Claude sign-in as the person's own Claude Code work; it gets a
// folder of its own, signed in to another organization (a Team account), and is
// switched onto it. Pure: the server decides, these only word what it sent.

/** "Wandr Team · team plan": an account's organization and plan, never its email. */
export function accountLine(status: Pick<TethrLoginStatus, "organization" | "plan"> | null | undefined): string {
  return [status?.organization, status?.plan ? `${status.plan} plan` : null].filter(Boolean).join(" · ");
}

/** The line under "This computer's login": where tethr signs in to Claude. */
export function macSignInLine(view: Pick<TethrOwnFolderView, "on" | "status">): string {
  if (!view.on) return "Uses your own Claude Code sign-in.";
  const account = accountLine(view.status);
  return `tethr signs in separately${account ? ` (${account})` : ""}.`;
}

export type OwnFolderStepKey = "make" | "command" | "check" | "connectors" | "switch";

export interface OwnFolderStep {
  key: OwnFolderStepKey;
  label: string;
  done: boolean;
}

const signedIn = (view: Pick<TethrOwnFolderView, "status">) => view.status?.signedIn === true;

/** The steps in order, each done or not: make it, copy the command, Check, Check connectors, Switch. */
export function ownFolderSteps(view: TethrOwnFolderView): OwnFolderStep[] {
  return [
    { key: "make", label: "Make tethr's folder", done: view.made },
    { key: "command", label: "Run the sign-in command in Terminal", done: view.made && signedIn(view) },
    { key: "check", label: "Check it's signed in", done: view.made && signedIn(view) },
    { key: "connectors", label: "Check its connectors", done: !!view.connectors.own?.servers },
    { key: "switch", label: "Switch tethr onto it", done: view.on },
  ];
}

/** The step to do next, or null once tethr runs on its own sign-in. */
export function currentStep(view: TethrOwnFolderView): OwnFolderStepKey | null {
  return ownFolderSteps(view).find((step) => !step.done)?.key ?? null;
}

/** Where things stand, in one or two plain sentences. */
export function ownFolderLine(view: TethrOwnFolderView): string {
  const account = accountLine(view.status);
  if (view.on) return `tethr signs in on its own${account ? ` (${account})` : ""}. Your own Claude Code keeps its sign-in and its limits.`;
  if (!view.made) return "tethr uses the same Claude sign-in as your own Claude Code, so its work counts against your limits. Give it one of its own (your Team account, say), and your own work isn't touched.";
  if (!view.status) return "tethr's folder is made. Run the command below in Terminal, pick the organization in the browser, then press Check.";
  if (!view.status.signedIn) return view.status.error ?? "Not signed in yet. Run the command below in Terminal, then press Check.";
  if (!view.connectors.own?.servers) return `Signed in${account ? `: ${account}` : ""}. Check its connectors next, to see what the new sign-in has.`;
  return `Signed in${account ? `: ${account}` : ""}. Ready to switch: tethr's work moves onto it, and your own Claude Code keeps its sign-in.`;
}

/** A connector's state, in words. */
export function connectorWords(state: TethrConnectorState): string {
  if (state === "connected") return "connected";
  if (state === "needs_auth") return "needs a sign-in";
  if (state === "off") return "off";
  return "not working";
}

export function connectorTone(state: TethrConnectorState): "ok" | "warn" | "bad" | "idle" {
  return state === "connected" ? "ok" : state === "needs_auth" ? "warn" : state === "failed" ? "bad" : "idle";
}

/** What your own Claude Code has connected that tethr's sign-in hasn't: claude.ai connectors, and servers added to Claude Code itself. */
export function missingOnOwn(view: Pick<TethrOwnFolderView, "connectors">): { claudeAi: string[]; claudeCode: string[] } {
  const own = view.connectors.own?.servers;
  const computer = view.connectors.computer?.servers;
  if (!own || !computer) return { claudeAi: [], claudeCode: [] };
  const there = new Set(own.filter((s) => s.state === "connected").map((s) => s.label.toLowerCase()));
  const missing = computer.filter((s) => s.state === "connected" && !there.has(s.label.toLowerCase()));
  const labels = (servers: TethrConnectorReading[]) => [...new Set(servers.map((s) => s.label))];
  return { claudeAi: labels(missing.filter((s) => s.claudeAi)), claudeCode: labels(missing.filter((s) => !s.claudeAi)) };
}

function wordList(words: string[]): string {
  return words.length <= 2 ? words.join(" and ") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** The folder part of the sign-in command, for "add it the same way": `CLAUDE_CONFIG_DIR="…"`. */
function folderPrefix(command: string | null): string | null {
  return command?.match(/^CLAUDE_CONFIG_DIR="(?:[^"\\]|\\.)*"/)?.[0] ?? null;
}

/** What to do about the connectors tethr's sign-in doesn't have yet. Empty when it has them all. */
export function missingLines(view: TethrOwnFolderView): string[] {
  const { claudeAi, claudeCode } = missingOnOwn(view);
  const org = view.status?.organization;
  const lines: string[] = [];
  if (claudeAi.length) {
    lines.push(`Not on ${org ? `the ${org}` : "tethr's"} sign-in yet: ${claudeAi.join(", ")}. Connect ${claudeAi.length === 1 ? "it" : "them"} on claude.ai while signed in to that organization.`);
  }
  if (claudeCode.length) {
    const prefix = folderPrefix(view.command);
    lines.push(
      `Added to your own Claude Code, not to tethr's folder: ${wordList(claudeCode)}. Add ${claudeCode.length === 1 ? "it" : "them"} the same way you did before, with ${prefix ?? "tethr's folder"} in front of the claude mcp add command.`,
    );
  }
  return lines;
}

/** The inline confirm before a switch, either way. */
export function switchConfirm(on: boolean): string {
  return on
    ? "Switch tethr to its own sign-in? Every saved conversation on this computer's login starts over (each chat gets a short recap instead), and a turn already running finishes where it started. Your own Claude Code isn't touched."
    : "Switch back to your own Claude Code sign-in? Saved conversations on this computer's login start over again. tethr's folder stays signed in, ready for later. Your own Claude Code isn't touched.";
}
