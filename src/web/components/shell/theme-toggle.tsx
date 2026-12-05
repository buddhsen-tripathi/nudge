import { Moon, Sun } from "@phosphor-icons/react";
import { setTheme, useDarkMode } from "@/lib/theme";
import { cn } from "@/lib/utils";

export function ThemeToggle({ className, collapsed }: { className?: string; collapsed?: boolean }) {
  const dark = useDarkMode();
  return (
    <button
      type="button"
      onClick={() => setTheme(!dark)}
      aria-label="Toggle theme"
      title={collapsed ? (dark ? "Dark mode" : "Light mode") : undefined}
      className={cn(
        "inline-flex h-9 w-full items-center gap-3 rounded-sm px-3 py-2.5 text-sm text-sidebar-foreground/70 transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        collapsed && "justify-center px-0",
        className,
      )}
    >
      {dark ? <Moon className="h-4 w-4 shrink-0" /> : <Sun className="h-4 w-4 shrink-0" />}
      {!collapsed && <span>{dark ? "Dark" : "Light"} mode</span>}
    </button>
  );
}
