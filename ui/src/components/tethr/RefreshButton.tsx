import { useState } from "react";
import { RotateCw } from "lucide-react";
import { cn } from "@/lib/utils";
import { desktopBridge } from "./DesktopTerminalButton";

// The refresh icon beside the version (Mark, 2026-11-11: "a refresh button… that
// refreshes the server, icons, etc"). A click reloads tethr: fresh data, icons and
// the newest app code, and nothing running is touched. In the desktop app,
// Option-click restarts the server itself (after a confirm), because a restart
// stops a chat turn or study that's running.

const RESTART_CONFIRM = "Restart the tethr server? Anything running now (a chat turn, a study) stops, and tethr is back in about 20 seconds.";

/** Ask a service worker for the newest files first (best effort, never more than a second). */
async function freshWorker(): Promise<void> {
  try {
    const registration = await navigator.serviceWorker?.getRegistration?.();
    if (registration) await Promise.race([registration.update(), new Promise((r) => setTimeout(r, 1000))]);
  } catch {
    // No service worker (dev, or a browser without one): a plain reload is enough.
  }
}

export function RefreshButton({ className }: { className?: string }) {
  const [bridge] = useState(desktopBridge);
  const [busy, setBusy] = useState(false);
  const label = bridge ? "Reload tethr (⌥-click restarts the server)" : "Reload tethr";

  const onClick = async (event: React.MouseEvent) => {
    if (busy) return;
    if (event.altKey && bridge) {
      if (!window.confirm(RESTART_CONFIRM)) return;
      setBusy(true);
      // The app stops and starts the server; its window shows "starting" and comes back on its own.
      bridge.postMessage({ app: "restart" });
      return;
    }
    setBusy(true);
    await freshWorker();
    window.location.reload();
  };

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      disabled={busy}
      className={cn(
        "tethr-touch-sized grid h-7 w-7 shrink-0 place-items-center rounded-full text-foreground/60 transition-colors hover:bg-accent/50 hover:text-foreground disabled:opacity-70",
        className,
      )}
    >
      <RotateCw className={cn("h-3.5 w-3.5", busy && "motion-safe:animate-spin")} />
    </button>
  );
}
