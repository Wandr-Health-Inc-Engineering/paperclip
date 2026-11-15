// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TethrConnectorAutonomy } from "@/api/tethr";
import { AutonomyKinds } from "./AutonomyKinds";

// The three settings a connector has under Automatic, on Integrations and in an
// agent's settings sheet: spending (with the connection's approved budget),
// outside people, deletes.

const asking: TethrConnectorAutonomy = { spend: { mode: "ask", monthlyCapUsd: null }, outside: "ask", deletes: "ask" };

describe("a connector's autonomy rows", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
  });
  const render = (props: Partial<ComponentProps<typeof AutonomyKinds>> = {}) => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<AutonomyKinds label="Google Ads" kinds={["spend", "outside", "deletes"]} readsAccount autonomy={asking} onSave={vi.fn()} {...props} />));
  };
  const pill = (group: string, label: string) => [...host.querySelectorAll(`[aria-label="${group}"] button`)].find((b) => b.textContent === label) as HTMLButtonElement;

  it("calls the connection's monthly budget its approved budget, everywhere it shows", () => {
    render();
    expect(host.textContent).toContain("Approved budget");
    expect(host.querySelector('input[aria-label="Google Ads approved budget"]')).not.toBeNull();
    // Spending can't run on its own until there is one.
    expect(pill("Google Ads spending", "Automatic").title).toBe("Set an approved budget first");
    expect(host.textContent).not.toMatch(/\bcap\b/i);
  });
});
