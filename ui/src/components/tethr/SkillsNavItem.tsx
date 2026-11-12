import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Boxes } from "lucide-react";
import { SidebarNavItem } from "../SidebarNavItem";
import { useCompany } from "../../context/CompanyContext";
import { tethrApi, tethrKeys, type TethrNotification } from "@/api/tethr";
import { usePageVisible } from "@/pages/tethr/chat/seen";

// Level-ups on the growth map, which is the Skills page since 2026-11-11 (Mark,
// 2026-11-10: "buzz me when I level up… maybe the sidebar?"). The server sends a
// bell notification (kind "level") when an area earns an unlock; until it's read,
// the sidebar's Skills item says "level up". Opening Skills reads them. Both
// share the bell's query.

const REFRESH_MS = 20_000;

function useNotifications(companyId: string) {
  return useQuery({
    queryKey: tethrKeys.notifications(companyId),
    queryFn: () => tethrApi.notifications(companyId),
    enabled: !!companyId,
    refetchInterval: REFRESH_MS,
  });
}

/** The level-ups nobody has read yet. */
export function unreadLevelUps(notifications: TethrNotification[] | undefined): TethrNotification[] {
  return (notifications ?? []).filter((n) => n.kind === "level" && !n.readAt);
}

export function TethrSkillsNavItem() {
  const { selectedCompanyId } = useCompany();
  const fresh = unreadLevelUps(useNotifications(selectedCompanyId ?? "").data).length;
  return <SidebarNavItem to="/growth-map" label="Skills" icon={Boxes} textBadge={fresh ? (fresh === 1 ? "level up" : `${fresh} level-ups`) : undefined} />;
}

/** While Skills is open in front of you, its level-ups are read. */
export function useLevelUpsSeen(companyId: string): void {
  const queryClient = useQueryClient();
  const visible = usePageVisible();
  const { data } = useNotifications(companyId);
  const sent = useRef(new Set<string>());
  useEffect(() => {
    if (!visible || !companyId) return;
    const fresh = unreadLevelUps(data).filter((n) => !sent.current.has(n.id));
    if (!fresh.length) return;
    for (const n of fresh) sent.current.add(n.id);
    void Promise.allSettled(fresh.map((n) => tethrApi.markNotificationRead(companyId, n.id))).then(() =>
      queryClient.invalidateQueries({ queryKey: tethrKeys.notifications(companyId) }),
    );
  }, [visible, data, companyId, queryClient]);
}
