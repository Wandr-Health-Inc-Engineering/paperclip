// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TethrBrain, TethrIntegrations, TethrRunsOnRow } from "@/api/tethr";
import { ThinkingCard, type RunsOn } from "./ThinkingCard";

const assistant: TethrIntegrations["assistant"] = { engine: "session", model: "sonnet", effort: "auto", jobs: { quick: { model: "haiku", effort: "low" } } };
const MAC: TethrBrain = { kind: "login", loginId: "mac" };
const KEY: TethrBrain = { kind: "company_key" };
const row = (job: TethrRunsOnRow["job"], label: string, brain: TethrBrain, staying: TethrRunsOnRow["staying"] = []): TethrRunsOnRow => ({
  job,
  label,
  brain,
  brainLabel: brain.kind === "company_key" ? "The company key" : "This computer's login",
  staying,
});

describe("where tethr thinks: which brain each kind of work runs on", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
  });
  const render = (runsOn: RunsOn | null) => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<ThinkingCard assistant={assistant} onChange={() => undefined} runsOn={runsOn} />));
    return host.textContent ?? "";
  };
  const open = (label: string) => act(() => (host.querySelector(`button[aria-label="Change ${label}"]`) as HTMLButtonElement).click());
  const chip = (label: string) => [...host.querySelectorAll('button[aria-pressed]')].find((b) => b.textContent === label) as HTMLButtonElement;

  it("says where each kind runs, and moves it when an admin picks another brain", () => {
    const onChange = vi.fn();
    const text = render({
      rows: [row("agents", "Agents", KEY, [{ tag: "@paid-ads", why: "stays on This computer's login: it uses Stripe from a personal account" }]), row("scheduled", "Scheduled work", MAC)],
      brains: [
        { brain: MAC, label: "This computer's login" },
        { brain: KEY, label: "The company key" },
      ],
      onChange,
    });
    expect(text).toContain("on The company key");
    expect(text).toContain("on This computer's login");
    open("Agents");
    expect(host.textContent).toContain("Runs on");
    expect(chip("The company key").getAttribute("aria-pressed")).toBe("true");
    // On the key, personal connectors don't load, and an agent that uses one stays where it is.
    expect(host.textContent).toContain("personal connectors (Gmail, Calendar, Stripe and the like) don't load");
    expect(host.textContent).toContain("@paid-ads stays on This computer's login: it uses Stripe from a personal account.");
    // Back to this computer's login clears the setting; another brain sets it.
    act(() => chip("This computer's login").click());
    expect(onChange).toHaveBeenLastCalledWith("agents", null);
    open("Scheduled work");
    const scheduledKey = [...host.querySelectorAll('[aria-label="Where Scheduled work runs"] button')].find((b) => b.textContent === "The company key") as HTMLButtonElement;
    act(() => scheduledKey.click());
    expect(onChange).toHaveBeenLastCalledWith("scheduled", KEY);
    // What it runs on, in a person's words: never "brain".
    expect(host.textContent).toContain("When they run on another login or key than that chat, each one starts its conversation fresh");
    expect(host.textContent).not.toMatch(/brain/i);
  });

  it("shows nothing about brains to someone who can't move work (no rows from the server)", () => {
    const text = render(null);
    expect(text).not.toContain("on This computer's login");
    open("Agents");
    expect(host.textContent).not.toContain("Runs on");
  });
});
