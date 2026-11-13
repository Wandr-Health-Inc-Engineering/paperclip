import { useEffect, useState } from "react";

// A command (or any exact text) a person pastes somewhere else, with Copy.
// Shown in mono in a well; long text wraps, nothing scrolls sideways.

const COPIED_MS = 1800;

export function CopyLine({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied("yes");
    } catch {
      setCopied("no");
    }
  };
  return (
    <div className="tethr-inset relative">
      <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words px-3 py-2 pr-20 font-mono text-[12px] leading-relaxed [overflow-wrap:anywhere]">{text}</pre>
      <button type="button" onClick={copy} aria-live="polite" className="tethr-btn tethr-btn-glass tethr-touch-sized absolute right-1.5 top-1.5 h-7 px-2.5 text-[11.5px]">
        {copied === "yes" ? "Copied" : copied === "no" ? "Select it" : label}
      </button>
    </div>
  );
}
