import type { Request } from "express";
import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { authUsers, companyMemberships, instanceUserRoles, tethrMembers, tethrRouteRuns } from "@paperclipai/db";
import { oneLine } from "./goals.js";
import { rightsOf, type TeamRole, type Who } from "./rights.js";
import { injectionReason } from "./screen.js";

// Who is calling (phase 31). Core knows the user behind every request; this ties
// that user to a person on the team (tethr_members.user_id) and says what role
// they hold. On a single-user local install nobody signs in: the implicit user
// is the admin, exactly as before.
//
// A sign-in is tied to a person three ways: an admin places them (placeUser), a
// person added with an email signs in with that same email once core has verified
// it (linkByEmail), or never by a display name. An admin seat is not claimed by an
// email alone: an admin places another admin by hand.

export type MemberRow = typeof tethrMembers.$inferSelect;

/** Core's user id for the implicit user of a single-user local install. */
export const LOCAL_USER_ID = "local-board";

export class IdentityInputError extends Error {}

export interface Caller extends Who {
  kind: "person" | "agent";
  /** Core's user id, when a person is calling. */
  userId: string | null;
  /** Their row on the team; null for an agent, or a person not on the team yet. */
  member: MemberRow | null;
  /** The name to record: the team's name for them, else what core calls the sign-in. */
  name: string | null;
  /** The single user of a local install. */
  local: boolean;
  instanceAdmin: boolean;
}

/** Who decided something, for records: the person's row on the team and their name. */
export interface Decider {
  memberId: string | null;
  name: string;
}

export function deciderOf(caller: Caller): Decider | null {
  return caller.name ? { memberId: caller.memberId, name: caller.name } : null;
}

/** Who did it, for an activity log entry's details. */
export function actedBy(caller: Caller): { byMemberId?: string | null; byName?: string } {
  return caller.name ? { byMemberId: caller.memberId, byName: caller.name } : {};
}

const isUuid = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

/** The company's first admin: who a single-user local install is. */
export async function firstAdmin(db: Db, companyId: string): Promise<MemberRow | null> {
  const [row] = await db
    .select()
    .from(tethrMembers)
    .where(and(eq(tethrMembers.companyId, companyId), eq(tethrMembers.role, "admin"), eq(tethrMembers.status, "active")))
    .orderBy(asc(tethrMembers.createdAt))
    .limit(1);
  return row ?? null;
}

export async function memberById(db: Db, companyId: string, memberId: string | null | undefined): Promise<MemberRow | null> {
  if (!memberId || !isUuid(memberId)) return null;
  const [row] = await db.select().from(tethrMembers).where(and(eq(tethrMembers.companyId, companyId), eq(tethrMembers.id, memberId))).limit(1);
  return row ?? null;
}

async function linkedMember(db: Db, companyId: string, userId: string): Promise<MemberRow | null> {
  const [row] = await db
    .select()
    .from(tethrMembers)
    .where(and(eq(tethrMembers.companyId, companyId), eq(tethrMembers.userId, userId), eq(tethrMembers.status, "active")))
    .limit(1);
  return row ?? null;
}

/** The person behind a stored user id (a run's, a reviewer's): their linked row, or the first admin for the local user. */
export async function memberForUserId(db: Db, companyId: string, userId: string | null | undefined): Promise<MemberRow | null> {
  if (!userId) return null;
  return (await linkedMember(db, companyId, userId)) ?? (userId === LOCAL_USER_ID ? firstAdmin(db, companyId) : null);
}

/** Does this sign-in run the instance? */
async function runsInstance(db: Db, userId: string): Promise<boolean> {
  const [admin] = await db.select({ id: instanceUserRoles.id }).from(instanceUserRoles).where(and(eq(instanceUserRoles.userId, userId), eq(instanceUserRoles.role, "instance_admin"))).limit(1);
  return !!admin;
}

