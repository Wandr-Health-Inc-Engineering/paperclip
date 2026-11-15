// Security audit 2026-11-13 (A5): a bare "approve" in Slack decided the newest card
// in the conversation, whichever it was. Every Slack approval prompt now carries a
// short code for its card, and a reply decides a card only by naming that code
// ("approve 4821"). A bare word still decides, in a classic thread, an ordinary
// card made there; never one that changes the team or spends money (slack.ts
// bareWordDecides). Pure: no imports, so the gate's DM text can use it too.

/** The short code a Slack approval prompt shows for one card. */
export function slackCardCode(outputId: string): string {
  return String(parseInt(outputId.replace(/[^0-9a-f]/gi, "").slice(0, 8) || "0", 16) % 10_000).padStart(4, "0");
}

/** The card code a decision reply names ("approve 4821"), if any. */
export function slackDecisionCode(text: string): string | null {
  return /(?:^|\s)(\d{4})(?=\s|[.!]?$)/.exec((text ?? "").trim())?.[1] ?? null;
}

/** "reply *approve 4821* or *reject 4821*": how a prompt says to decide its card from Slack. */
export function slackDecisionWords(outputId: string): string {
  const code = slackCardCode(outputId);
  return `reply *approve ${code}* or *reject ${code}*`;
}
