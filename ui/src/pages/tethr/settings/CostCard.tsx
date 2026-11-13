import { useQuery } from "@tanstack/react-query";
import { tethrApi, tethrKeys, type TethrCostBucket } from "@/api/tethr";
import { MonoTag } from "@/components/tethr/primitives";
import { bucketAmount, bucketDetail, costHeadline, unpricedNote, usd } from "@/lib/tethr-model-choice";

// Integrations → "What this would cost" (phase 29.1): this week's turns priced
// at API rates, by agent, by kind of work and by model. An estimate of an API
// key's bill; a subscription isn't charged per turn.

const DAYS = 7;

export function CostCard({ companyId }: { companyId: string }) {
  const { data, isError } = useQuery({ queryKey: tethrKeys.usageCost(companyId, DAYS), queryFn: () => tethrApi.usageCost(companyId, DAYS) });
  const note = data ? unpricedNote(data.total) : null;
  return (
    <section className="space-y-2">
      <div className="px-1">
        <MonoTag>what this would cost</MonoTag>
      </div>
      <div className="tethr-panel space-y-4 px-4 py-4">
        {isError ? <p className="text-[12.5px] tethr-text-3">Couldn't work out the cost just now.</p> : null}
        {data ? (
          <>
            <div className="space-y-1">
              <p className="tethr-figure text-[30px] leading-none">{usd(data.total.apiUsd)}</p>
              <p className="text-[13.5px]">{costHeadline(data)}</p>
              <p className="text-[12px] leading-snug text-muted-foreground">
                An estimate of what an API key would be charged for the same work, cache reads and writes included. Your subscription isn't charged per turn.
              </p>
              {note ? <p className="text-[12px] leading-snug tethr-text-3">{note}</p> : null}
            </div>
            {data.total.turns ? (
              <div className="grid gap-4 sm:grid-cols-3">
                <Breakdown title="By agent" buckets={data.byAgent} />
                <Breakdown title="By kind of work" buckets={data.byJob} />
                <Breakdown title="By model" buckets={data.byModel} />
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}

function Breakdown({ title, buckets }: { title: string; buckets: TethrCostBucket[] }) {
  return (
    <div className="min-w-0 space-y-1.5">
      <p className="tethr-eyebrow">{title}</p>
      <ul className="space-y-1.5">
        {buckets.map((b) => (
          <li key={b.key} className="flex items-baseline justify-between gap-2">
            <span className="min-w-0">
              <span className="block truncate text-[12.5px]">{b.label}</span>
              <span className="block truncate text-[11px] tethr-text-3">{bucketDetail(b)}</span>
            </span>
            <span className="shrink-0 font-mono text-[12px] tabular-nums">{bucketAmount(b)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
