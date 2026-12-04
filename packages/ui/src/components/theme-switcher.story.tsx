import { ThemeProvider } from "./theme-provider";
import { ThemeSwitcher } from "./theme-switcher";

export function Interactive() {
  return (
    <ThemeProvider>
      <div className="p-6">
        <ThemeSwitcher />
      </div>
    </ThemeProvider>
  );
}
