import { and, asc, eq } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrMembers } from "@paperclipai/db";
import { LOCAL_USER_ID } from "../identity.js";

// Who made a change, for the change feed: an agent by its tag, tethr itself, or
// a person by name. A person is named by the caller's own name when the caller
// knows it, else from the sign-in tied to them (phase 31, identity.ts); the
// single user of a local install is the first admin. A sign-in tied to nobody
// is "a person on the team": never a guess at who it might be (Q8, 2026-11-13).

export type ChangeActorKind = "agent" | "person" | "tethr";

export interface ChangeBy {
  kind: ChangeActorKind;
  /** An agent's tag, "tethr", or a person's name. */
  name: string;
}

export const TETHR: ChangeBy = { kind: "tethr", name: "tethr" };
export const UNNAMED_PERSON = "a person on the team";

/** An agent's tag as an actor: @tethr is tethr itself. */
export function byTag(tag: string | null | undefined): ChangeBy {
  return !tag || tag === "@tethr" ? TETHR : { kind: "agent", name: tag };
}

/** The person behind a login or a reviewer string ("local-board", "Sam (Slack)"); `name` when the caller already knows it. */
export async function personBy(db: Db, companyId: string, userId: string | null | undefined, name?: string | null): Promise<ChangeBy> {
  return { kind: "person", name: await personName(db, companyId, userId, name) };
}

export async function personName(db: Db, companyId: string, userId: string | null | undefined, name?: string | null): Promise<string> {
  if (name?.trim()) return name.trim();
  // A Slack approval is logged as "<name> (Slack)": the name is already there.
  const fromSlack = /^(.{1,80}) \(Slack\)$/.exec(userId ?? "");
  if (fromSlack) return fromSlack[1]!;
  if (!userId) return UNNAMED_PERSON;
  const [linked] = await db
    .select({ name: tethrMembers.name })
    .from(tethrMembers)
    .where(and(eq(tethrMembers.companyId, companyId), eq(tethrMembers.userId, userId), eq(tethrMembers.status, "active")))
    .limit(1);
  if (linked) return linked.name;
  if (userId !== LOCAL_USER_ID) return UNNAMED_PERSON;
  const [admin] = await db
    .select({ name: tethrMembers.name })
    .from(tethrMembers)
    .where(and(eq(tethrMembers.companyId, companyId), eq(tethrMembers.role, "admin"), eq(tethrMembers.status, "active")))
    .orderBy(asc(tethrMembers.createdAt))
    .limit(1);
  return admin?.name ?? UNNAMED_PERSON;
}

/** Who decided a card: "auto:@tag" is the agent's own automatic approval, anything else a person. */
export async function reviewerBy(db: Db, companyId: string, reviewer: string): Promise<ChangeBy> {
  return reviewer.startsWith("auto:") ? byTag(reviewer.slice("auto:".length)) : personBy(db, companyId, reviewer);
}
