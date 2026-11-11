import {
  LayoutDashboard,
  History,
  Search,
  Network,
  Boxes,
  GitBranch,
  Settings,
  MessagesSquare,
  TrendingUp,
  Sprout,
  HardDrive,
  Wallet,
  Plug,
  KeyRound,
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { NavLink } from "@/lib/router";
import { SidebarSection } from "./SidebarSection";
import { SidebarNavItem } from "./SidebarNavItem";
import { TethrSetupNavItem } from "./tethr/SetupNavItem";
import { TethrNeedsYouNavItem } from "./tethr/NeedsYouNavItem";
import { TethrGrowthMapNavItem } from "./tethr/GrowthMapNavItem";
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
          {/* Tethr: the chat is the main way in, so it leads; no "New Issue" here
              (Mark, 2026-11-10). What needs you comes right after it, above Dashboard. */}
          <TethrSetupNavItem />
          <SidebarNavItem to="/chat" label="Chat" icon={MessagesSquare} />
          <TethrNeedsYouNavItem />
          <SidebarNavItem to="/dashboard" label="Dashboard" icon={LayoutDashboard} liveCount={liveRunCount} />
          {/* Inbox removed (see DECISIONS.md): its Approve bypassed Tethr gating —
              the Queue is the single approval surface. /inbox redirects there. */}
          <PluginSlotOutlet
            slotTypes={["sidebar"]}
            context={pluginContext}
            className="flex flex-col gap-0.5"
            itemClassName="text-[13px] font-medium"
            missingBehavior="placeholder"
          />
        </div>

        {/* Tethr operate surfaces (see DECISIONS.md "Core changes") */}
        <SidebarSection label="Operate">
          <SidebarNavItem to="/growth" label="Growth" icon={TrendingUp} />
          <TethrGrowthMapNavItem />
          <SidebarNavItem to="/learning" label="Learning" icon={Sprout} />
          <SidebarNavItem to="/company-view" label="Company" icon={Network} />
          <SidebarNavItem to="/drive" label="Drive" icon={HardDrive} />
          <SidebarNavItem to="/budgets" label="Budgets" icon={Wallet} />
          <SidebarNavItem to="/audit" label="Activity" icon={History} />
          <SidebarNavItem to="/tethr-settings" label="Integrations" icon={Plug} />
          <SidebarNavItem to="/environment" label="Environment" icon={KeyRound} />
        </SidebarSection>

        {/* Tethr: no "Work" section (Mark, 2026-11-10: "the work tabs aren't really needed").
            Goals, tasks (Issues) and schedules (Routines) open from the Growth page; Projects
            shows only once a company has one. See DECISIONS.md "Core changes". */}
        {showWorkspacesLink ? (
          <SidebarSection label="Work">
            <SidebarNavItem to="/workspaces" label="Workspaces" icon={GitBranch} />
          </SidebarSection>
        ) : null}

        {hasProjects ? <SidebarProjects /> : null}

        <SidebarAgents />

        <SidebarSection label="Company">
          <SidebarNavItem to="/skills" label="Skills" icon={Boxes} />
          <SidebarNavItem to="/company/settings" label="Settings" icon={Settings} />
        </SidebarSection>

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
