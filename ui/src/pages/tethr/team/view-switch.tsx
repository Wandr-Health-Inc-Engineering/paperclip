import { useState } from "react";
import { teamViewFor, type TeamView } from "@/lib/tethr-live-events";
import { Segmented } from "../setup/controls";

// The Team page's two views (phase 30b): Live, the team as a map of what is
// happening, and Chart, who answers to whom. The choice is this device's own.

export const TEAM_VIEW_KEY = "tethr.team.view";

const VIEWS: Array<{ value: TeamView; label: string }> = [
  { value: "live", label: "Live" },
  { value: "chart", label: "Chart" },
];

function storedView(): string | null {
  try {
    return window.localStorage.getItem(TEAM_VIEW_KEY);
  } catch {
    return null;
  }
}

/** The view this device last chose, else Live on a wide screen; choosing one remembers it. */
export function useTeamView(): [TeamView, (view: TeamView) => void] {
  const [view, setView] = useState<TeamView>(() => teamViewFor(storedView(), window.innerWidth));
  const choose = (next: TeamView) => {
    setView(next);
    try {
      window.localStorage.setItem(TEAM_VIEW_KEY, next);
    } catch {
      // Storage can be refused (a private window): the choice lasts for this visit.
    }
  };
  return [view, choose];
}

export function TeamViewSwitch({ view, onChange }: { view: TeamView; onChange: (view: TeamView) => void }) {
  return (
    <div role="group" aria-label="How the team is shown">
      <Segmented value={view} onChange={onChange} options={VIEWS} />
    </div>
  );
}
