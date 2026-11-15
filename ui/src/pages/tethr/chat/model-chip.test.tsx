// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TethrChatModelChoice } from "@/api/tethr";

const DEFAULT = { from: "default" } as const;
const following: TethrChatModelChoice = {
  agentTag: null,
  pick: { model: null, effort: null },
  choice: { model: "sonnet", effort: "auto", why: { model: DEFAULT, effort: DEFAULT } },
  follows: { model: "sonnet", effort: "auto", why: { model: DEFAULT, effort: DEFAULT } },
};
const picked: TethrChatModelChoice = {
  ...following,
  pick: { model: "opus", effort: "high" },
  choice: { model: "opus", effort: "high", why: { model: { from: "chat" }, effort: { from: "chat" } } },
};
const agents: TethrChatModelChoice = {
  ...following,
  agentTag: "@paid-ads",
  choice: { model: "haiku", effort: "low", why: { model: { from: "job", job: "agents" }, effort: { from: "job", job: "agents" } } },
  follows: { model: "haiku", effort: "low", why: { model: { from: "job", job: "agents" }, effort: { from: "job", job: "agents" } } },
};

const chatModelChoice = vi.fn(async (): Promise<TethrChatModelChoice> => following);
const setChatModelChoice = vi.fn(async (): Promise<TethrChatModelChoice> => picked);
const updateAgentSettings = vi.fn(async () => ({ tag: "@paid-ads", connectors: [] }));
vi.mock("@/api/tethr", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/tethr")>();
  return { ...actual, tethrApi: { ...actual.tethrApi, chatModelChoice, setChatModelChoice, updateAgentSettings } };
});

const { ModelChip } = await import("./model-chip");

describe("the chat's model and effort chip", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  beforeEach(() => {
    chatModelChoice.mockReset().mockResolvedValue(following);
    setChatModelChoice.mockReset().mockResolvedValue(picked);
    updateAgentSettings.mockClear();
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
  });
  const render = async () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () =>
      root!.render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <ModelChip companyId="c1" threadId="t1" />
        </QueryClientProvider>,
      ),
    );
    // The chip appears once what the chat runs on has loaded.
    await until(() => !!host.querySelector('button[aria-haspopup="dialog"]'));
  };
  /** Let queries and saves land. */
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 50 && !done(); i++) await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
  };
  const chip = () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
  const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
  const radio = (group: string, label: string) =>
    [...host.querySelectorAll<HTMLButtonElement>(`[role="radiogroup"][aria-label="${group}"] [role="radio"]`)].find((b) => b.textContent === label)!;
  const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label)!;
  const key = (target: EventTarget, name: string) => act(async () => void target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true })));

  it("says what the chat runs on and opens the model and effort", async () => {
    await render();
    expect(chip().textContent).toBe("Sonnet · Auto");
    expect(chip().getAttribute("aria-expanded")).toBe("false");
    expect(dialog()).toBeNull();

    await act(async () => chip().click());
    expect(chip().getAttribute("aria-expanded")).toBe("true");
    const text = dialog()!.textContent ?? "";
    expect(text).toContain("Applies to this chat from your next message.");
    expect(text).toContain("Now: Sonnet · Auto, from the default.");
    expect([...host.querySelectorAll('[aria-label="Model"] [role="radio"]')].map((b) => b.textContent)).toEqual(["Haiku", "Sonnet", "Opus", "Fable"]);
    expect([...host.querySelectorAll('[aria-label="Effort"] [role="radio"]')].map((b) => b.textContent)).toEqual(["Auto", "Low", "Medium", "High", "Extra high", "Max"]);
    expect(radio("Model", "Sonnet").getAttribute("aria-checked")).toBe("true");
    // The selected level's one-line hint.
    expect(text).toContain("The model's own default.");
    // Nothing picked here yet, so there's nothing to reset.
    expect(button("Reset").disabled).toBe(true);
    // The keyboard starts on the chosen model.
    expect(document.activeElement).toBe(radio("Model", "Sonnet"));
  });

  it("saves a pick for this chat, shows it on the chip, and resets it", async () => {
    await render();
    await act(async () => chip().click());
    await act(async () => radio("Model", "Opus").click());
    expect(setChatModelChoice).toHaveBeenCalledWith("c1", "t1", { model: "opus" });
    await until(() => chip().textContent === "Opus · High");
    expect(chip().textContent).toBe("Opus · High");
    expect(dialog()!.textContent).toContain("More thinking: slower, and heavier on your limit.");
    expect(dialog()!.textContent).toContain("Reset goes back to Sonnet · Auto.");

    setChatModelChoice.mockResolvedValue(following);
    await act(async () => button("Reset").click());
    expect(setChatModelChoice).toHaveBeenLastCalledWith("c1", "t1", { model: null, effort: null });
    await until(() => chip().textContent === "Sonnet · Auto");
    expect(chip().textContent).toBe("Sonnet · Auto");
  });

  it("works from the keyboard: arrows move the choice, Escape closes and gives the chip back the focus", async () => {
    await render();
    await act(async () => chip().click());
    // Right from Auto is Low.
    await key(radio("Effort", "Auto"), "ArrowRight");
    expect(setChatModelChoice).toHaveBeenCalledWith("c1", "t1", { effort: "low" });
    // Left from the first model wraps to the last.
    await key(radio("Model", "Haiku"), "ArrowLeft");
    expect(setChatModelChoice).toHaveBeenLastCalledWith("c1", "t1", { model: "fable" });
    // Only the chosen option of a group is a tab stop.
    expect([...host.querySelectorAll('[aria-label="Effort"] [role="radio"][tabindex="0"]')]).toHaveLength(1);

    await key(window, "Escape");
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(chip());
  });

  it("takes a model id typed by hand, and refuses one that isn't a model name", async () => {
    await render();
    await act(async () => chip().click());
    await act(async () => button("Another model").click());
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Model id"]')!;
    const type = (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await type("--model x");
    await act(async () => button("Use").click());
    expect(dialog()!.textContent).toContain("A model id is letters, digits, dots and dashes.");
    expect(setChatModelChoice).not.toHaveBeenCalled();
    await type("claude-sonnet-5-5[1m]");
    const use = button("Use");
    use.focus();
    await act(async () => use.click());
    expect(setChatModelChoice).toHaveBeenCalledWith("c1", "t1", { model: "claude-sonnet-5-5[1m]" });
    // The field folds away: the keyboard goes back to the button that opened it.
    expect(document.activeElement).toBe(button("Another model"));
  });

  it("edits the agent's own setting in an agent's chat", async () => {
    chatModelChoice.mockResolvedValue(agents);
    await render();
    expect(chip().textContent).toBe("Haiku · Low");
    await act(async () => chip().click());
    expect(dialog()!.textContent).toContain("Applies to @paid-ads from its next turn.");
    await act(async () => radio("Effort", "Medium").click());
    await until(() => updateAgentSettings.mock.calls.length > 0);
    expect(updateAgentSettings).toHaveBeenCalledWith("c1", "@paid-ads", { effort: "medium" });
    expect(setChatModelChoice).not.toHaveBeenCalled();
  });

  it("closes when the click lands outside it", async () => {
    await render();
    await act(async () => chip().click());
    expect(dialog()).not.toBeNull();
    await act(async () => void document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    expect(dialog()).toBeNull();
  });
});