/** Core's read-only membership for a stored sign-in: the same cap `roleOf` puts on a request. */
async function readOnlyInCore(db: Db, companyId: string, userId: string | null): Promise<boolean> {
  if (!userId || userId === LOCAL_USER_ID) return false;
  const [membership] = await db
    .select({ role: companyMemberships.membershipRole })
    .from(companyMemberships)
    .where(and(eq(companyMemberships.companyId, companyId), eq(companyMemberships.principalType, "user"), eq(companyMemberships.principalId, userId), eq(companyMemberships.status, "active")))
    .limit(1);
  return membership?.role === "viewer" && !(await runsInstance(db, userId));
}

/**
 * What a person on the team may do when they act away from a request (from Slack,
 * through a stored decision, as the speaker of a chat turn): their role on the
 * team, capped at reading when core gave their sign-in read-only access.
 */
export async function whoIsMember(db: Db, companyId: string, member: MemberRow): Promise<Who> {
  if (member.status !== "active" || (await readOnlyInCore(db, companyId, member.userId))) return { role: "viewer", memberId: member.id };
  return { role: member.role === "admin" ? "admin" : "member", memberId: member.id };
}

/**
 * Is everyone on the team an admin (or is nobody on it yet)? Then whoever acts is
 * an admin: the single-user install, where a turn tethr starts and a stored
 * decision can only be the one person's.
 */
export async function everyoneIsAdmin(db: Db, companyId: string): Promise<boolean> {
  const [other] = await db
    .select({ id: tethrMembers.id })
    .from(tethrMembers)
    .where(and(eq(tethrMembers.companyId, companyId), ne(tethrMembers.role, "admin"), inArray(tethrMembers.status, ["active", "invited"])))
    .limit(1);
  return !other;
}

/**
 * What the person behind a stored sign-in may do here (a decision recorded away
 * from tethr's routes): someone on the team by their role, capped like a request;
 * a sign-in on nobody's row only as an admin when it runs the instance (the
 * single user of a local install before setup). null: nobody tethr knows.
 */
export async function whoIsUser(db: Db, companyId: string, userId: string): Promise<{ who: Who; member: MemberRow | null } | null> {
  const member = await memberForUserId(db, companyId, userId);
  if (member) return { who: await whoIsMember(db, companyId, member), member };
  return userId === LOCAL_USER_ID || (await runsInstance(db, userId)) ? { who: { role: "admin", memberId: null }, member: null } : null;
}

/** Does the person behind a stored sign-in hold an admin's rights here? */
export async function userIsAdmin(db: Db, companyId: string, userId: string | null | undefined): Promise<boolean> {
  return !!userId && (await whoIsUser(db, companyId, userId))?.who.role === "admin";
}

/**
 * Who a chat turn acts for (security audit 2026-11-13, A2): the person whose own
 * message started it, with what they may do. null when nobody is speaking (a turn
 * tethr started, or one that can't be found): tethr then acts on its own, and a
 * change only an admin may make waits for one.
 */
export async function speakerOfTurn(db: Db, companyId: string, runId: string | null | undefined): Promise<Who | null> {
  if (await everyoneIsAdmin(db, companyId)) return { role: "admin", memberId: null };
  if (!runId || !isUuid(runId)) return null;
  const [run] = await db
    .select({ sourceKey: tethrRouteRuns.sourceKey, memberId: tethrRouteRuns.requestedByMemberId, userId: tethrRouteRuns.requestedByUserId })
    .from(tethrRouteRuns)
    .where(and(eq(tethrRouteRuns.companyId, companyId), eq(tethrRouteRuns.id, runId)))
    .limit(1);
  // Only a person's own message has a speaker (the runner gives every other turn a source key).
  if (!run || run.sourceKey !== null) return null;
  const member = await memberById(db, companyId, run.memberId);
  if (member) return whoIsMember(db, companyId, member);
  return { role: (await userIsAdmin(db, companyId, run.userId)) ? "admin" : "viewer", memberId: null };
}

