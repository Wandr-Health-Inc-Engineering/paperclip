import type { ComponentProps } from "react";
import { ImageOff } from "lucide-react";
import { blockedImageLabel, isSafeImageSrc } from "@/lib/safe-image";

/** A Markdown image that loads only from tethr itself (lib/safe-image.ts, audit H1).
 * Anything else shows as a quiet line naming it, never fetched. */
export function SafeImg({ src, alt, ...props }: ComponentProps<"img">) {
  const value = typeof src === "string" ? src : "";
  if (isSafeImageSrc(value)) return <img {...props} src={value} alt={alt ?? ""} />;
  return (
    <span className="inline-flex items-center gap-1 text-[0.9em] text-muted-foreground" title={value}>
      <ImageOff className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span>Image not loaded: {blockedImageLabel(value, alt)}</span>
    </span>
  );
}
