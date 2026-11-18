// Phase 35: small wording helpers for what tethr writes into Slack. Pure.
//
// A title can hold a link. Slack turns a bare address into a link by itself, and
// a "*" right after it is taken into the address, so "*Opening https://x.com/a*"
// came out as a broken link. Titles are therefore never put between * markers:
// only tethr's own fixed words are bold.

/** Someone's words as one line of a Slack message: no line breaks, at most `max` characters. Never bold it. */
export function slackLine(text: string | null | undefined, max = 160): string {
  const one = (text ?? "").replace(/\s+/g, " ").trim();
  if (one.length <= max) return one;
  const cut = one.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Money as people write it: "$1,200", "$40.50". */
export function dollars(amount: number): string {
  return `$${amount.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 })}`;
}

/** tethr's public address, without a trailing slash, or null when it has none. */
export function publicBase(): string | null {
  const base = (process.env.PAPERCLIP_PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
  return base || null;
}

/** A link into tethr ("<https://…/queue|Open Needs you>"), or null when tethr has no public address. */
export function tethrLink(href: string, label: string): string | null {
  const base = publicBase();
  return base ? `<${base}${href.startsWith("/") ? href : `/${href}`}|${label}>` : null;
}

/** "a, b and c". */
export function listWords(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** "1 approval", "2 questions". */
export function countWords(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
