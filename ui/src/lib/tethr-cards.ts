// Pure helpers for the cards that wait on a person (approvals, questions,
// connections): what each one asks, in plain words, and what an agent card's
// details say. Used by the chat, the Needs you page and the bell, so all three
// read the same.

import { deciderName } from "./tethr-rights";

export interface CardOutput {
  kind: string;
  status: string;
  sensitivity: string;
  title: string;
  body: string;
  meta?: Record<string, unknown> | null;
}

export function kindLabel(kind: string): string {
  if (kind === "team_agent") return "New agent";
  if (kind === "team_change") return "Agent change";
  if (kind === "skill_change") return "Skill from Sage";
  const k = kind.replace(/_/g, " ");
  return k.charAt(0).toUpperCase() + k.slice(1);
}

/** A plain-text taste of a body: front matter and Markdown marks stripped. */
export function previewText(body: string): string {
  return body
    .replace(/^---\r?\n[\s\S]*?\r?\n---\s*/, "")
    .replace(/[#>*_`|[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 320);
}

/** Why a card always asks, said the way a person would: only for the kinds that need saying. */
const WHY_IT_ASKS: Record<string, string> = {
  spend: "spends money",
  public: "goes outside the company",
  medical: "medical",
  destructive: "deletes or overwrites",
  pr: "public relations",
};

/** What a waiting card wants, in plain words: "Needs your approval: new agent". */
export function cardHeading(output: Pick<CardOutput, "kind" | "status" | "sensitivity" | "meta">): string {
  const lead = output.status === "changes_requested" ? "Changes requested" : "Needs your approval";
  const why = WHY_IT_ASKS[output.sensitivity];
  const what =
    output.kind === "external_action"
      ? `${String(output.meta?.connector ?? "an")} action`
      : output.kind === "team_agent"
        ? "new agent"
        : output.kind === "team_change"
          ? "change to an agent"
          : output.kind === "drive_change"
            ? "delete files"
            : kindLabel(output.kind).toLowerCase();
  return `${lead}: ${what}${why ? ` · ${why}` : ""}`;
}

/** After a decision: what happened to a team card, or null while it still waits. */
/** Was the card closed by a person's comment instead of a decision? (gating.ts commentOnOutput) */
export function closedByComment(output: Pick<CardOutput, "status" | "meta">): boolean {
  const closedBy = output.meta?.closedBy as { via?: unknown } | undefined;
  return output.status === "rejected" && closedBy?.via === "comment";
}

/**
 * A decided card in a line. `viewerMemberId` is the person looking (phase 31): a
 * decision someone else made names them ("Rejected by Alec Rivera"); their own,
 * and cards from before names were kept, read as before.
 */
export function decidedLine(output: Pick<CardOutput, "kind" | "status" | "meta">, viewerMemberId?: string | null): { tone: "ok" | "bad" | "idle"; label: string } | null {
  if (output.status === "gated" || output.status === "changes_requested") return null;
  const applyError = typeof output.meta?.applyError === "string" ? output.meta.applyError : null;
  if (applyError) return { tone: "bad", label: `Couldn't be applied: ${applyError}` };
  const other = deciderName(output, viewerMemberId);
  const by = other ? ` by ${other}` : "";
  if (closedByComment(output)) return { tone: "idle", label: other ? `${other} commented` : "You commented" };
  if (output.status === "rejected") return { tone: "bad", label: `Rejected${by}` };
  if (output.kind === "team_agent") return { tone: "ok", label: `Approved${by}: it's on the team` };
  if (output.kind === "drive_change") return { tone: "ok", label: `Deleted${by}: moved to the archive` };
  return { tone: "ok", label: `Approved${by}` };
}

export interface CardDetails {
  /** "Mission: …" lines at the top of the body, as label and value. */
  rows: Array<[string, string]>;
  /** The longer parts under them ("Instructions:", "First task: …", "Why: …"). */
  blocks: Array<{ heading: string; text: string }>;
}

const LABELLED = /^([A-Z][^:]{1,40}):\s*(.*)$/;

/**
 * An agent card's body, read back into its parts. The server writes it as
 * labelled lines, then blocks separated by blank lines (team-spec.ts
 * teamSpecText). Returns null when the body isn't shaped that way (the caller
 * then shows it whole).
 */
export function cardDetails(body: string): CardDetails | null {
  const [head, ...rest] = body.replace(/\r\n/g, "\n").trim().split(/\n\s*\n/);
  // The first line names the agent, which the card's title already says.
  const rows = (head ?? "")
    .split("\n")
    .slice(1)
    .map((line) => LABELLED.exec(line.trim()))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => [m[1]!, m[2]!] as [string, string]);
  if (rows.length < 3) return null;
  const blocks = rest
    .map((block) => {
      const [first, ...lines] = block.split("\n");
      const m = LABELLED.exec((first ?? "").trim());
      if (!m) return { heading: "", text: block.trim() };
      // "Instructions:" heads the lines under it; "First task: Audit…" carries its title on the same line.
      return { heading: m[1]!, text: [m[2], ...lines].filter(Boolean).join("\n").trim() };
    })
    .filter((b) => b.text);
  return { rows, blocks };
}

// ---- agents' reports ---------------------------------------------------------------

const LEAD_MAX = 220;

/** Markdown down to plain words: no marks, links as their text, one line. */
function plainWords(markdown: string): string {
  return markdown
    .replace(/^---\r?\n[\s\S]*?\r?\n---\s*/, "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/[*_`~|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A report's first sentence, as the one line most people will read (agents are
 * told to make it the result and what they need). Cut at a word with "…" when long.
 */
export function reportLead(markdown: string | null | undefined): string {
  // Reports saved before the server learned the inline "Report: …" form still start with the label.
  const text = plainWords(markdown ?? "").replace(/^report\s*:\s*/i, "");
  if (!text) return "";
  const end = text.search(/[.!?](\s|$)/);
  const sentence = end >= 0 ? text.slice(0, end + 1) : text;
  if (sentence.length <= LEAD_MAX) return sentence;
  const cut = sentence.slice(0, LEAD_MAX);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), LEAD_MAX - 40)).replace(/[,;:\s]+$/, "")}…`;
}

/** Whether a report says more than its first line (so "Read the report" has something to show). */
export function reportHasMore(markdown: string | null | undefined): boolean {
  const text = plainWords(markdown ?? "");
  return text.length > reportLead(markdown).replace(/…$/, "").length + 20;
}

export type ChatSegment<T> = { kind: "one"; run: T } | { kind: "reports"; runs: T[] };

/** Reports that land one after another sit together as one "updates from your team" card. */
export function groupReports<T extends { sourceKey?: string | null }>(runs: T[], reportSource = "tethr-agent-report"): Array<ChatSegment<T>> {
  const out: Array<ChatSegment<T>> = [];
  for (const run of runs) {
    const last = out[out.length - 1];
    if (run.sourceKey === reportSource) {
      if (last?.kind === "reports") last.runs.push(run);
      else out.push({ kind: "reports", runs: [run] });
    } else {
      out.push({ kind: "one", run });
    }
  }
  return out;
}

/** Where a checklist stands: how many steps are ticked, and which one is next (-1 when all are). */
export function checklistProgress(steps: Array<{ done: boolean }>): { done: number; total: number; next: number } {
  const done = steps.filter((s) => s.done).length;
  return { done, total: steps.length, next: steps.findIndex((s) => !s.done) };
}

/** The message "Ask about it" sends, so tethr knows which checklist (and step) it's about. */
export function checklistQuestionText(title: string, step: number | null, message: string): string {
  const about = title.length > 120 ? `${title.slice(0, 120)}…` : title;
  return `About the checklist "${about}"${step !== null ? `, step ${step + 1}` : ""}: ${message}`;
}

/** How many things a card holds that wait on a person (approvals, questions, checklists). */
export function waitingCount(needs: { approvals: unknown[]; questions: unknown[]; checklists?: unknown[] } | null | undefined): number {
  if (!needs) return 0;
  return needs.approvals.length + needs.questions.length + (needs.checklists?.length ?? 0);
}

/** "Mon, Nov 16, 9:00 am" in the viewer's own clock (the card says the zone in its words). */
export function nextRunShort(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const sameYear = at.getFullYear() === now.getFullYear();
  const day = at.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
  const time = at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(" AM", " am").replace(" PM", " pm");
  return `${day}, ${time}`;
}

/**
 * How often an agent runs, in a few words: "Mondays 9:00 am" (with `next`:
 * "Mondays 9:00 am · next Mon, Nov 16, 9:00 am"), "Paused", or for one with no
 * schedule "When tethr assigns it" (or its lead).
 */
export function cadenceWords(
  agent: { paused?: boolean; leadTag?: string | null; schedule: { words: string; short?: string; nextRunAt?: string | null } | null },
  opts: { next?: boolean; now?: Date } = {},
): string {
  if (agent.paused) return "Paused";
  if (!agent.schedule) return `When ${agent.leadTag ?? "tethr"} assigns it`;
  const every = agent.schedule.short ?? agent.schedule.words;
  const next = opts.next && agent.schedule.nextRunAt ? nextRunShort(agent.schedule.nextRunAt, opts.now) : "";
  return next ? `${every} · next ${next}` : every;
}

/** What a connection card is about (phase 36: the server's QuestionConnection). */
export interface CardConnection {
  key: string;
  login?: { id: string; state: "missing" | "needs_auth" | "failed" };
  waiting?: string[];
  blocked?: string;
}

/** How a connection card reads and what it offers, by what tethr found (phase 36). */
export interface ConnectionCardShape {
  /** The eyebrow over the card. */
  eyebrow: string;
  /** The heading. */
  heading: string;
  /** Show the in-place fix (a key to paste, the connector's mode): only when that is what's wrong. */
  fix: boolean;
  /** Point at the Integrations page, where loans are made. */
  integrations: boolean;
  /** The "it's sorted" button's words. */
  done: string;
  /** Offer to pause the agent (one agent waiting, by name). */
  pause: boolean;
}

export function connectionCardShape(question: { agentTag: string | null; question: string; connection?: CardConnection | null }): ConnectionCardShape {
  const c = question.connection;
  const key = c?.key ?? "a connection";
  const agents = [...new Set([...(question.agentTag ? [question.agentTag] : []), ...(c?.waiting ?? [])])];
  // It didn't load on a Claude login: the fix is on claude.ai or in Claude Code, never a mode here.
  if (c?.login) {
    return {
      eyebrow: agents.length > 1 ? `${agents.length} agents are waiting on a connection` : agents.length ? `${agents[0]} is waiting on a connection` : "tethr needs a connection",
      heading: question.question,
      fix: false,
      integrations: false,
      done: "I've connected it",
      pause: agents.length === 1 && !!question.agentTag,
    };
  }
  // It loaded, but this agent may not use it here: lending is on Integrations.
  if (c?.blocked) {
    const lend = c.blocked === "not_lent" || c.blocked === "lent_for_other";
    return {
      eyebrow: question.agentTag ? `${question.agentTag} is waiting on a connection` : "tethr needs a connection",
      heading: question.agentTag ? question.question : `${key} isn't available in this chat`,
      fix: false,
      integrations: lend,
      done: lend ? "It's lent now" : "It's sorted",
      pause: !!question.agentTag,
    };
  }
  return {
    eyebrow: question.agentTag ? `${question.agentTag} is waiting on a connection` : "tethr needs a connection",
    heading: question.agentTag ? question.question : `Connect ${key}`,
    fix: true,
    integrations: false,
    done: "I've connected it",
    pause: !!question.agentTag,
  };
}
