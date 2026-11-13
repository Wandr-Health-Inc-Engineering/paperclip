import { useQuery } from "@tanstack/react-query";
import { tethrApi, tethrKeys, type TethrMe } from "@/api/tethr";

/** Who is using the app, their role and what they may do (phase 31). Undefined while it loads. */
export function useMe(companyId: string | null | undefined): TethrMe | undefined {
  const { data } = useQuery({
    queryKey: tethrKeys.me(companyId ?? ""),
    queryFn: () => tethrApi.me(companyId!),
    enabled: !!companyId,
    staleTime: 60_000,
  });
  return data;
}
