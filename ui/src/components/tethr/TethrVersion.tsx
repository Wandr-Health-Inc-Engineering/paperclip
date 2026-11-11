import { TETHR_VERSION } from "@paperclipai/shared";
import { cn } from "@/lib/utils";

// tethr's version at the foot of the sidebar, beside the account row (Mark,
// 2026-11-11: "a version number in the bottom left of the sidebar… start this
// at 1.02"). Quiet mono text, the same in Night and Day.

export function TethrVersion({ className }: { className?: string }) {
  return (
    <span
      className={cn("shrink-0 select-none px-1 font-mono text-[10px] tabular-nums tracking-wide tethr-text-3", className)}
      title={`tethr version ${TETHR_VERSION}`}
      aria-label={`tethr version ${TETHR_VERSION}`}
    >
      v{TETHR_VERSION}
    </span>
  );
}
