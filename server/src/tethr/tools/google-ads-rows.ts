// Reading Google Ads' REST rows (pure). The API answers in camelCase
// (costMicros) where GAQL names fields in snake_case (cost_micros).

const camel = (name: string) => name.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());

/** A field of a REST row by its GAQL name (snake_case). The API answers in camelCase (costMicros), so both are tried. */
export function field(row: unknown, name: string): unknown {
  if (!row || typeof row !== "object") return undefined;
  const r = row as Record<string, unknown>;
  return r[name] ?? r[camel(name)];
}

/** A nested field by its GAQL path ("ad_group_ad.ad.final_urls"). */
export function path(row: unknown, dotted: string): unknown {
  return dotted.split(".").reduce<unknown>((o, k) => field(o, k), row);
}

export function microsToAmount(micros: number | string | undefined): number {
  return (Number(micros) || 0) / 1_000_000;
}

/** The last `days` days, as GAQL dates. */
export function dateRange(days: number, now = new Date()): { startDate: string; endDate: string } {
  const start = new Date(now.getTime() - days * 24 * 3600 * 1000);
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  return { startDate: fmt(start), endDate: fmt(now) };
}