/** Names for stored sign-in ids, for what the app is shown: the person tied to it, the first admin for a local install's user, else null. */
export async function signInNames(db: Db, companyId: string): Promise<(userId: string) => string | null> {
  const rows = await db.select({ userId: tethrMembers.userId, name: tethrMembers.name }).from(tethrMembers).where(eq(tethrMembers.companyId, companyId));
  const byUser = new Map(rows.filter((r) => r.userId).map((r) => [r.userId!, r.name]));
  const local = (await firstAdmin(db, companyId))?.name ?? null;
  return (userId) => byUser.get(userId) ?? (userId === LOCAL_USER_ID ? local : null);
}

/** The active person with this Slack account. */
export async function memberForSlackId(db: Db, companyId: string, slackUserId: string | null | undefined): Promise<MemberRow | null> {
  if (!slackUserId) return null;
  const [row] = await db
    .select()
    .from(tethrMembers)
    .where(and(eq(tethrMembers.companyId, companyId), eq(tethrMembers.slackUserId, slackUserId), eq(tethrMembers.status, "active")))
    .orderBy(asc(tethrMembers.createdAt))
    .limit(1);
  return row ?? null;
}

/** The one unlinked person (active or invited) whose email is exactly this one; null when none or several. */
async function unlinkedByEmail(db: Db, companyId: string, email: string, field: "userId" | "slackUserId"): Promise<MemberRow | null> {
  const rows = await db
    .select()
    .from(tethrMembers)
    .where(
      and(
        eq(tethrMembers.companyId, companyId),
        sql`lower(${tethrMembers.email}) = ${email.trim().toLowerCase()}`,
        isNull(field === "userId" ? tethrMembers.userId : tethrMembers.slackUserId),
        inArray(tethrMembers.status, ["active", "invited"]),
      ),
    );
  return rows.length === 1 ? rows[0]! : null;
}

/**
 * A sign-in with access to the company and no person yet: tie it to the one
 * unlinked person with the same email. Only the email core holds for that user
 * counts, never a name, and only once core records it as verified (security
 * audit 2026-11-13, A6: anyone could sign up with a teammate's address). Never
 * an admin's seat unless the sign-in already runs the instance, which may also
 * take its own seat before its email is verified (it holds every right anyway).
 */
async function linkByEmail(db: Db, companyId: string, userId: string, instanceAdmin: boolean): Promise<MemberRow | null> {
  const [user] = await db.select({ email: authUsers.email, verified: authUsers.emailVerified }).from(authUsers).where(eq(authUsers.id, userId)).limit(1);
  if (!user?.email?.trim() || !(user.verified || instanceAdmin)) return null;
  const person = await unlinkedByEmail(db, companyId, user.email, "userId");
  if (!person || (person.role === "admin" && !instanceAdmin)) return null;
  const [linked] = await db
    .update(tethrMembers)
    .set({ userId, status: "active", updatedAt: new Date() })
    .where(and(eq(tethrMembers.id, person.id), isNull(tethrMembers.userId)))
    .returning();
  return linked ?? null;
}

type Actor = Request["actor"];

const isLocal = (actor: Actor) => actor.type === "board" && actor.source === "local_implicit";
const isInstanceAdmin = (actor: Actor) => actor.type === "board" && (isLocal(actor) || actor.isInstanceAdmin === true);

function hasCompanyAccess(actor: Actor, companyId: string): boolean {
  return isLocal(actor) || (actor.companyIds ?? []).includes(companyId);
}

/** Core's read-only membership for this company. */
function isCoreViewer(actor: Actor, companyId: string): boolean {
  if (isInstanceAdmin(actor)) return false;
  const membership = (actor.memberships ?? []).find((m) => m.companyId === companyId);
  return membership?.membershipRole === "viewer";
}

