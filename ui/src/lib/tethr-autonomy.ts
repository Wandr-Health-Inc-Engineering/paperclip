import type { TethrConnectorActivity, TethrConnectorAutonomy } from "@/api/tethr";

// Pure wording for a connector's autonomy panel (settings/ConnectorAutonomy.tsx).

const money = (n: number, currency = "USD") => {
  const text = Math.round(n).toLocaleString("en-US");
  return currency === "USD" ? `$${text}` : `${text} ${currency}`;
};

/** One line for the closed panel: "Changes run on their own · spending asks · deletes ask". */
export function autonomySummary(kinds: Array<"spend" | "outside" | "deletes">, a: TethrConnectorAutonomy): string {
  const parts: string[] = ["Changes run on their own"];
  if (kinds.includes("spend")) {
    parts.push(a.spend.mode === "auto" && a.spend.monthlyCapUsd !== null ? `spending on its own up to ${money(a.spend.monthlyCapUsd)}/mo` : "spending asks");
  }
  if (kinds.includes("outside")) parts.push(a.outside === "auto" ? "outside people on their own" : "outside people ask");
  if (kinds.includes("deletes")) parts.push(a.deletes === "auto" ? "deletes on their own" : "deletes ask");
  return parts.join(" · ");
}

/** Why a typed approved budget can't be saved, or null. */
export function capProblem(cap: number | null): string | null {
  if (cap === null) return null;
  if (!Number.isFinite(cap) || cap < 1) return "An approved budget is at least $1 a month.";
  if (cap > 1_000_000) return "That's above the most tethr can be set to.";
  return null;
}

/** What the account plans, or what tethr committed, as a sentence. */
function standing(activity: TethrConnectorActivity): string {
  if (activity.planned) return `The account is planned at ${money(activity.planned.amount, activity.planned.currency)} a month.`;
  if (activity.plannedError) return `tethr couldn't read the account (${activity.plannedError}).`;
  return `Spent through tethr this month: ${money(activity.spentThisMonth)}.`;
}

/** Where spending stands against the approved budget, in a line. */
export function spendLine(activity: TethrConnectorActivity): string {
  if (activity.cap === null) return `No approved budget. ${standing(activity)}`;
  const setBy = activity.capSetBy ? `, set by ${activity.capSetBy.by}` : "";
  return `Approved budget: ${money(activity.cap, activity.planned?.currency)} a month${setBy}. ${standing(activity)}`;
}

/** Beside the approved budget's field while none is set: what the account plans anyway. Null once one is set. */
export function noBudgetNote(activity: TethrConnectorActivity | undefined): string | null {
  return activity && activity.cap === null ? spendLine(activity) : null;
}

/** Who owns a connection, in a line, or null when nobody does. */
export function ownerLine(label: string, owner: { tag: string; explicit: boolean } | null): string | null {
  if (!owner) return null;
  const how = owner.explicit ? `${owner.tag} owns ${label}` : `${owner.tag} runs ${label}: it's the only agent that can change it`;
  return `${how}. A change there by tethr or another agent asks first.`;
}
