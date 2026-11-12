// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const dismissCard = vi.fn(async (_c: string, id: string, _dismissed: boolean) => {
  if (id === "r2") throw new Error("offline");
  return { ok: true };
});
vi.mock("@/api/tethr", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/tethr")>();
  return { ...actual, tethrApi: { ...actual.tethrApi, dismissCard } };
});

const { CardShell } = await import("./card-shell");

type Run = { id: string; threadId: string | null; dismissed?: boolean };

describe("a card that folds and dismisses", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const render = (runs: Run[]) =>
    act(() =>
      root!.render(
        <QueryClientProvider client={client}>
          <CardShell companyId="c1" runs={runs} label="Updates from your team" header={<span>header</span>} folded={<span>folded</span>}>
            <p>the reports</p>
          </CardShell>
        </QueryClientProvider>,
      ),
    );
  const mount = (runs: Run[]) => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    render(runs);
  };
  const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
    window.localStorage.clear();
    dismissCard.mockClear();
  });

  // Code review, 2026-11-11: a report joining a folded group stayed folded until a reload.
  it("opens again when a new report joins a folded group", () => {
    mount([{ id: "r1", threadId: "t1" }]);
    act(() => button("Fold: Updates from your team").click());
    expect(host.textContent).not.toContain("the reports");
    render([{ id: "r1", threadId: "t1" }, { id: "r2", threadId: "t1" }]);
    expect(host.textContent).toContain("the reports");
    // Folding again is remembered for the new newest report.
    act(() => button("Fold: Updates from your team").click());
    expect(host.textContent).not.toContain("the reports");
  });

  it("dismisses a group all or nothing: when one report fails, the ones that went through are put back", async () => {
    mount([{ id: "r1", threadId: "t1" }, { id: "r2", threadId: "t1" }]);
    await act(async () => {
      button("Dismiss: Updates from your team").click();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(dismissCard.mock.calls.map((c) => [c[1], c[2]])).toEqual([
      ["r1", true],
      ["r2", true],
      ["r1", false],
    ]);
  });
});