/** The active person on the team behind this request, or null. */
export async function currentMember(req: Request, db: Db, companyId: string): Promise<MemberRow | null> {
  const actor = req.actor;
  if (actor.type !== "board") return null;
  if (isLocal(actor)) return firstAdmin(db, companyId);
  if (!actor.userId || !hasCompanyAccess(actor, companyId)) return null;
  return (await linkedMember(db, companyId, actor.userId)) ?? (await linkByEmail(db, companyId, actor.userId, isInstanceAdmin(actor)));
}

function roleOf(actor: Actor, companyId: string, member: MemberRow | null): TeamRole {
  if (isLocal(actor)) return "admin";
  if (isCoreViewer(actor, companyId)) return "viewer";
  if (isInstanceAdmin(actor)) return "admin";
  if (!member) return "viewer";
  return member.role === "admin" ? "admin" : "member";
}

const callers = new WeakMap<Request, Map<string, Promise<Caller>>>();

async function resolveCaller(req: Request, db: Db, companyId: string): Promise<Caller> {
  const actor = req.actor;
  if (actor.type !== "board") {
    return { kind: "agent", userId: null, member: null, memberId: null, name: null, role: "viewer", local: false, instanceAdmin: false };
  }
  const member = await currentMember(req, db, companyId);
  return {
    kind: "person",
    userId: actor.userId ?? null,
    member,
    memberId: member?.id ?? null,
    name: member?.name ?? (isLocal(actor) ? null : actor.userName?.trim() || null),
    role: roleOf(actor, companyId, member),
    local: isLocal(actor),
    instanceAdmin: isInstanceAdmin(actor),
  };
}

/** Who is calling and what role they hold, worked out once per request. */
export function callerOf(req: Request, db: Db, companyId: string): Promise<Caller> {
  const perRequest = callers.get(req) ?? new Map<string, Promise<Caller>>();
  callers.set(req, perRequest);
  const known = perRequest.get(companyId) ?? resolveCaller(req, db, companyId);
  perRequest.set(companyId, known);
  return known;
}

/** What the app is told about the person using it (GET /tethr/:companyId/me). */
export function meView(caller: Caller) {
  const m = caller.member;
  return {
    member: m ? { id: m.id, name: m.name, title: m.title, position: m.position, role: m.role, email: m.email, slackLinked: !!m.slackUserId } : null,
    role: caller.role,
    onTeam: !!m || caller.local,
    local: caller.local,
    instanceAdmin: caller.instanceAdmin,
    name: caller.name,
    rights: rightsOf(caller),
  };
}

// ---- Sign-ins that aren't on the team yet -----------------------------------------

export interface UnplacedUser {
  userId: string;
  name: string;
  email: string;
  /** Core gave them read-only access. */
  viewer: boolean;
}

/** People who can sign in to this company and aren't tied to anyone on the team. */
export async function unplacedUsers(db: Db, companyId: string): Promise<UnplacedUser[]> {
  const rows = await db
    .select({ userId: authUsers.id, name: authUsers.name, email: authUsers.email, membershipRole: companyMemberships.membershipRole })
    .from(companyMemberships)
    .innerJoin(authUsers, eq(authUsers.id, companyMemberships.principalId))
    .where(and(eq(companyMemberships.companyId, companyId), eq(companyMemberships.principalType, "user"), eq(companyMemberships.status, "active")))
    .orderBy(asc(authUsers.name));
  const placed = new Set(
    (await db.select({ userId: tethrMembers.userId }).from(tethrMembers).where(eq(tethrMembers.companyId, companyId))).map((m) => m.userId).filter(Boolean),
  );
  return rows.filter((r) => !placed.has(r.userId)).map((r) => ({ userId: r.userId, name: r.name, email: r.email, viewer: r.membershipRole === "viewer" }));
}

/** Can this sign-in open the company at all (an active membership, or it runs the instance)? */
async function canSignInTo(db: Db, companyId: string, userId: string): Promise<boolean> {
  const [membership] = await db
    .select({ id: companyMemberships.id })
    .from(companyMemberships)
    .where(and(eq(companyMemberships.companyId, companyId), eq(companyMemberships.principalType, "user"), eq(companyMemberships.principalId, userId), eq(companyMemberships.status, "active")))
    .limit(1);
  return !!membership || runsInstance(db, userId);
}

