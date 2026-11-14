import { Users, X } from "lucide-react";
import type { TethrSideChat } from "@/api/tethr";
import { ownsSideChat, sideChatByline } from "@/lib/tethr-own-chats";
import { formatRelative } from "@/components/tethr/primitives";
import { cn } from "@/lib/utils";

// Phase 33: one side chat in the chats drawer. It says whose it is when it
// isn't only yours, and its owner alone shares it with the team or takes it off
// the list.

const ROW_BUTTON =
  "tethr-touch-sized grid h-6 w-6 shrink-0 place-items-center rounded-full tethr-text-3 transition-opacity hover:text-foreground focus-visible:opacity-100 pointer-coarse:h-9 pointer-coarse:w-9 pointer-coarse:opacity-100";

export function SideChatRow({
  chat,
  active,
  onOpen,
  onShare,
  onRemove,
}: {
  chat: TethrSideChat;
  active: boolean;
  onOpen: () => void;
  onShare: (shared: boolean) => void;
  onRemove: () => void;
}) {
  const mine = ownsSideChat(chat);
  const shared = chat.shared === true;
  return (
    <div className={cn("group flex items-center rounded-[10px] transition-colors", active ? "bg-[var(--tethr-select-blur)]" : "hover:bg-[var(--tethr-select-blur)]")}>
      <button type="button" onClick={onOpen} title={chat.title} aria-current={active ? "page" : undefined} className="min-w-0 flex-1 px-2 py-1.5 text-left">
        <span className="block truncate text-[13px]">{chat.title}</span>
        <span className="block truncate text-[11px] tethr-text-3">{sideChatByline(chat, formatRelative(chat.lastAt))}</span>
      </button>
      {mine ? (
        <>
          <button
            type="button"
            onClick={() => onShare(!shared)}
            aria-pressed={shared}
            title={shared ? "Shared with the team. Make it yours alone again." : "Only you can open this chat. Share it with the team."}
            aria-label={shared ? `Stop sharing ${chat.title} with the team` : `Share ${chat.title} with the team`}
            className={cn(ROW_BUTTON, shared ? "text-foreground opacity-100" : "opacity-0 group-hover:opacity-100")}
          >
            <Users className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={onRemove}
            title="Remove from the list (its history stays in Activity)"
            aria-label={`Remove ${chat.title}`}
            className={cn(ROW_BUTTON, "mr-1 opacity-0 group-hover:opacity-100")}
          >
            <X className="h-3 w-3" />
          </button>
        </>
      ) : null}
    </div>
  );
}
