// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TethrRunLimit, TethrRunMeta } from "@paperclipai/shared";
import type { TethrMe } from "@/api/tethr";

vi.mock("../../../lib/router", () => ({ Link: ({ children }: { children: unknown }) => children, useNavigate: () => vi.fn() }));
const retryTurn = vi.fn(async () => ({ routeRunId: "r2", threadId: "t1" }));
const tryTurnNow = vi.fn(async () => ({ routeRunId: "r3", threadId: "t1" }));
const checkLogin = vi.fn(async () => ({ login: { id: "a1", status: { checkedAt: "", signedIn: true, email: "alec@example.test", organization: null, plan: null, error: null } }, command: "" }));
let who: TethrMe;
vi.mock("@/api/tethr", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/tethr")>();
  return { ...actual, tethrApi: { ...actual.tethrApi, retryTurn, tryTurnNow, checkLogin, me: async () => who } };
});

const { LimitCard, SignInCard, SwitchedLine } = await import("./limit-card");

const soon = () => new Date(Date.now() + 3_600_000).toISOString();
const person = (over: Partial<TethrMe> = {}): TethrMe => ({
  member: { id: "alec", name: "Alec Rivera", title: "COO", position: "coo", role: "member", email: null, slackLinked: false },
  role: "member",
  onTeam: true,
  local: false,
  instanceAdmin: false,
  name: "Alec Rivera",
  rights: { people: false, slackLink: false, integrations: false, setup: false, pause: false, memory: false, learning: false, team: false, work: true },
  ...over,
});
const meta = (fromId = "alec"): TethrRunMeta => ({ model: "sonnet", effort: "auto", job: "chat", tokens: { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }, apiUsd: 0, from: { memberId: fromId, name: "Someone" } });
const limit = (over: Partial<TethrRunLimit> = {}): TethrRunLimit => ({ kind: "session", brain: "Alec", until: soon(), switchTo: "The company key", ...over });

