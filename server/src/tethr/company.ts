import { and, asc, count, eq } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { companies, tethrMembers } from "@paperclipai/db";
import { goalsService, oneLine } from "./goals.js";
import { companyGoalTitle, TETHR_MISSION } from "./mission.js";
import { POSITIONS, positionOf } from "./positions.js";

// The company behind a tethr workspace (phase 21): its name, what it sells, and
// the team (an admin now; invited members later). tethr is built to be sold, so
// none of this is hard-coded: the chat reads it every turn (companyContextText →
// the workspace CLAUDE.md) and the setup's first step writes it.

export type MemberRow = typeof tethrMembers.$inferSelect;

export interface CompanyProfile {
  id: string;
  name: string;
  /** What the company sells, in a line (core companies.description). */
  sells: string;
  prefix: string;
  mission: string;
  admin: MemberRow | null;
  members: MemberRow[];
}

export class CompanyInputError extends Error {}

export const SLACK_ID = /^[UW][A-Z0-9]{6,20}$/;
const SLACK_ID_HELP = "A Slack member ID looks like U0123ABCD (Profile → ⋯ → Copy member ID).";
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface CompanyStepInput {
  companyName?: unknown;
  sells?: unknown;
  adminName?: unknown;
  adminEmail?: unknown;
  position?: unknown;
  positionTitle?: unknown;
  slackUserId?: unknown;
}

interface AdminFields {
  name: string;
  email: string | null;
  position: string;
  title: string;
  slackUserId: string | null;
}

/** Check and tidy setup step 1's form. Throws CompanyInputError with a plain message. */
export function parseCompanyStep(input: CompanyStepInput): { companyName: string; sells: string; admin: AdminFields } {
  const companyName = oneLine(input.companyName, 80);
  if (!companyName) throw new CompanyInputError("Give the company a name.");
  const name = oneLine(input.adminName, 80);
  if (!name) throw new CompanyInputError("Add your name.");
  const email = oneLine(input.adminEmail, 160).toLowerCase();
  if (email && !EMAIL.test(email)) throw new CompanyInputError("That email doesn't look right.");
  const position = typeof input.position === "string" && POSITIONS.some((p) => p.key === input.position) ? input.position : null;
  if (!position) throw new CompanyInputError("Pick your position.");
  const customTitle = oneLine(input.positionTitle, 60);
  if (position === "other" && !customTitle) throw new CompanyInputError("Say what your position is.");
  const slackUserId = oneLine(input.slackUserId, 24).toUpperCase();
  if (slackUserId && !SLACK_ID.test(slackUserId)) throw new CompanyInputError(SLACK_ID_HELP);
  return {
    companyName,
    sells: oneLine(input.sells, 240),
    admin: { name, email: email || null, position, title: customTitle || positionOf(position).title, slackUserId: slackUserId || null },
  };
}

/** The most people a company's leadership holds. */
export const PEOPLE_MAX = 25;

export interface PersonInput {
  name?: unknown;
  email?: unknown;
  position?: unknown;
  positionTitle?: unknown;
  slackUserId?: unknown;
  role?: unknown;
}

/** Check one person for the Team page's people editor. Throws CompanyInputError with a plain message. */
export function parsePerson(input: PersonInput): AdminFields & { role: "admin" | "member" } {
  const name = oneLine(input.name, 80);
  if (!name) throw new CompanyInputError("Add their name.");
  const email = oneLine(input.email, 160).toLowerCase();
  if (email && !EMAIL.test(email)) throw new CompanyInputError("That email doesn't look right.");
  const position = typeof input.position === "string" && POSITIONS.some((p) => p.key === input.position) ? input.position : null;
  if (!position) throw new CompanyInputError("Pick their position.");
  const customTitle = oneLine(input.positionTitle, 60);
  if (position === "other" && !customTitle) throw new CompanyInputError("Say what their position is.");
  const slackUserId = oneLine(input.slackUserId, 24).toUpperCase();
  if (slackUserId && !SLACK_ID.test(slackUserId)) throw new CompanyInputError(SLACK_ID_HELP);
  return {
    name,
    email: email || null,
    position,
    title: customTitle || positionOf(position).title,
    slackUserId: slackUserId || null,
    role: input.role === "admin" ? "admin" : "member",
  };
}

