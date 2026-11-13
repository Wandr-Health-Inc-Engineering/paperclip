import type { Response } from "express";
import type { Db } from "@paperclipai/db";
import type { Caller } from "../tethr/identity.js";
import { ownChatsService, type ChatAccess } from "../tethr/own-chats.js";

// Phase 33: every chat route asks whose chat it is before it reads or changes
// anything (tethr/own-chats.ts decides). An agent's key never reaches a chat.

export type ChatNeed = "read" | "write" | "manage";

const NEED_WORDS: Record<ChatNeed, string> = { read: "open", write: "write in", manage: "change" };

/** Why this person can't do that in this chat, in one plain sentence. */
export function chatRefusal(access: ChatAccess, need: ChatNeed): string {
  const verb = NEED_WORDS[need];
  if (access.kind === "agent") return `Only an admin or ${access.agentTag}'s person can ${verb} ${access.agentTag}'s chat.`;
  if (access.kind === "system") return `Only an admin can ${verb} tethr's own chats.`;
  if (access.kind === "main") return `This is someone else's own chat with tethr: only they can ${verb} it.`;
  if (access.shared && need === "manage") return "Only the person who opened this chat can change it.";
  return `This chat belongs to someone else and isn't shared with the team, so you can't ${verb} it.`;
}

export function chatGuards(db: Db) {
  const own = ownChatsService(db);

  /** What the caller may do in this chat, or null after answering 403. */
  async function requireChat(res: Response, companyId: string, caller: Caller, threadId: string, need: ChatNeed): Promise<ChatAccess | null> {
    const access = await own.accessFor(companyId, caller, threadId);
    if (caller.kind === "person" && access[need]) return access;
    res.status(403).json({ error: caller.kind === "person" ? chatRefusal(access, need) : "Only a person can use the chat" });
    return null;
  }

  return { own, requireChat };
}
