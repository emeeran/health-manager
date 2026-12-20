import { LogOut, Moon, Sun } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import useSWR from "swr";
import { logout } from "../../lib/api/auth";
import { useEscClose } from "../../hooks/use-esc-close";
import { applyTheme, getInitialTheme, type Theme } from "../../lib/theme";
import type { User } from "../../lib/types/auth";
import { AppLogo } from "./app-logo";
import { NotificationBell } from "./notification-bell";
import { cn } from "../../lib/utils";

export function Header() {
  const navigate = useNavigate();
  const [theme, setTheme] = useState<Theme>(getInitialTheme);
  const [menuOpen, setMenuOpen] = useState(false);
  useEscClose(menuOpen, () => setMenuOpen(false));
  const { data: user } = useSWR<User>("/auth/me");

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  async function handleLogout() {
    setMenuOpen(false);
    try {
      await logout();
    } finally {
      navigate("/login", { replace: true });
    }
  }

  function toggleTheme() {
    // Quick light/dark toggle; the full four-theme picker lives in
    // Settings → General. Sepia/grey resolve to light here.
    setTheme((current) => (current === "dark" ? "light" : "dark"));
  }

  return (
    <header className="flex h-[calc(3.5rem+env(safe-area-inset-top))] shrink-0 items-center gap-3 border-b border-border bg-card px-3 pt-[env(safe-area-inset-top)] sm:px-4 md:h-16 md:pt-0">
      {/* Phones have no sidebar, so the brand sits in the header. */}
      <Link
        to="/"
        className="flex min-w-0 items-center gap-2 rounded-lg md:hidden"
        aria-label="Family Health Manager — home"
      >
        <AppLogo className="size-8 shrink-0" />
        <span className="truncate text-sm font-semibold">Health Manager</span>
      </Link>
      <div className="ml-auto flex items-center gap-1 sm:gap-2">
        <NotificationBell />
        <button
          type="button"
          onClick={toggleTheme}
          aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
          className="flex size-10 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          {theme === "dark" ? (
            <Sun className="size-5" aria-hidden />
          ) : (
            <Moon className="size-5" aria-hidden />
          )}
        </button>

        <div className="relative">
          <button
            type="button"
            onClick={() => setMenuOpen((open) => !open)}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            // The name is hidden on phones; keep it as the accessible name.
            aria-label={user?.username ?? "Account"}
            className="flex min-h-10 items-center gap-2 rounded-lg px-1.5 text-sm transition-colors hover:bg-muted sm:px-2"
          >
            <span
              className={cn(
                "flex size-7 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary",
              )}
            >
              {(user?.username ?? "?").charAt(0).toUpperCase()}
            </span>
            <span className="hidden font-medium sm:inline">
              {user?.username ?? "Account"}
            </span>
          </button>

          {menuOpen && (
            <>
              <div
                className="fixed inset-0 z-10"
                onClick={() => setMenuOpen(false)}
                aria-hidden
              />
              <div
                role="menu"
                className="absolute right-0 z-20 mt-1 w-44 rounded-lg border border-border bg-card py-1 shadow-lg"
              >
                <p className="px-3 py-1.5 text-xs text-muted-foreground">
                  {user ? `${user.username} · ${user.role}` : "Not signed in"}
                </p>
                <button
                  type="button"
                  role="menuitem"
                  onClick={handleLogout}
                  className="flex min-h-10 w-full items-center gap-2 px-3 text-sm text-danger transition-colors hover:bg-danger/10"
                >
                  <LogOut className="size-4" aria-hidden />
                  Logout
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
