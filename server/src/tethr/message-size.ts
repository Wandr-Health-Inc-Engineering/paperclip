import type { Response } from "express";

// How much a person can send in one go (phase 34; security audit, low: the only
// limit used to be the 10 MB a request body may hold). One shared check, called
// in one line by each route that takes a person's words.

/** A chat message: the same size a waiting message may be edited to. */
export const CHAT_MESSAGE_MAX = 40_000;
/** A comment on a card, a note with a decision, or the words that go with an answer. */
export const CARD_NOTE_MAX = 4_000;

/** Null when the text fits, else the plain sentence to refuse it with ("That message is too long: …"). */
export function tooLongReason(text: unknown, max: number, what: string): string | null {
  const length = typeof text === "string" ? text.length : 0;
  if (length <= max) return null;
  return `That ${what} is too long: ${length.toLocaleString("en-US")} characters, and the most is ${max.toLocaleString("en-US")}. Shorten it, or attach the long part as a file.`;
}

/** Refuse a text that is too long (413, with the plain sentence). Returns true when it replied. */
export function refuseTooLong(res: Response, text: unknown, max: number, what: string): boolean {
  const reason = tooLongReason(text, max, what);
  if (!reason) return false;
  res.status(413).json({ error: reason });
  return true;
}
