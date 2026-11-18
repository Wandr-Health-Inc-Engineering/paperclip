import type { ComponentProps } from "react";
import { MarkdownBody } from "@/components/MarkdownBody";
import { renderTethrLink } from "@/components/tethr/TethrLink";

/** tethr's words as Markdown: the core renderer, with tethr's links (TethrLink.tsx). */
export function TethrMarkdown(props: Omit<ComponentProps<typeof MarkdownBody>, "renderLink">) {
  return <MarkdownBody {...props} renderLink={renderTethrLink} />;
}
