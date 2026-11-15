// What each person may do in tethr (phase 31), in one small map. Pure: every
// function takes who is asking and the thing, and answers yes or no. The routes
// (routes/tethr-people.ts requireRight) and Slack ask here; nothing else decides.
//
// Roles: an admin does everything. A member uses the chat, works with files and
// goals, and decides what belongs to them: their own agents' cards and settings,
// and questions asked in their own turns. A viewer (core's read-only membership,
// or a sign-in that isn't on the team yet) only reads.

export type TeamRole = "admin" | "member" | "viewer";

export interface Who {
  role: TeamRole;
  /** Their row on the team (tethr_members.id), when they have one. */
  memberId: string | null;
}

const ADMIN: readonly TeamRole[] = ["admin"];
const ON_THE_TEAM: readonly TeamRole[] = ["admin", "member"];

/** Each right: who holds it, and how a refusal finishes "Only … can …". */
export const RIGHTS = {
  people: { roles: ADMIN, what: "add, change or remove people" },
  slackLink: { roles: ADMIN, what: "link a Slack account to a person" },
  integrations: { roles: ADMIN, what: "change Integrations" },
  setup: { roles: ADMIN, what: "change tethr's setup" },
  pause: { roles: ADMIN, what: "pause or resume the agents" },
  memory: { roles: ADMIN, what: "tidy or remove memory" },
  learning: { roles: ADMIN, what: "change learning settings" },
  team: { roles: ADMIN, what: "change the team" },
  work: { roles: ON_THE_TEAM, what: "do that" },
} as const satisfies Record<string, { roles: readonly TeamRole[]; what: string }>;

export type Right = keyof typeof RIGHTS;
export const RIGHT_KEYS = Object.keys(RIGHTS) as Right[];

export function can(who: Who, right: Right): boolean {
  return (RIGHTS[right].roles as readonly TeamRole[]).includes(who.role);
}

/** "Only an admin can change Integrations." */
export function refusalFor(right: Right, what: string = RIGHTS[right].what): string {
  return `Only ${RIGHTS[right].roles === ADMIN ? "an admin" : "someone on the team"} can ${what}.`;
}

/** Every right as yes or no, for the app (GET /tethr/:companyId/me). */
export function rightsOf(who: Who): Record<Right, boolean> {
  return Object.fromEntries(RIGHT_KEYS.map((right) => [right, can(who, right)])) as Record<Right, boolean>;
}

const isAdmin = (who: Who) => who.role === "admin";
const onTheTeam = (who: Who) => who.role === "admin" || who.role === "member";
const isPerson = (who: Who, memberId: string | null) => !!memberId && who.memberId === memberId;

/** An agent's settings and pausing: an admin, or the person it answers to. */
export function canChangeAgent(who: Who, agent: { ownerMemberId: string | null }): boolean {
  return isAdmin(who) || (onTheTeam(who) && isPerson(who, agent.ownerMemberId));
}

/** Cards that change who is on the team, what it may spend or what it knows: an admin's call. */
export const ADMIN_CARD_KINDS: ReadonlySet<string> = new Set(["team_agent", "team_change", "agent_proposal", "org_change", "budget_change", "skill_change", "memory_change"]);
/** Cards about an agent's own work (a task someone else asked it for): its person's call, else an admin's. Never the asker's. */
export const AGENT_PERSON_CARD_KINDS: ReadonlySet<string> = new Set(["team_task"]);
/** Cards that reach outside the company, remove something, or touch anything medical. */
export const OUTWARD_SENSITIVITIES: ReadonlySet<string> = new Set(["public", "external", "destructive", "medical"]);

export interface CardFacts {
  kind: string;
  sensitivity: string;
  /** The person the asking agent answers to; null for tethr's own cards. */
  ownerMemberId: string | null;
  /** The person whose message the card came from, when a person's turn made it. */
  askedByMemberId: string | null;
  /** A money card: true only when the amount was read and sits inside the connection's approved budget. */
  withinBudget: boolean | null;
}

/** Who, besides an admin, may decide a card. */
export type CardDeciders = "admin" | "owner" | "owner_or_asker";

export function cardDeciders(card: CardFacts): CardDeciders {
  if (AGENT_PERSON_CARD_KINDS.has(card.kind)) return card.ownerMemberId ? "owner" : "admin";
  if (ADMIN_CARD_KINDS.has(card.kind) || card.sensitivity === "org") return "admin";
  // Money: the agent's person, only inside the approved budget. An amount that can't be read is an admin's.
  if (card.sensitivity === "spend") return card.ownerMemberId && card.withinBudget === true ? "owner" : "admin";
  if (OUTWARD_SENSITIVITIES.has(card.sensitivity)) return card.ownerMemberId ? "owner" : "admin";
  return "owner_or_asker";
}

/** Who a card is put to besides the admins: the agent's person, else (an ordinary card) whoever asked. Null: the admins alone. */
export function cardPerson(card: CardFacts): string | null {
  const deciders = cardDeciders(card);
  if (deciders === "admin") return null;
  return card.ownerMemberId ?? (deciders === "owner_or_asker" ? card.askedByMemberId : null);
}

/** Approve, reject or comment on a card. */
export function canDecideCard(who: Who, card: CardFacts): boolean {
  if (isAdmin(who)) return true;
  if (!onTheTeam(who)) return false;
  const deciders = cardDeciders(card);
  if (deciders === "admin") return false;
  if (isPerson(who, card.ownerMemberId)) return true;
  return deciders === "owner_or_asker" && isPerson(who, card.askedByMemberId);
}

export interface AskFacts {
  /** The person the asking agent answers to; null when tethr asked. */
  ownerMemberId: string | null;
  /** The person whose turn the question or checklist came from. */
  askedByMemberId: string | null;
}

/** Who a question or a checklist is put to: the asking agent's person, else whoever's turn asked. Null: the admins. */
export function askPerson(ask: AskFacts): string | null {
  return ask.ownerMemberId ?? ask.askedByMemberId;
}

/**
 * Is this one the person's own to look after (phase 33's "yours")? For a member
 * that is what they may decide. An admin may decide everything, so theirs is
 * what is put to them by name and what is put to the admins as a group.
 */
export function isYours(who: Who, mayDecide: boolean, person: string | null, firstAdminId: string | null): boolean {
  if (!mayDecide) return false;
  if (!isAdmin(who)) return true;
  if (person === null) return true;
  // An admin with no row on the team stands in for the first admin.
  return who.memberId ? who.memberId === person : person === firstAdminId;
}

/** Answer a question or tick a checklist: an admin, the asking agent's person, or the person it was put to. */
export function canAnswer(who: Who, ask: AskFacts): boolean {
  return isAdmin(who) || (onTheTeam(who) && (isPerson(who, ask.ownerMemberId) || isPerson(who, ask.askedByMemberId)));
}

/** A message still waiting its turn: only the one who sent it (phase 33: an admin gets no say in another person's words). */
export function canChangeMessage(who: Who, message: { fromMemberId: string | null }): boolean {
  return onTheTeam(who) && isPerson(who, message.fromMemberId);
}

/** Run a message again after it stopped on a limit: the one who sent it, or an admin (in a chat they can open). */
export function canRunAgain(who: Who, message: { fromMemberId: string | null }): boolean {
  return isAdmin(who) || canChangeMessage(who, message);
}
