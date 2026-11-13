import type { ReactNode } from "react";
import type { TethrRight } from "@/api/tethr";
import { lacksRight } from "@/lib/tethr-rights";
import { useCompany } from "../../context/CompanyContext";
import { useMe } from "./useMe";

/** Shows its children only to someone who holds the right (phase 31). The server enforces it either way. */
export function IfRight({ right, children }: { right: TethrRight; children: ReactNode }) {
  const { selectedCompanyId } = useCompany();
  return lacksRight(useMe(selectedCompanyId), right) ? null : <>{children}</>;
}
