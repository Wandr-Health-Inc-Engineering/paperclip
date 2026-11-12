import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, History, KeyRound, Plug, Settings, Wallet, type LucideIcon } from "lucide-react";
import { accessApi } from "@/api/access";
import { queryKeys } from "@/lib/queryKeys";
import { useLocation } from "@/lib/router";
import { cn } from "@/lib/utils";
import { SidebarNavItem } from "../SidebarNavItem";

// The sidebar's settings, folded away under one heading (Mark, 2026-11-11: the
// sidebar had 23 rows and half of Operate was admin). Integrations, budgets, the
// activity log, the environment file (instance admins only: nobody else can open
// it) and the company's own settings. Folded until opened; the choice is kept per
// browser, and it opens by itself while you're on one of its pages, so you can
// always see where you are.

const STORE_KEY = "tethr.sidebar.settingsOpen";

interface Item {
  to: string;
  label: string;
  icon: LucideIcon;
  adminOnly?: boolean;
}

export const SETTINGS_NAV_ITEMS: Item[] = [
  { to: "/tethr-settings", label: "Integrations", icon: Plug },
  { to: "/budgets", label: "Budgets", icon: Wallet },
  { to: "/audit", label: "Activity", icon: History },
  { to: "/environment", label: "Environment", icon: KeyRound, adminOnly: true },
  { to: "/company/settings", label: "Company settings", icon: Settings },
];

function readOpen(): boolean {
  try {
    return window.localStorage.getItem(STORE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeOpen(open: boolean) {
  try {
    window.localStorage.setItem(STORE_KEY, open ? "1" : "0");
  } catch {
    // A browser that won't store it just starts folded next time.
  }
}

/** Is this page one of the group's? Paths carry the company prefix (/WD/budgets). */
export function inSettingsGroup(pathname: string): boolean {
  const rest = `/${pathname.split("/").filter(Boolean).slice(1).join("/")}`;
  return SETTINGS_NAV_ITEMS.some((item) => rest === item.to || rest.startsWith(`${item.to}/`));
}

export function TethrSettingsNavGroup() {
  const { pathname } = useLocation();
  const [stored, setStored] = useState(readOpen);
  const here = inSettingsGroup(pathname);
  const open = stored || here;
  const { data: access } = useQuery({
    queryKey: queryKeys.access.currentBoardAccess,
    queryFn: () => accessApi.getCurrentBoardAccess(),
    retry: false,
    staleTime: 60_000,
  });
  const items = SETTINGS_NAV_ITEMS.filter((item) => !item.adminOnly || access?.isInstanceAdmin === true);
  const toggle = () => {
    const next = !open;
    setStored(next);
    writeOpen(next);
  };
  return (
    <div>
      <div className="px-3 py-1.5">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          className="tethr-touch-sized flex min-h-6 w-full items-center gap-1 rounded-md px-1 py-0.5 text-left outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="text-[10px] font-medium uppercase tracking-widest font-mono text-muted-foreground/60">Settings</span>
          <ChevronRight className={cn("ml-auto h-3 w-3 shrink-0 text-muted-foreground/60 transition-transform", open && "rotate-90")} aria-hidden="true" />
        </button>
      </div>
      {open ? (
        <div className="mt-0.5 flex flex-col gap-0.5">
          {items.map((item) => (
            <SidebarNavItem key={item.to} to={item.to} label={item.label} icon={item.icon} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
