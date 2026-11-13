// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { TEAM_VIEW_KEY, TeamViewSwitch, useTeamView } from "./view-switch";

// The Team page's view switch: Live (the map) or Chart (the org chart), remembered per device.

function Page() {
  const [view, setView] = useTeamView();
  return (
    <div>
      <TeamViewSwitch view={view} onChange={setView} />
      <p data-testid="view">{view === "live" ? "the live map" : "the org chart"}</p>
    </div>
  );
}

describe("the Team page's view switch", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  const mount = (screenWidth: number) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: screenWidth });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<Page />));
  };
  const unmount = () => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
  };
  const radio = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button[role="radio"]')].find((b) => b.textContent === label)!;
  const shown = () => host.querySelector('[data-testid="view"]')!.textContent;

  afterEach(() => {
    unmount();
    window.localStorage.clear();
  });

  it("opens on Live on a wide screen, with Live and Chart to pick from", () => {
    mount(1280);
    expect(shown()).toBe("the live map");
    expect(host.querySelector('[role="group"]')!.getAttribute("aria-label")).toBe("How the team is shown");
    expect([...host.querySelectorAll('button[role="radio"]')].map((b) => [b.textContent, b.getAttribute("aria-checked")])).toEqual([
      ["Live", "true"],
      ["Chart", "false"],
    ]);
  });

  it("switches to the chart and back, and remembers the choice on this device", () => {
    mount(1280);
    act(() => radio("Chart").click());
    expect(shown()).toBe("the org chart");
    expect(radio("Chart").getAttribute("aria-checked")).toBe("true");
    expect(window.localStorage.getItem(TEAM_VIEW_KEY)).toBe("chart");
    // Opened again later: still the chart, even on a wide screen.
    unmount();
    mount(1280);
    expect(shown()).toBe("the org chart");
    act(() => radio("Live").click());
    expect(shown()).toBe("the live map");
    expect(window.localStorage.getItem(TEAM_VIEW_KEY)).toBe("live");
  });

  it("opens on the chart on a narrow screen until Live is chosen there", () => {
    mount(390);
    expect(shown()).toBe("the org chart");
    act(() => radio("Live").click());
    unmount();
    mount(390);
    expect(shown()).toBe("the live map");
  });
});
