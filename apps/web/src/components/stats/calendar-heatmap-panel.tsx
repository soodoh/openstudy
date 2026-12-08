import type { StudyDay } from "@openstudy/domain";
import { addStudyDays, diffStudyDays, getStudyDayWeekday } from "@openstudy/scheduler";
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import type { CalendarHeatmap } from "../../server/runtime-registry";

const weekdays = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const monthName = new Intl.DateTimeFormat("en", { month: "short", timeZone: "UTC" });
const number = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const activityColors = [
  "border border-border bg-muted",
  "bg-emerald-200 dark:bg-emerald-950",
  "bg-emerald-400 dark:bg-emerald-800",
  "bg-emerald-600 dark:bg-emerald-600",
  "bg-emerald-800 dark:bg-emerald-400",
] as const;
const arrowOffsets: Readonly<Record<string, number>> = {
  ArrowUp: -1,
  ArrowDown: 1,
  ArrowLeft: -7,
  ArrowRight: 7,
};

function formatDayActivity({
  reviewCount,
  durationMs,
}: {
  reviewCount: number;
  durationMs: number;
}) {
  return `${number.format(reviewCount)} ${reviewCount === 1 ? "Review" : "Reviews"} · ${number.format(durationMs / 1_000)} s`;
}

interface DayAnchor {
  readonly button: HTMLButtonElement;
  readonly index: number;
}

