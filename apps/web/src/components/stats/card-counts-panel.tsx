import type { CardCounts } from "../../server/runtime-registry";

const number = new Intl.NumberFormat("en");
const percent = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 1 });
const buckets = {
  suspended: "Suspended",
  buried: "Buried",
  new: "New",
  learning: "Learning",
  young: "Young",
  mature: "Mature",
} as const satisfies Record<keyof CardCounts["countsByBucket"], string>;
const bucketKeys = Object.keys(buckets) as (keyof typeof buckets)[];

export function CardCountsPanel({ counts }: { readonly counts: CardCounts }) {
  return (
    <section
      aria-labelledby="card-counts-heading"
      className="min-w-0 space-y-4 rounded-xl border border-border bg-card p-4 sm:p-6"
    >
      <h2 id="card-counts-heading" className="text-xl font-semibold">
        Card Counts
      </h2>
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm tabular-nums">
        <p>Active Cards: {number.format(counts.totalCards)}</p>
        <p>Distinct Notes: {number.format(counts.totalNotes)}</p>
      </div>
      {counts.totalCards === 0 ? (
        <p className="text-sm text-muted-foreground">No active Cards in this scope.</p>
      ) : null}
      <table className="w-full text-sm">
        <thead className="text-muted-foreground">
          <tr>
            <th scope="col" className="pb-2 text-left font-medium">
              Scheduling State
            </th>
            <th scope="col" className="pb-2 pl-2 text-right font-medium">
              Count
            </th>
            <th scope="col" className="pb-2 pl-2 text-right font-medium">
              Share of Cards
            </th>
          </tr>
        </thead>
        <tbody>
          {bucketKeys.map((bucket) => {
            const count = counts.countsByBucket[bucket];
            return (
              <tr key={bucket} className="border-t border-border">
                <th scope="row" className="py-2 text-left font-medium">
                  {buckets[bucket]}
                </th>
                <td className="py-2 pl-2 text-right tabular-nums">{number.format(count)}</td>
                <td className="py-2 pl-2 text-right tabular-nums">
                  {counts.totalCards === 0 ? "—" : percent.format(count / counts.totalCards)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="text-sm text-muted-foreground">
        Relearning: {number.format(counts.relearningCount)} (included in Learning)
      </p>
    </section>
  );
}
