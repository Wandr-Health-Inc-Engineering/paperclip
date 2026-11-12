import {
  Search,
  Network,
  Brain,
  GitBranch,
  MessagesSquare,
  ChartColumn,
  Sprout,
  HardDrive,
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { NavLink } from "@/lib/router";
import { SidebarSection } from "./SidebarSection";
import { SidebarNavItem } from "./SidebarNavItem";
import { TethrSetupNavItem } from "./tethr/SetupNavItem";
import { TethrNeedsYouNavItem } from "./tethr/NeedsYouNavItem";
import { TethrSettingsNavGroup } from "./tethr/SettingsNavGroup";
import { TethrSkillsNavItem } from "./tethr/SkillsNavItem";
import { projectsApi } from "../api/projects";
import { SidebarProjects } from "./SidebarProjects";
import { SidebarAgents } from "./SidebarAgents";
import { useCompany } from "../context/CompanyContext";
import { heartbeatsApi } from "../api/heartbeats";
import { instanceSettingsApi } from "../api/instanceSettings";
import { queryKeys } from "../lib/queryKeys";
import { Button } from "@/components/ui/button";
import { PluginSlotOutlet } from "@/plugins/slots";
import { SidebarCompanyMenu } from "./SidebarCompanyMenu";

export function Sidebar() {
  const { selectedCompanyId, selectedCompany } = useCompany();
  const { data: experimentalSettings } = useQuery({
    queryKey: queryKeys.instance.experimentalSettings,
    queryFn: () => instanceSettingsApi.getExperimental(),
  });
  const { data: liveRuns } = useQuery({
    queryKey: queryKeys.liveRuns(selectedCompanyId!),
    queryFn: () => heartbeatsApi.liveRunsForCompany(selectedCompanyId!),
    enabled: !!selectedCompanyId,
    refetchInterval: 10_000,
  });
  const liveRunCount = liveRuns?.length ?? 0;
  // Same query (and key) as SidebarProjects, so this adds no request of its own.
  const { data: projects } = useQuery({
    queryKey: queryKeys.projects.list(selectedCompanyId!),
    queryFn: () => projectsApi.list(selectedCompanyId!),
    enabled: !!selectedCompanyId,
  });
  const hasProjects = (projects ?? []).some((p) => !p.archivedAt);
  const showWorkspacesLink = experimentalSettings?.enableIsolatedWorkspaces === true;

  const pluginContext = {
    companyId: selectedCompanyId,
    companyPrefix: selectedCompany?.issuePrefix ?? null,
  };

  return (
    <aside className="w-full h-full min-h-0 border-r border-border bg-background flex flex-col">
      {/* Top bar: Company name (bold) + Search — aligned with top sections (no visible border) */}
      <div className="flex items-center gap-1 px-3 h-12 shrink-0">
        <SidebarCompanyMenu />
        <Button
          asChild
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground shrink-0"
          aria-label="Search"
          title="Search"
        >
          <NavLink to="/search">
            <Search className="h-4 w-4" />
          </NavLink>
        </Button>
      </div>

      <nav className="flex-1 min-h-0 overflow-y-auto scrollbar-auto-hide flex flex-col gap-4 px-3 py-2">
        <div className="flex flex-col gap-0.5">
          {/* Tethr (Mark, 2026-11-11: regrouped from 23 rows; see DECISIONS.md "Core changes").
              The chat leads, then what needs you, the growth board, the team and the files.
              Dashboard left the sidebar (⌘K still opens it); the growth map is Skills, under Knowledge;
              Inbox was retired earlier (its Approve bypassed tethr's gate; /inbox goes to Needs you). */}
          <TethrSetupNavItem />
          <SidebarNavItem to="/chat" label="Chat" icon={MessagesSquare} />
          <TethrNeedsYouNavItem />
          {/* "Analytics" (Mark, 2026-11-11: "growth should be called analytics"): the goals' numbers and the work. */}
          <SidebarNavItem to="/growth" label="Analytics" icon={ChartColumn} />
          <SidebarNavItem to="/company-view" label="Team" icon={Network} liveCount={liveRunCount} />
          <SidebarNavItem to="/drive" label="Drive" icon={HardDrive} />
          <PluginSlotOutlet
            slotTypes={["sidebar"]}
            context={pluginContext}
            className="flex flex-col gap-0.5"
            itemClassName="text-[13px] font-medium"
            missingBehavior="placeholder"
          />
        </div>

        {/* Tethr: no "Work" section (Mark, 2026-11-10: "the work tabs aren't really needed").
            Goals, tasks (Issues) and schedules (Routines) open from the Analytics page; Projects
            shows only once a company has one. See DECISIONS.md "Core changes". */}
        {showWorkspacesLink ? (
          <SidebarSection label="Work">
            <SidebarNavItem to="/workspaces" label="Workspaces" icon={GitBranch} />
          </SidebarSection>
        ) : null}

        {hasProjects ? <SidebarProjects /> : null}

        <SidebarAgents />

        {/* What tethr knows: its memory, what Sage studies, and its skills by growth area (the
            growth map, 2026-11-11; Paperclip's own skills library opens from that page). */}
        <SidebarSection label="Knowledge">
          <SidebarNavItem to="/memory" label="Memory" icon={Brain} />
          <SidebarNavItem to="/learning" label="Learning" icon={Sprout} />
          <TethrSkillsNavItem />
        </SidebarSection>

        {/* Integrations, budgets, activity, environment and company settings, folded away. */}
        <TethrSettingsNavGroup />

        <PluginSlotOutlet
          slotTypes={["sidebarPanel"]}
          context={pluginContext}
          className="flex flex-col gap-3"
          itemClassName="rounded-lg border border-border p-3"
          missingBehavior="placeholder"
        />
      </nav>
    </aside>
  );
}