export function companyProfileService(db: Db) {
  async function get(companyId: string): Promise<CompanyProfile | null> {
    const [company] = await db.select().from(companies).where(eq(companies.id, companyId));
    if (!company) return null;
    const members = await db
      .select()
      .from(tethrMembers)
      .where(eq(tethrMembers.companyId, companyId))
      .orderBy(asc(tethrMembers.createdAt));
    return {
      id: company.id,
      name: company.name,
      sells: company.description ?? "",
      prefix: company.issuePrefix,
      mission: TETHR_MISSION,
      admin: members.find((m) => m.role === "admin") ?? null,
      members,
    };
  }

  async function personRow(companyId: string, id: string): Promise<MemberRow> {
    const [row] = /^[0-9a-f-]{36}$/i.test(id)
      ? await db.select().from(tethrMembers).where(and(eq(tethrMembers.companyId, companyId), eq(tethrMembers.id, id))).limit(1)
      : [];
    if (!row) throw new CompanyInputError("That person isn't on the team any more.");
    return row;
  }

  async function adminCount(companyId: string): Promise<number> {
    const [{ n }] = await db
      .select({ n: count() })
      .from(tethrMembers)
      .where(and(eq(tethrMembers.companyId, companyId), eq(tethrMembers.role, "admin"), eq(tethrMembers.status, "active")));
    return Number(n);
  }

  async function saveAdmin(companyId: string, admin: AdminFields, now: Date): Promise<void> {
    const [existing] = await db
      .select({ id: tethrMembers.id })
      .from(tethrMembers)
      .where(and(eq(tethrMembers.companyId, companyId), eq(tethrMembers.role, "admin")))
      .orderBy(asc(tethrMembers.createdAt))
      .limit(1);
    const fields = { ...admin, status: "active", updatedAt: now };
    if (existing) await db.update(tethrMembers).set(fields).where(eq(tethrMembers.id, existing.id));
    else await db.insert(tethrMembers).values({ companyId, role: "admin", ...fields });
  }

  return {
    get,

    /** Setup step 1: the company, and you as its admin. Returns the new profile. */
    async saveCompanyStep(companyId: string, input: CompanyStepInput): Promise<CompanyProfile> {
      const step = parseCompanyStep(input);
      const now = new Date();
      await db.update(companies).set({ name: step.companyName, description: step.sells || null, updatedAt: now }).where(eq(companies.id, companyId));
      await saveAdmin(companyId, step.admin, now);
      // The root goal everything hangs under follows the company's name; the mission is built in.
      await goalsService(db).saveGoal(companyId, { level: "company", title: companyGoalTitle(step.companyName), description: TETHR_MISSION });
      return (await get(companyId))!;
    },

    /** Link the admin's Slack member ID by itself (Setup → Connections). With it, a
     * Slack message from that person reaches the same tethr as the app. */
    async setAdminSlackId(companyId: string, raw: unknown, adminId: string | null = null): Promise<CompanyProfile> {
      const slackUserId = oneLine(raw, 24).toUpperCase();
      if (!SLACK_ID.test(slackUserId)) throw new CompanyInputError(SLACK_ID_HELP);
      // The admin who is linking their own account; with nobody named, the first admin.
      const [admin] = await db
        .select({ id: tethrMembers.id })
        .from(tethrMembers)
        .where(and(eq(tethrMembers.companyId, companyId), eq(tethrMembers.role, "admin"), ...(adminId ? [eq(tethrMembers.id, adminId)] : [])))
        .orderBy(asc(tethrMembers.createdAt))
        .limit(1);
      if (!admin) throw new CompanyInputError("Add yourself in Setup → Your company first.");
      await db.update(tethrMembers).set({ slackUserId, updatedAt: new Date() }).where(eq(tethrMembers.id, admin.id));
      return (await get(companyId))!;
    },

    /** Add someone to the leadership (the Team page). */
    async addPerson(companyId: string, input: PersonInput): Promise<MemberRow> {
      const person = parsePerson(input);
      const [{ n }] = await db.select({ n: count() }).from(tethrMembers).where(eq(tethrMembers.companyId, companyId));
      if (Number(n) >= PEOPLE_MAX) throw new CompanyInputError(`The leadership holds at most ${PEOPLE_MAX} people.`);
      const [row] = await db.insert(tethrMembers).values({ companyId, ...person, status: "active" }).returning();
      return row!;
    },

    /** Change someone: only the fields given; there's always at least one admin. */
    async updatePerson(companyId: string, id: string, input: PersonInput): Promise<MemberRow> {
      const current = await personRow(companyId, id);
      const merged: PersonInput = {
        name: current.name,
        email: current.email,
        position: current.position,
        positionTitle: current.position === "other" ? current.title : undefined,
        slackUserId: current.slackUserId,
        role: current.role,
        ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)),
      };
      const person = parsePerson(merged);
      if (current.role === "admin" && person.role !== "admin" && (await adminCount(companyId)) <= 1) {
        throw new CompanyInputError("Someone has to stay an admin: make another person an admin first.");
      }
      const [row] = await db.update(tethrMembers).set({ ...person, updatedAt: new Date() }).where(eq(tethrMembers.id, current.id)).returning();
      return row!;
    },

    /** Take someone off the leadership. Their agents answer to whoever fits their job next (people.ts). */
    async removePerson(companyId: string, id: string): Promise<MemberRow> {
      const current = await personRow(companyId, id);
      if (current.role === "admin" && (await adminCount(companyId)) <= 1) {
        throw new CompanyInputError("tethr needs an admin: make someone else an admin before removing them.");
      }
      await db.delete(tethrMembers).where(eq(tethrMembers.id, current.id));
      return current;
    },

    /** Slack member ids of the company's admins (they may approve from Slack). */
    async adminSlackIds(companyId: string): Promise<Array<{ slackId: string; name: string }>> {
      const rows = await db
        .select({ slackUserId: tethrMembers.slackUserId, name: tethrMembers.name })
        .from(tethrMembers)
        .where(and(eq(tethrMembers.companyId, companyId), eq(tethrMembers.role, "admin")));
      return rows.filter((r) => r.slackUserId).map((r) => ({ slackId: r.slackUserId!, name: r.name }));
    },
  };
}

