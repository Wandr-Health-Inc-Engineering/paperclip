// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TethrChatOutput, TethrQuestion } from "@/api/tethr";

vi.mock("../../../lib/router", () => ({ Link: ({ children }: { children: unknown }) => children, useNavigate: () => vi.fn() }));
const answerQuestion = vi.fn(async () => ({ question: {}, routeRunId: null, threadId: "t1" }));
const commentOnOutput = vi.fn(async () => ({ routeRunId: "r2", threadId: "t1" }));
vi.mock("@/api/tethr", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/tethr")>();
  return { ...actual, tethrApi: { ...actual.tethrApi, answerQuestion, commentOnOutput } };
});

const { ApprovalCard, DecidedLine, QuestionCard } = await import("./decision-cards");

const card = (over: Partial<TethrQuestion>): TethrQuestion => ({
  id: "q1",
  threadId: "t1",
  runId: null,
  agentTag: "@paid-ads",
  question: "@paid-ads needs Google Ads",
  detail: "Creating the campaign needs write access.",
  options: null,
  connection: { key: "Google Ads" },
  status: "open",
  answer: null,
  askedAt: "2026-11-10T20:00:00.000Z",
  ...over,
});

describe("a connection card", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
  });
  const render = (q: TethrQuestion) => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        <QueryClientProvider client={new QueryClient()}>
          <QuestionCard question={q} companyId="c1" />
        </QueryClientProvider>,
      ),
    );
    return host.textContent ?? "";
  };

  // Mark, 2026-11-10: the keys were all set, yet the card asked for them again. The
  // connection worked; the agent just wasn't given it.
  it("asks for access, not keys, when the connection works but the agent isn't given it", () => {
    const text = render(card({ access: true }));
    expect(text).toContain("Give @paid-ads Google Ads?");
    expect(text).toContain("Give access, on its own");
    expect(text).toContain("Give access, ask each time");
    expect(text).not.toContain("I've connected it");
  });

  // Mark, 2026-11-10: "it didn't animate or change on approval… animate it into a nice check".
  it("turns into a drawn check with what happened as soon as it's answered", async () => {
    render(card({ access: true }));
    const give = [...host.querySelectorAll("button")].find((b) => b.textContent === "Give access, on its own")!;
    await act(async () => give.click());
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(answerQuestion).toHaveBeenCalledWith("c1", "q1", { choice: "grant_auto" });
    expect(host.querySelector(".tethr-done-check")).not.toBeNull();
    expect(host.textContent).toContain("@paid-ads has Google Ads now, and changes run on their own.");
    expect(host.textContent).not.toContain("Give access, ask each time");
  });

  it("offers the fix when it really isn't connected", () => {
    const text = render(card({ access: false }));
    expect(text).toContain("Connect Google Ads");
    expect(text).toContain("I've connected it");
  });
});

describe("an approval card's comment", () => {
  // Mark, 2026-11-10: "Commenting doesn't change like pressing approve or reject… It does work to comment but not clear".
  // Mark, 2026-11-11: "When I submit a comment it doesn't resolve the card": now it closes like a decision.
  it("closes the card like approve or reject: a check, nothing ran, and the comment goes to the chat", async () => {
    const output: TethrChatOutput = { id: "o1", title: "Send the partner email", status: "gated", sensitivity: "public", kind: "document", body: "Hello partners.", meta: {}, createdAt: "" };
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <ApprovalCard output={output} companyId="c1" threadId="t1" />
        </QueryClientProvider>,
      ),
    );
    const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
    await act(async () => button("Comment").click());
    const box = host.querySelector("textarea")!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(box, "Why this list?");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(commentOnOutput).toHaveBeenCalledWith("c1", "o1", "Why this list?");
    expect(host.querySelector(".tethr-done-check")).not.toBeNull();
    expect(host.textContent).toContain("Comment sent, nothing ran: Send the partner email");
    // The card is answered: no Approve or Reject left to press.
    expect(button("Approve")).toBeUndefined();
    expect(button("Reject")).toBeUndefined();
    act(() => root.unmount());
    host.remove();
  });
});

// Phase 31: a card that isn't this person's to decide says who it waits on, where the buttons would be.
describe("a card waiting on someone else", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
  });
  const show = (node: React.ReactNode) => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>));
    return host.textContent ?? "";
  };
  const buttons = () => [...host.querySelectorAll("button")].map((b) => b.textContent?.trim());
  const output = (over: Partial<TethrChatOutput>): TethrChatOutput => ({ id: "o1", title: "Send the partner email", status: "gated", sensitivity: "public", kind: "external_action", body: "Send the partner email\n\nTo: partners", meta: {}, createdAt: "", ...over });

  it("an approval shows Waiting on <name> instead of Approve, Reject and Comment", () => {
    const text = show(<ApprovalCard output={output({ decide: { can: false, waitingOn: "Mark Karam" } })} companyId="c1" threadId="t1" />);
    expect(text).toContain("Waiting on Mark Karam");
    expect(buttons()).not.toContain("Approve & run");
    expect(buttons()).not.toContain("Reject");
    expect(buttons()).not.toContain("Comment");
    expect(host.querySelector("[role=status]")?.textContent).toBe("Waiting on Mark Karam");
  });

  it("an approval that is theirs keeps its buttons", () => {
    const text = show(<ApprovalCard output={output({ decide: { can: true, waitingOn: null } })} companyId="c1" threadId="t1" />);
    expect(text).not.toContain("Waiting on");
    expect(buttons()).toEqual(expect.arrayContaining(["Approve & run", "Reject", "Comment"]));
  });

  it("a question shows who it was put to, with its choices switched off", () => {
    const question: TethrQuestion = { ...card({ connection: undefined, question: "Spring or summer list?", options: [{ label: "Spring", description: null }, { label: "Summer", description: null }] }), decide: { can: false, waitingOn: "Bea Lind" } };
    const text = show(<QuestionCard question={question} companyId="c1" />);
    expect(text).toContain("Waiting on Bea Lind");
    expect(buttons()).not.toContain("Comment");
    const choices = [...host.querySelectorAll("button")].filter((b) => ["Spring", "Summer"].includes(b.textContent?.trim() ?? ""));
    expect(choices).toHaveLength(2);
    expect(choices.every((b) => b.disabled)).toBe(true);
  });

  it("a connection card isn't theirs to settle either", () => {
    const text = show(<QuestionCard question={{ ...card({ access: true }), decide: { can: false, waitingOn: "Alec Rivera" } }} companyId="c1" />);
    expect(text).toContain("Waiting on Alec Rivera");
    expect(host.querySelector("button:not([disabled])")?.closest(".hidden")).not.toBeNull();
  });

  it("a decided card names whoever decided, and says You for the person looking", () => {
    const decided = output({ status: "rejected", kind: "team_change", meta: { decidedBy: { memberId: "m2", name: "Mark Karam" } } });
    expect(show(<DecidedLine output={decided} viewerMemberId="m1" />)).toContain("Rejected by Mark Karam");
    act(() => root?.unmount());
    host.remove();
    const text = show(<DecidedLine output={decided} viewerMemberId="m2" />);
    expect(text).toContain("Rejected");
    expect(text).not.toContain("by Mark Karam");
  });
});
