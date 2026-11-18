// Where a link in tethr's Markdown goes (phase 35, Mark: "if tethr gives me a
// recommendation like go here or go there adding links… would be super helpful").
// Pure, so every place tethr's words are drawn treats a link the same way:
// - a tethr page by its path ("/queue", "/chat?chat=…") navigates inside the app;
// - a file tethr wrote ("files/plans/q4.md") opens in the chat's side panel;
// - a page elsewhere on the web (http/https) opens in a new tab (in the desktop
//   app, its browser panel);
// - anything else (javascript:, file:, data:, mailto:, a bare relative path) is
//   not a link at all: its words show as plain text.

export type TethrLinkTarget =
  | { kind: "app"; to: string }
  | { kind: "file"; path: string }
  | { kind: "web"; url: string }
  | { kind: "none" };

const NONE: TethrLinkTarget = { kind: "none" };

/** A file in the chat's workspace, as tethr writes it: "files/…" or "./files/…". */
export function workspaceFilePath(href: string): string | null {
  const bare = href.replace(/[?#].*$/, "");
  const rel = bare.startsWith("./") ? bare.slice(2) : bare;
  if (!rel.startsWith("files/") || rel.includes("\\")) return null;
  const parts: string[] = [];
  for (const raw of rel.split("/")) {
    let part: string;
    try {
      part = decodeURIComponent(raw);
    } catch {
      return null;
    }
    // No empty, "." or ".." segment, and nothing that decodes to a separator or a control character.
    if (!part || part === "." || part === ".." || /[\\/]/.test(part) || /[\u0000-\u001f\u007f]/.test(part)) return null;
    parts.push(part);
  }
  return parts.length >= 2 ? parts.join("/") : null;
}

/**
 * Where `href` goes. `appOrigin` is the app's own origin (window.location.origin):
 * a full address on it is one of tethr's own pages.
 */
export function tethrLinkTarget(href: string | null | undefined, appOrigin?: string | null): TethrLinkTarget {
  const raw = (href ?? "").trim();
  if (!raw || /[\u0000-\u001f\u007f]/.test(raw)) return NONE;
  // A path on tethr itself. "//host" and "/\\host" are other sites in a browser's eyes.
  if (raw.startsWith("/")) return raw.startsWith("//") || raw.startsWith("/\\") ? NONE : { kind: "app", to: raw };
  const file = workspaceFilePath(raw);
  if (file) return { kind: "file", path: file };
  if (!/^[a-z][a-z\d+.-]*:/i.test(raw)) return NONE;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return NONE;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return NONE;
  if (url.username || url.password) return NONE;
  if (appOrigin && url.origin === appOrigin) return { kind: "app", to: `${url.pathname}${url.search}${url.hash}` };
  return { kind: "web", url: url.href };
}

/** Where a workspace file shows in the chat's side panel ("tethr/files/…"), given the files folder's panel path. */
export function filePanelPath(filePath: string, filesPanelRoot: string | null | undefined): string | null {
  if (!filesPanelRoot) return null;
  const root = filesPanelRoot.replace(/\/+$/, "");
  const rest = filePath.replace(/^files\//, "");
  return rest ? `${root}/${rest}` : null;
}

/** A checklist step's page: a plain https address, or nothing. */
export function safeHttpsUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && url.hostname ? url.href : null;
  } catch {
    return null;
  }
}

/** The site a link goes to, for a button's hint ("ads.google.com"). */
export function linkHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}