/** An admin ties a sign-in to a person on the team. One sign-in, one person. */
export async function placeUser(db: Db, companyId: string, memberId: string, userId: unknown): Promise<MemberRow> {
  const id = typeof userId === "string" ? userId.trim() : "";
  if (!id || id === LOCAL_USER_ID) throw new IdentityInputError("Pick a sign-in to link.");
  const person = await memberById(db, companyId, memberId);
  if (!person) throw new IdentityInputError("That person isn't on the team any more.");
  if (!(await canSignInTo(db, companyId, id))) throw new IdentityInputError("That sign-in has no access to this company yet. Invite them first.");
  if (person.userId && person.userId !== id) throw new IdentityInputError(`${person.name} already has a sign-in linked. Unlink it first.`);
  const [taken] = await db.select({ name: tethrMembers.name }).from(tethrMembers).where(and(eq(tethrMembers.companyId, companyId), eq(tethrMembers.userId, id))).limit(1);
  if (taken && person.userId !== id) throw new IdentityInputError(`That sign-in is already linked to ${taken.name}.`);
  const [row] = await db.update(tethrMembers).set({ userId: id, status: "active", updatedAt: new Date() }).where(eq(tethrMembers.id, person.id)).returning();
  return row!;
}

/** Take a sign-in off a person: they stay on the team, and that sign-in only reads until it's placed again. */
export async function unlinkUser(db: Db, companyId: string, memberId: string): Promise<MemberRow> {
  const person = await memberById(db, companyId, memberId);
  if (!person) throw new IdentityInputError("That person isn't on the team any more.");
  const [row] = await db.update(tethrMembers).set({ userId: null, updatedAt: new Date() }).where(eq(tethrMembers.id, person.id)).returning();
  return row!;
}

/**
 * A Slack account nobody is linked to: tie it to the one person whose email
 * Slack says is that account's. Slack checks its own emails, so this needs no
 * tap; an admin's seat still does (the "That's me" flow in setup).
 */
export async function linkSlackByEmail(db: Db, companyId: string, slackUserId: string, slackEmail: string | null): Promise<MemberRow | null> {
  if (!slackEmail?.trim()) return null;
  const person = await unlinkedByEmail(db, companyId, slackEmail, "slackUserId");
  if (!person || person.status !== "active" || person.role === "admin") return null;
  const [linked] = await db
    .update(tethrMembers)
    .set({ slackUserId, updatedAt: new Date() })
    .where(and(eq(tethrMembers.id, person.id), isNull(tethrMembers.slackUserId)))
    .returning();
  return linked ?? null;
}

// ---- Who a turn is from ----------------------------------------------------------

const NAME_CHARS = /[^\p{L}\p{N} .'&/-]/gu;
const UNNAMED = "someone on the team";

/** A name or title from the team list, safe to put in front of a message: one line, plain characters, never an instruction. */
function plainLabel(raw: string | null | undefined, max: number): string {
  const typed = oneLine(raw ?? "", max);
  const text = typed.replace(NAME_CHARS, " ").replace(/\s+/g, " ").trim();
  // Checked as typed and as shown: stripping the punctuation must not be what makes it pass.
  return text && !injectionReason(typed) && !injectionReason(text) ? text : "";
}

/** A person's name as tethr puts it beside their words (screened like fromLine): "someone on the team" when there is none to show. */
export function speakerName(person: { name: string } | null | undefined): string {
  return plainLabel(person?.name, 60) || UNNAMED;
}

/** "[From <name>, <title>]": the line tethr puts before a person's words. */
export function fromLine(person: { name: string; title?: string | null }): string {
  const name = speakerName(person);
  const title = plainLabel(person.title, 40);
  return `[From ${name}${title ? `, ${title}` : ""}]`;
}
