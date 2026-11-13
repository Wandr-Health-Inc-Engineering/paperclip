import type { TethrDecide, TethrMe, TethrNeedsYou, TethrRight } from "@/api/tethr";

// Phase 31: what the person using the app may do, as the server told it (GET
// /me, and a `decide` mark on every card). The server enforces all of it; these
// helpers only decide what the app shows: a control someone can't use is
// disabled or hidden, and a card they can't decide says who it waits on.

/** Who holds each right, for the line shown where a control is switched off. */
const ADMIN_ONLY: Record<TethrRight, boolean> = {
  people: true,
  slackLink: true,
  integrations: true,
  setup: true,
  pause: true,
  memory: true,
  learning: true,
  team: true,
  work: false,
};

/** True only once the app knows who is using it and they don't hold the right (never while it is still loading). */
export function lacksRight(me: TethrMe | null | undefined, right: TethrRight): boolean {
  return !!me && !me.rights[right];
}

/** "Only an admin can change Integrations." */
export function onlyLine(right: TethrRight, what: string): string {
  return `Only ${ADMIN_ONLY[right] ? "an admin" : "someone on the team"} can ${what}.`;
}

/** May the person looking act on this card? A card with no mark (an older server) is theirs. */
export function mayDecide(item: { decide?: TethrDecide | null }): boolean {
  return item.decide ? item.decide.can : true;
}

/** "Waiting on Alec Rivera", or null when the card is theirs to decide. */
export function waitingOnLine(item: { decide?: TethrDecide | null }): string | null {
  if (mayDecide(item)) return null;
  return `Waiting on ${item.decide?.waitingOn?.trim() || "an admin"}`;
}

type NeedsYouLists = Pick<TethrNeedsYou, "approvals" | "questions" | "connections" | "checklists">;

/** Everything that waits on a person, split into what waits on the one looking and what waits on someone else. */
export function splitNeedsYou(data: TethrNeedsYou): { mine: NeedsYouLists; theirs: NeedsYouLists } {
  const pick = (wanted: boolean): NeedsYouLists => ({
    approvals: data.approvals.filter((o) => mayDecide(o) === wanted),
    questions: data.questions.filter((q) => mayDecide(q) === wanted),
    connections: data.connections.filter((q) => mayDecide(q) === wanted),
    checklists: (data.checklists ?? []).filter((l) => mayDecide(l) === wanted),
  });
  return { mine: pick(true), theirs: pick(false) };
}

interface DecidedBy {
  memberId: string | null;
  name: string;
}

/** Who decided a card, from its record (meta.decidedBy); null on cards from before names were kept. */
export function decidedBy(output: { meta?: Record<string, unknown> | null }): DecidedBy | null {
  const raw = output.meta?.decidedBy as { memberId?: unknown; name?: unknown } | undefined;
  if (!raw || typeof raw.name !== "string" || !raw.name.trim()) return null;
  return { memberId: typeof raw.memberId === "string" ? raw.memberId : null, name: raw.name.trim() };
}

/** The name to show for whoever decided: null when it was the person looking (the card then says "You"). */
export function deciderName(output: { meta?: Record<string, unknown> | null }, viewerMemberId: string | null | undefined): string | null {
  const who = decidedBy(output);
  if (!who || !viewerMemberId || who.memberId === viewerMemberId) return null;
  return who.name;
}

/**
 * Who decided, as words for a record: the name tethr kept, an agent's own
 * automatic approval, a Slack approver. Never a raw sign-in id.
 */
export function deciderWords(output: { meta?: Record<string, unknown> | null }, reviewer: string | null | undefined): string {
  const fromSlack = /^(.{1,80}) \(Slack\)$/.test(reviewer ?? "");
  const who = decidedBy(output);
  if (who) return fromSlack ? `${who.name} (Slack)` : who.name;
  if (reviewer?.startsWith("auto:")) return `${reviewer.slice("auto:".length)} (automatic)`;
  return fromSlack ? reviewer! : "someone on the team";
}
