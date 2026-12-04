import { THEME_PREFERENCES, type ThemePreference } from "@openstudy/ui/lib/theme";
import { cn } from "@openstudy/ui/lib/utils";
import { useId } from "react";
import { useTheme } from "./theme-provider";

const LABELS: Record<ThemePreference, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

export interface ThemeSwitcherProps {
  readonly className?: string;
  readonly label?: string;
  readonly compact?: boolean;
}

export function ThemeSwitcher({
  className,
  label = "Theme preference",
  compact = false,
}: ThemeSwitcherProps) {
  const { preference, setPreference } = useTheme();
  const groupName = useId();

  return (
    <fieldset
      aria-label={label}
      data-slot="theme-switcher"
      className={cn(
        "inline-flex items-center rounded-md border border-border bg-muted p-0.5",
        className,
      )}
    >
      {THEME_PREFERENCES.map((option) => {
        const selected = preference === option;
        return (
          <label
            key={option}
            className={cn(
              "relative inline-flex cursor-pointer items-center justify-center rounded-sm font-medium transition-colors has-[:focus-visible]:outline-none has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
              compact ? "min-h-9 px-2.5 text-xs" : "min-h-11 min-w-11 px-3 text-sm",
              selected
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <input
              type="radio"
              name={groupName}
              value={option}
              checked={selected}
              onChange={() => setPreference(option)}
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            />
            <span>{LABELS[option]}</span>
          </label>
        );
      })}
    </fieldset>
  );
}