describe("the limit and sign-in cards", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  beforeEach(() => {
    who = person();
    retryTurn.mockClear();
    tryTurnNow.mockClear();
    checkLogin.mockClear();
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
  });
  /** Render, and let the "who is looking" answer arrive. */
  const render = async (card: ReactElement) => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{card}</QueryClientProvider>);
    });
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    return host.textContent ?? "";
  };
  const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label);
  const base = { companyId: "c1", runId: "r1", threadId: "t1", agentChat: false, newest: true };

  it("says what ran out and until when, and switches when asked", async () => {
    const text = await render(<LimitCard limit={limit()} meta={meta()} {...base} />);
    expect(text).toMatch(/Alec is out of usage until \d/);
    expect(text).toContain("It reached its session limit. Nothing was lost: your message is kept.");
    // Never raw error text.
    expect(text).not.toMatch(/subtype|Claude run failed/);
    await act(async () => button("Switch to The company key")!.click());
    expect(retryTurn).toHaveBeenCalledWith("c1", "r1", false);
  });

  it("offers a lighter model when only one model ran out, except in an agent's chat", async () => {
    const opus = limit({ kind: "model", model: "opus", lighterModel: "sonnet", switchTo: null });
    await render(<LimitCard limit={opus} meta={meta()} {...base} />);
    expect(host.textContent).toMatch(/Alec is out of Opus until \d/);
    await act(async () => button("Use Sonnet")!.click());
    expect(retryTurn).toHaveBeenCalledWith("c1", "r1", true);
    act(() => root?.unmount());
    host.remove();
    await render(<LimitCard limit={opus} meta={meta()} {...base} agentChat />);
    expect(button("Use Sonnet")).toBeUndefined();
  });

  it("shows no buttons on someone else's message, or on an older turn", async () => {
    await render(<LimitCard limit={limit()} meta={meta("bea")} {...base} />);
    expect(host.querySelectorAll("button")).toHaveLength(0);
    expect(host.textContent).toContain("Alec is out of usage");
    act(() => root?.unmount());
    host.remove();
    // An admin may run anyone's message again.
    who = person({ role: "admin" });
    await render(<LimitCard limit={limit()} meta={meta("bea")} {...base} />);
    expect(button("Switch to The company key")).toBeDefined();
    act(() => root?.unmount());
    host.remove();
    await render(<LimitCard limit={limit()} meta={meta()} {...base} newest={false} />);
    expect(host.querySelectorAll("button")).toHaveLength(0);
  });

  it("tries now once: the buttons go away after a tap, and a message already sent again shows none", async () => {
    await render(<LimitCard limit={limit()} meta={meta()} {...base} />);
    const tryNow = button("Try now")!;
    tryNow.focus();
    await act(async () => tryNow.click());
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(tryTurnNow).toHaveBeenCalledWith("c1", "r1");
    expect(host.querySelectorAll("button")).toHaveLength(0);
    expect(host.textContent).toContain("Sent again. It runs as a new message below.");
    // The button the keyboard was on is gone: the keyboard moves to the card, which says it was sent.
    expect(document.activeElement).toBe(host.querySelector('[role="status"]'));
    act(() => root?.unmount());
    host.remove();
    // Sent again earlier (here or on another device): the card is a record.
    await render(<LimitCard limit={limit()} meta={{ ...meta(), sentAgain: new Date().toISOString() }} {...base} />);
    expect(host.querySelectorAll("button")).toHaveLength(0);
    expect(host.textContent).toContain("Sent again.");
  });

  it("says it should have room again once the reset time passes while the card is open, and keeps Try now", async () => {
    await render(<LimitCard limit={limit({ until: new Date(Date.now() + 60).toISOString(), switchTo: null })} meta={meta()} {...base} />);
    expect(host.textContent).toMatch(/Alec is out of usage until/);
    expect(host.querySelector(".tethr-dot")!.className).toContain("tethr-dot-warn");
    await act(async () => new Promise((r) => setTimeout(r, 450)));
    expect(host.textContent).toContain("Alec should have room again");
    expect(host.textContent).not.toContain("out of usage");
    expect(host.textContent).toContain("Try now to send your message.");
    expect(host.querySelector(".tethr-dot")!.className).toContain("tethr-dot-ok");
    await act(async () => button("Try now")!.click());
    expect(tryTurnNow).toHaveBeenCalledWith("c1", "r1");
  });

  it("names the login and its command when a sign-in expired, and checks it", async () => {
    const command = 'CLAUDE_CONFIG_DIR="/x/claude-a1" claude auth login';
    const text = await render(<SignInCard signIn={{ reason: "needs_sign_in", loginId: "a1", label: "Alec", command }} meta={meta()} {...base} />);
    expect(text).toContain("Alec needs to sign in again");
    expect(text).toContain(command);
    expect(text).toContain("tethr never sees your password");
    await act(async () => button("Check")!.click());
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(checkLogin).toHaveBeenCalledWith("c1", "a1");
    expect(host.textContent).toContain("Signed in. Send the message again.");
    await act(async () => button("Send again")!.click());
    expect(retryTurn).toHaveBeenCalledWith("c1", "r1", false);
  });

  it("tells a person with nothing to run on what to ask for, with nothing to press but where to go", async () => {
    const text = await render(<SignInCard signIn={{ reason: "no_brain" }} meta={meta()} {...base} />);
    expect(text).toContain("There is no Claude login you can use yet");
    expect(text).toContain("Ask an admin to set up a company key, or link your own Claude login");
    expect(button("Send again")).toBeUndefined();
    expect(button("Check")).toBeUndefined();
  });

  it("writes the switched line above an answer, and nothing when it didn't switch", async () => {
    const text = await render(<SwitchedLine meta={{ brain: { kind: "company_key", label: "Team" }, switchedFrom: { label: "Personal", until: soon() } }} />);
    expect(text).toMatch(/^Switched to Team: Personal is out of usage until .+\.$/);
    act(() => root?.unmount());
    host.remove();
    expect(await render(<SwitchedLine meta={{}} />)).toBe("");
  });
});
