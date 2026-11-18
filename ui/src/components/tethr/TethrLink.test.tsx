// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ThemeProvider } from "@/context/ThemeContext";
import { TethrLinksProvider } from "./TethrLink";
import { TethrMarkdown } from "./TethrMarkdown";
import { StreamingMarkdown } from "./StreamingMarkdown";

// Phase 35: a tethr page opens in place (the router), a file tethr wrote opens in
// the chat's side panel, the web opens in a new tab, and nothing else is a link.

vi.mock("@/lib/router", () => ({
  Link: ({ children, to, ...props }: { children: ReactNode; to: string }) => (
    <a data-router-link="" href={to} {...props}>
      {children}
    </a>
  ),
}));

const TEXT = [
  "Approve it in [Needs you](/queue).",
  "The plan is in [the plan](files/plans/next-steps.md).",
  "Open [the campaign](https://ads.google.com/aw/campaigns).",
  "Not links: [script](javascript:alert(1)), [disk](file:///etc/passwd), [data](data:text/html,hi), [mail](mailto:a@example.com), [relative](plans/q4.md).",
].join("\n\n");

describe("links in tethr's words", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
  });
  const render = (node: ReactNode) => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        <QueryClientProvider client={new QueryClient()}>
          <ThemeProvider>{node}</ThemeProvider>
        </QueryClientProvider>,
      ),
    );
  };
  const anchor = (label: string) => Array.from(host.querySelectorAll("a")).find((a) => a.textContent?.trim() === label);

  const expectLinks = (openFile?: ReturnType<typeof vi.fn>) => {
    const queue = anchor("Needs you")!;
    expect(queue.hasAttribute("data-router-link")).toBe(true);
    expect(queue.getAttribute("href")).toBe("/queue");
    expect(queue.getAttribute("target")).toBeNull();

    const web = anchor("the campaign")!;
    expect(web.getAttribute("href")).toBe("https://ads.google.com/aw/campaigns");
    expect(web.getAttribute("target")).toBe("_blank");
    expect(web.getAttribute("rel")).toBe("noopener noreferrer");

    // Only those two are links; the refused ones are their words, as text.
    expect(host.querySelectorAll("a")).toHaveLength(2);
    for (const words of ["script", "disk", "data", "mail", "relative"]) expect(host.textContent).toContain(words);
    expect(host.innerHTML).not.toMatch(/javascript:|file:|data:text|mailto:/);

    const plan = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "the plan");
    if (!openFile) {
      expect(plan).toBeUndefined();
      expect(host.textContent).toContain("the plan");
      return;
    }
    act(() => plan!.click());
    expect(openFile).toHaveBeenCalledWith("files/plans/next-steps.md");
  };

  it("in a finished answer, a file opens in the side panel", () => {
    const openFile = vi.fn();
    render(
      <TethrLinksProvider openFile={openFile}>
        <TethrMarkdown linkIssueReferences={false}>{TEXT}</TethrMarkdown>
      </TethrLinksProvider>,
    );
    expectLinks(openFile);
  });

  it("away from the chat (no side panel), a file link is plain text", () => {
    render(<TethrMarkdown>{TEXT}</TethrMarkdown>);
    expectLinks();
  });

  it("the same while an answer is still streaming in", () => {
    const openFile = vi.fn();
    render(
      <TethrLinksProvider openFile={openFile}>
        <StreamingMarkdown text={`${TEXT}\n\nMore to come`} live />
      </TethrLinksProvider>,
    );
    expectLinks(openFile);
  });
});