function HeatmapDays({ heatmap }: { readonly heatmap: CalendarHeatmap }) {
  const days = useMemo(() => {
    const activeDays = new Map(heatmap.activeDays.map((day) => [day.studyDay, day]));
    return Array.from(
      { length: diffStudyDays(heatmap.firstDay, heatmap.lastDay) + 1 },
      (_, index) => {
        const studyDay = addStudyDays(heatmap.firstDay, index);
        return (
          activeDays.get(studyDay) ?? { studyDay, reviewCount: 0, durationMs: 0, level: 0 as const }
        );
      },
    );
  }, [heatmap]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const selected = days[selectedIndex] ?? days[0];
  const rowOffset = weekdays.indexOf(getStudyDayWeekday(heatmap.firstDay));
  const frameRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const dismissedDayButton = useRef<HTMLButtonElement>(null);
  const tooltipId = useId();
  const [focusedDay, setFocusedDay] = useState<DayAnchor>();
  const [hoveredDay, setHoveredDay] = useState<DayAnchor>();
  const anchor = hoveredDay ?? focusedDay;
  const [position, setPosition] = useState<{ x: number; y: number }>();
  const tooltipDay = anchor && position && days[anchor.index];

  useEffect(() => {
    if (!anchor) return;
    const dismiss = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      dismissedDayButton.current = anchor.button;
      setHoveredDay(undefined);
      setFocusedDay(undefined);
    };
    document.addEventListener("keydown", dismiss, true);
    return () => document.removeEventListener("keydown", dismiss, true);
  }, [anchor]);

  function positionTooltip(button: HTMLButtonElement) {
    const frame = frameRef.current?.getBoundingClientRect();
    const scroll = scrollRef.current?.getBoundingClientRect();
    if (!frame || !scroll) return;
    const cell = button.getBoundingClientRect();
    const center = cell.left + cell.width / 2;
    setPosition(
      center >= scroll.left && center <= scroll.right
        ? { x: center - frame.left, y: cell.bottom - frame.top }
        : undefined,
    );
  }

  function moveFocus(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const offset = arrowOffsets[event.key];
    if (offset === undefined) return;
    event.preventDefault();
    const next = event.currentTarget.parentElement?.children[index + offset];
    if (next instanceof HTMLButtonElement) next.focus();
  }

  return (
    <>
      <div ref={frameRef} className="relative">
        <div
          ref={scrollRef}
          className="max-w-full overflow-x-auto pb-2"
          onScroll={() => {
            if (anchor) positionTooltip(anchor.button);
          }}
        >
          <div className="grid w-max grid-cols-[auto_auto] gap-2 text-xs text-muted-foreground">
            <div
              aria-hidden="true"
              className="col-start-2 row-start-1 grid auto-cols-[1rem] grid-flow-col gap-1"
            >
              {days.map(({ studyDay }, index) =>
                studyDay.endsWith("-01") ? (
                  <span
                    key={studyDay}
                    style={{ gridColumn: Math.floor((index + rowOffset) / 7) + 1 }}
                  >
                    {monthName.format(Date.parse(studyDay))}
                  </span>
                ) : null,
              )}
            </div>
            <div
              aria-hidden="true"
              className="col-start-1 row-start-2 grid grid-rows-[repeat(7,1rem)] gap-1"
            >
              <span className="row-start-1">Mon</span>
              <span className="row-start-3">Wed</span>
              <span className="row-start-5">Fri</span>
            </div>
            <fieldset
              aria-label="Study Days (use the arrow keys to navigate)"
              className="col-start-2 row-start-2 grid auto-cols-[1rem] grid-flow-col grid-rows-[repeat(7,1rem)] gap-1"
            >
              {/* Day cells keep the 1rem grid on touch screens (opting out of the 44px
                  touch-target floor); the year's days fit only as a dense grid. */}
              {days.map(({ studyDay, level }, index) => (
                <button
                  key={studyDay}
                  type="button"
                  aria-label={studyDay}
                  aria-pressed={index === selectedIndex}
                  aria-describedby={tooltipDay && anchor?.index === index ? tooltipId : undefined}
                  tabIndex={index === selectedIndex ? 0 : -1}
                  className={`size-4 min-h-0 min-w-0 rounded-sm outline-offset-1 aria-pressed:outline aria-pressed:outline-foreground focus-visible:outline-2 ${activityColors[level]}`}
                  style={{
                    gridRow: ((index + rowOffset) % 7) + 1,
                    gridColumn: Math.floor((index + rowOffset) / 7) + 1,
                  }}
                  onClick={() => setSelectedIndex(index)}
                  onFocus={(event) => {
                    setSelectedIndex(index);
                    const button = event.currentTarget;
                    if (button.matches(":focus-visible")) {
                      setHoveredDay(undefined);
                      setFocusedDay({ button, index });
                      positionTooltip(button);
                    }
                  }}
                  onBlur={() => setFocusedDay(undefined)}
                  onPointerEnter={(event) => {
                    if (event.pointerType !== "touch") dismissedDayButton.current = null;
                  }}
                  onPointerMove={(event) => {
                    // A scroll can move a day under a stationary pointer.
                    if (
                      event.pointerType === "touch" ||
                      dismissedDayButton.current === event.currentTarget ||
                      hoveredDay?.index === index
                    )
                      return;
                    setSelectedIndex(index);
                    setHoveredDay({ button: event.currentTarget, index });
                    positionTooltip(event.currentTarget);
                  }}
                  onPointerLeave={(event) => {
                    if (
                      event.relatedTarget instanceof Node &&
                      tooltipRef.current?.contains(event.relatedTarget)
                    )
                      return;
                    setHoveredDay(undefined);
                    if (focusedDay) positionTooltip(focusedDay.button);
                  }}
                  onKeyDown={(event) => moveFocus(event, index)}
                />
              ))}
            </fieldset>
          </div>
        </div>
        {position && tooltipDay ? (
          <div
            ref={tooltipRef}
            id={tooltipId}
            role="tooltip"
            className="absolute z-10 w-48 max-w-full rounded-md border border-border bg-popover px-2 py-1 text-center text-xs text-popover-foreground shadow-sm"
            style={{ left: `clamp(0px, ${position.x}px - 6rem, 100% - 12rem)`, top: position.y }}
            onPointerEnter={(event) => {
              if (event.pointerType !== "touch") setHoveredDay(anchor);
            }}
            onPointerLeave={() => {
              setHoveredDay(undefined);
              if (focusedDay) positionTooltip(focusedDay.button);
            }}
          >
            {formatDayActivity(tooltipDay)}
          </div>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm">
        {selected ? (
          <p aria-live="polite">
            <time dateTime={selected.studyDay}>{selected.studyDay}</time>
            {" · "}
            <span>{formatDayActivity(selected)}</span>
          </p>
        ) : null}
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          <span className="mr-1">No Reviews</span>
          {activityColors.map((color) => (
            <span key={color} aria-hidden="true" className={`size-3 rounded-sm ${color}`} />
          ))}
          <span className="ml-1">More Reviews</span>
        </div>
      </div>
    </>
  );
}

export function CalendarHeatmapPanel({
  heatmap,
  currentStudyDay,
  onYearChange,
}: {
  readonly heatmap: CalendarHeatmap;
  readonly currentStudyDay: StudyDay;
  readonly onYearChange: (year: number) => void;
}) {
  const currentYear = Number(currentStudyDay.slice(0, 4));
  return (
    <section
      aria-labelledby="calendar-heatmap-heading"
      className="min-w-0 space-y-4 rounded-xl border border-border bg-card p-4 sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="calendar-heatmap-heading" className="text-xl font-semibold">
          Calendar Heatmap
        </h2>
        <div className="flex items-center gap-3">
          <button
            type="button"
            aria-label="Previous year"
            disabled={heatmap.year <= 100}
            className="rounded-md border border-border px-3 py-1 disabled:opacity-40"
            onClick={() => onYearChange(heatmap.year - 1)}
          >
            ‹
          </button>
          <output aria-label="Heatmap year" className="font-semibold tabular-nums">
            {heatmap.year}
          </output>
          <button
            type="button"
            aria-label="Next year"
            disabled={heatmap.year >= currentYear}
            className="rounded-md border border-border px-3 py-1 disabled:opacity-40"
            onClick={() => onYearChange(heatmap.year + 1)}
          >
            ›
          </button>
        </div>
      </div>
      <HeatmapDays key={heatmap.year} heatmap={heatmap} />
      <dl className="grid grid-cols-2 gap-3 border-t border-border pt-4 sm:grid-cols-3">
        <div>
          <dt className="text-sm text-muted-foreground">Current Streak</dt>
          <dd className="font-semibold tabular-nums">
            {number.format(heatmap.currentStreak)} days
          </dd>
        </div>
        <div>
          <dt className="text-sm text-muted-foreground">Longest Streak</dt>
          <dd className="font-semibold tabular-nums">
            {number.format(heatmap.longestStreak)} days
          </dd>
        </div>
        <div className="col-span-2 sm:col-span-1">
          <dt className="text-sm text-muted-foreground">Daily Average</dt>
          <dd>
            <span className="font-semibold tabular-nums">
              {number.format(heatmap.dailyAverage)}
            </span>{" "}
            <span className="text-sm text-muted-foreground">
              Reviews per displayed Study Day, including zero days
            </span>
          </dd>
        </div>
      </dl>
    </section>
  );
}
