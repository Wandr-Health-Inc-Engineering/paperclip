// Pure wording for the Memory page (phase 30): a note that may be out of date,
// and a retired note that a newer one replaced. The server decides both; this
// only says them the way a person would read them.

export interface MarkedNote {
  savedBy: string;
  staleSince?: string | null;
  staleReason?: string | null;
  replacedBy?: string | null;
  replacedAt?: string | null;
  replacedReason?: string | null;
}

const day = (iso: string): string => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** Who saved or replaced a note, as a person reads it. */
export function noteAuthor(savedBy: string): string {
  return savedBy === "Memory page" ? "a person" : savedBy;
}

/** "May be out of date since Nov 11: @paid-ads saved a newer note with a different figure", or null when it isn't marked. */
export function staleLine(note: MarkedNote): string | null {
  if (!note.staleSince) return null;
  return `May be out of date since ${day(note.staleSince)}: ${note.staleReason ?? "something newer was recorded"}`;
}

/** "Replaced by @paid-ads on Nov 11: a person said so in that chat", or null for a note that was only retired. */
export function replacedLine(note: MarkedNote): string | null {
  if (!note.replacedBy) return null;
  const when = note.replacedAt ? ` on ${day(note.replacedAt)}` : "";
  return `Replaced by ${noteAuthor(note.replacedBy)}${when}${note.replacedReason ? `: ${note.replacedReason}` : ""}`;
}
