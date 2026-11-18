import { createContext, useContext, useMemo, type ComponentProps, type ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { Link } from "@/lib/router";
import { tethrLinkTarget } from "@/lib/tethr-links";

// A link in tethr's Markdown (phase 35): a tethr page opens in place, a file
// tethr wrote opens in the chat's side panel, a page elsewhere opens in a new
// tab (the desktop app shows it in its browser panel), and anything else is
// plain text. Where the words land decides what a file link can do: inside the
// chat a provider says how to open one; elsewhere a file link is plain text.

interface TethrLinks {
  /** Open a workspace file ("files/…") beside the chat. Absent: file links are plain text. */
  openFile?: (path: string) => void;
}

const LinksContext = createContext<TethrLinks>({});

export function TethrLinksProvider({ openFile, children }: TethrLinks & { children: ReactNode }) {
  const value = useMemo(() => ({ openFile }), [openFile]);
  return <LinksContext.Provider value={value}>{children}</LinksContext.Provider>;
}

const WRAP = { overflowWrap: "anywhere" as const, wordBreak: "break-word" as const };

/** One link in tethr's words. */
export function TethrLink({ href, children }: { href?: string | null; children?: ReactNode }) {
  const { openFile } = useContext(LinksContext);
  const origin = typeof window === "undefined" ? null : window.location.origin;
  const target = tethrLinkTarget(href, origin);
  switch (target.kind) {
    case "app":
      return (
        <Link to={target.to} style={WRAP}>
          {children}
        </Link>
      );
    case "file":
      if (!openFile) return <span style={WRAP}>{children}</span>;
      return (
        <button
          type="button"
          onClick={() => openFile(target.path)}
          title={`Open ${target.path}`}
          className="tethr-md-link inline cursor-pointer border-0 bg-transparent p-0 text-left align-baseline underline underline-offset-2"
          style={WRAP}
        >
          {children}
        </button>
      );
    case "web":
      return (
        <a href={target.url} target="_blank" rel="noopener noreferrer" style={WRAP}>
          {children}
          <ExternalLink aria-hidden="true" className="ml-1 inline h-3 w-3 align-[-0.125em]" />
        </a>
      );
    default:
      return <span style={WRAP}>{children}</span>;
  }
}

/** For MarkdownBody's renderLink (core): every plain link in tethr's words goes through TethrLink. */
export function renderTethrLink(href: string | undefined, children: ReactNode): ReactNode {
  return <TethrLink href={href}>{children}</TethrLink>;
}

/** react-markdown's `a` for the streaming answer (StreamingMarkdown). */
export function TethrMarkdownAnchor({ node: _node, href, children }: ComponentProps<"a"> & { node?: unknown }) {
  return <TethrLink href={href}>{children}</TethrLink>;
}