/** A person's first name, for a brief that speaks about them. */
export function firstNameOf(name: string | null | undefined): string | null {
  const trimmed = name?.trim();
  return trimmed ? trimmed.split(/\s+/)[0]! : null;
}

/** The first name the chat and the approval cards use for the admin. */
export function adminFirstName(profile: CompanyProfile | null): string | null {
  return firstNameOf(profile?.admin?.name);
}

/** "## The company" and "## Your team" for the chat's CLAUDE.md, every turn. */
export function companyContextText(profile: CompanyProfile | null): string {
  if (!profile || !profile.admin) {
    return [
      "## The company",
      `- What tethr is for: ${TETHR_MISSION}`,
      "- The company profile isn't set up yet. If someone asks for plans or priorities, suggest finishing tethr's setup first (Set up tethr).",
    ].join("\n");
  }
  const lines = [
    "## The company",
    `- Name: ${oneLine(profile.name, 80)}`,
    ...(profile.sells ? [`- What it sells: ${oneLine(profile.sells, 240)}`] : []),
    `- What tethr is for: ${TETHR_MISSION}`,
    "",
    "## Your team",
  ];
  for (const m of profile.members.filter((x) => x.status === "active")) {
    const focus = positionOf(m.position).focus;
    lines.push(`- ${oneLine(m.name, 80)}: ${oneLine(m.title, 60)}${m.role === "admin" ? " (admin)" : ""}. Help them through ${focus}.`);
  }
  // Who each message is from is said by the message itself (identity.ts fromLine; explained in "Talking with the team").
  lines.push("Help each person through their position's focus, and keep the team small: do the work, don't add busywork.");
  return lines.join("\n");
}
