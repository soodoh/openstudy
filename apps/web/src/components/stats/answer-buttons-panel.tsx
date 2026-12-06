import { RATING_LABELS, type ReviewRating } from "@openstudy/domain";
import type { AnswerButtons } from "../../server/runtime-registry";

const groupLabels = {
  learning: "Learning",
  young: "Young",
  mature: "Mature",
} as const satisfies Record<keyof AnswerButtons, string>;
const groupKeys = Object.keys(groupLabels) as (keyof AnswerButtons)[];
const ratings = [1, 2, 3, 4] as const satisfies readonly ReviewRating[];
const number = new Intl.NumberFormat("en");
const percent = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 1 });

function formatRate(count: number, total: number) {
  return total === 0 ? "—" : percent.format(count / total);
}

export function AnswerButtonsPanel({ counts }: { readonly counts: AnswerButtons }) {
  const groups = groupKeys.map((key) => {
    const ratings = counts[key];
    const passed = ratings[2] + ratings[3] + ratings[4];
    return { key, ratings, passed, total: ratings[1] + passed };
  });

  return (
    <section
      aria-labelledby="answer-buttons-heading"
      className="min-w-0 space-y-4 rounded-xl border border-border bg-card p-4 sm:p-6"
    >
      <h2 id="answer-buttons-heading" className="text-xl font-semibold">
        Answer Buttons
      </h2>
      {groups.every(({ total }) => total === 0) ? (
        <p className="text-sm text-muted-foreground">No rated Reviews in this scope and window.</p>
      ) : null}
      <table className="w-full border-collapse text-left text-xs sm:text-sm">
        <caption className="pb-2 text-left text-sm text-muted-foreground">
          Counts and share of rated Reviews. Pass % includes Hard, Good, and Easy.
        </caption>
        <thead>
          <tr>
            <th scope="col" className="py-2 pr-1 font-medium">
              Answer
            </th>
            {groupKeys.map((key) => (
              <th key={key} scope="col" className="px-1 py-2 text-right font-medium">
                {groupLabels[key]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ratings.map((rating) => (
            <tr key={rating} className="border-t border-border">
              <th scope="row" className="py-2 pr-1 font-medium">
                {RATING_LABELS[rating]}
              </th>
              {groups.map(({ key, ratings, total }) => (
                <td key={key} className="px-1 py-2 text-right tabular-nums">
                  <span className="block font-semibold">{number.format(ratings[rating])}</span>
                  <span className="block text-muted-foreground">
                    {formatRate(ratings[rating], total)}
                  </span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t border-border">
            <th scope="row" className="py-2 pr-1 font-medium">
              Pass %
            </th>
            {groups.map(({ key, passed, total }) => (
              <td key={key} className="px-1 py-2 text-right font-semibold tabular-nums">
                {formatRate(passed, total)}
              </td>
            ))}
          </tr>
        </tfoot>
      </table>
    </section>
  );
}
