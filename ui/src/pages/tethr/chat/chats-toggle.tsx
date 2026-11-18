import { forwardRef } from "react";
import { PanelLeft, PanelLeftClose } from "lucide-react";

// The round button at the chat's top-left that slides out your chats. It used to
// carry a count of side chats; Mark (phase 35): "the notification bubble for the
// sidechats sucks". A count of chats you opened yourself isn't news, so it's gone.

export const ChatsToggle = forwardRef<HTMLButtonElement, { open: boolean; onToggle: () => void }>(function ChatsToggle({ open, onToggle }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      onClick={onToggle}
      aria-label={open ? "Hide chats" : "Show chats"}
      aria-expanded={open}
      title="Chats"
      className="tethr-glass tethr-touch-sized grid h-9 w-9 shrink-0 place-items-center rounded-full text-foreground/80 transition-colors hover:text-foreground"
    >
      {open ? <PanelLeftClose className="h-4 w-4" /> : <PanelLeft className="h-4 w-4" />}
    </button>
  );
});
