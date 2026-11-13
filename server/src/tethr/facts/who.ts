import { and, eq } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { tethrMembers } from "@paperclipai/db";

// Who made a change, for the change feed: an agent by its tag, tethr itself, or
// a person by name. A person's login isn't tied to their profile yet (that
// comes with identity and roles), so a person is named from their linked login
// when there is one, else as the only admin, else as "a person on the team".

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

/** The person behind a login or a reviewer string ("local-board", "Sam (Slack)"). */
export async function personBy(db: Db, companyId: string, userId: string | null | undefined): Promise<ChangeBy> {
  return { kind: "person", name: await personName(db, companyId, userId) };
}

export async function personName(db: Db, companyId: string, userId: string | null | undefined): Promise<string> {
  // A Slack approval is logged as "<name> (Slack)": the name is already there.
  const fromSlack = /^(.{1,80}) \(Slack\)$/.exec(userId ?? "");
  if (fromSlack) return fromSlack[1]!;
  const people = await db
    .select({ name: tethrMembers.name, role: tethrMembers.role, userId: tethrMembers.userId })
    .from(tethrMembers)
    .where(and(eq(tethrMembers.companyId, companyId), eq(tethrMembers.status, "active")));
  const linked = userId ? people.find((p) => p.userId === userId) : undefined;
  if (linked) return linked.name;
  if (people.length === 1) return people[0]!.name;
  const admins = people.filter((p) => p.role === "admin");
  return admins.length === 1 ? admins[0]!.name : UNNAMED_PERSON;
}

/** Who decided a card: "auto:@tag" is the agent's own automatic approval, anything else a person. */
export async function reviewerBy(db: Db, companyId: string, reviewer: string): Promise<ChangeBy> {
  return reviewer.startsWith("auto:") ? byTag(reviewer.slice("auto:".length)) : personBy(db, companyId, reviewer);
}
