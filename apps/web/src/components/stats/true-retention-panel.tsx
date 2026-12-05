import type { TrueRetention } from "../../server/runtime-registry";

const windows = [
  { key: "today", label: "Today" },
  { key: "7d", label: "7d" },
  { key: "30d", label: "30d" },
  { key: "365d", label: "365d" },
  { key: "all", label: "All time" },
] as const;
const columns = [
  { key: "young", label: "Young" },
  { key: "mature", label: "Mature" },
  { key: "total", label: "Total" },
] as const;
const number = new Intl.NumberFormat("en");
const percent = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 1 });

export function TrueRetentionPanel({ retention }: { readonly retention: TrueRetention }) {
  return (
    <section
      aria-labelledby="true-retention-heading"
      className="min-w-0 space-y-4 rounded-xl border border-border bg-card p-4 sm:p-6"
    >
      <div>
        <h2 id="true-retention-heading" className="text-xl font-semibold">
          True Retention
        </h2>
        {retention.desiredRetention !== null ? (
          <p className="mt-1 text-sm text-muted-foreground">
            Desired retention: {percent.format(retention.desiredRetention)}
          </p>
        ) : null}
      </div>
      <table className="w-full border-collapse text-left text-xs sm:text-sm">
        <caption className="pb-2 text-left text-sm text-muted-foreground">
          Pass % and passed / total for interday Reviews.
        </caption>
        <thead>
          <tr>
            <th scope="col" className="py-2 pr-1 font-medium">
              Window
            </th>
            {columns.map(({ key, label }) => (
              <th key={key} scope="col" className="px-1 py-2 text-right font-medium">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {windows.map(({ key: window, label }) => (
            <tr key={window} className="border-t border-border">
              <th scope="row" className="py-2 pr-1 font-medium">
                {label}
              </th>
              {columns.map(({ key }) => {
                const { passed, total } = retention.windows[window][key];
                return (
                  <td key={key} className="px-1 py-2 text-right tabular-nums">
                    <span className="block font-semibold">
                      {total === 0 ? "—" : percent.format(passed / total)}
                    </span>
                    <span className="block text-muted-foreground">
                      {number.format(passed)} / {number.format(total)}
                    </span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
