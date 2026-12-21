import {
  ChevronRight,
  Database,
  LogOut,
  Settings,
  Stethoscope,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import useSWR from "swr";
import { logout } from "../../lib/api/auth";
import { useI18n } from "../../lib/i18n";
import {
  applyTheme,
  getInitialTheme,
  THEMES,
  type Theme,
} from "../../lib/theme";
import type { User } from "../../lib/types/auth";
import { cn } from "../../lib/utils";
import { BottomSheet } from "./bottom-sheet";

const LINKS = [
  { to: "/providers", labelKey: "providers", icon: Stethoscope },
  { to: "/data-hygiene", labelKey: "dataHygiene", icon: Database },
  { to: "/settings", labelKey: "settings", icon: Settings },
] as const;

/** Paths reached through More, so its tab shows as active on them. */
export const MORE_PATHS = LINKS.map((link) => link.to);

const SWATCH: Record<Theme, string> = {
  light: "bg-white",
  sepia: "bg-[#f4ecd8]",
  grey: "bg-neutral-300",
  dark: "bg-neutral-900",
};

/** The tab bar's More sheet: account, secondary screens and theme. */
export function MoreSheet({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { data: user } = useSWR<User>("/auth/me");
  const [theme, setTheme] = useState<Theme>(getInitialTheme);
  useEffect(() => applyTheme(theme), [theme]);

  async function handleLogout() {
    onClose();
    try {
      await logout();
    } finally {
      navigate("/login", { replace: true });
    }
  }

  return (
    <BottomSheet title="More" onClose={onClose}>
      <div className="space-y-4">
        <div className="flex items-center gap-3 rounded-xl bg-muted/60 px-3 py-2.5">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/15 text-base font-semibold text-primary">
            {(user?.username ?? "?").charAt(0).toUpperCase()}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold">
              {user?.username ?? "Account"}
            </p>
            <p className="text-xs capitalize text-muted-foreground">
              {user?.role ?? ""}
            </p>
          </div>
        </div>

        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border">
          {LINKS.map(({ to, labelKey, icon: Icon }) => (
            <li key={to}>
              <Link
                to={to}
                onClick={onClose}
                className="flex min-h-12 items-center gap-3 px-3 text-sm font-medium active:bg-muted"
              >
                <span className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <Icon className="size-4" aria-hidden />
                </span>
                <span className="flex-1">{t.nav[labelKey]}</span>
                <ChevronRight
                  className="size-4 text-muted-foreground"
                  aria-hidden
                />
              </Link>
            </li>
          ))}
        </ul>

        <div role="radiogroup" aria-label="Theme" className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Theme
          </p>
          <div className="grid grid-cols-4 gap-2">
            {THEMES.map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={theme === value}
                onClick={() => setTheme(value)}
                className={cn(
                  "flex flex-col items-center gap-1 rounded-xl border py-2 text-xs font-medium capitalize transition-colors",
                  theme === value
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border",
                )}
              >
                <span
                  className={cn(
                    "size-5 rounded-full border border-border",
                    SWATCH[value],
                  )}
                  aria-hidden
                />
                {value}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handleLogout()}
          className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-border text-sm font-medium text-danger active:bg-danger/10"
        >
          <LogOut className="size-4" aria-hidden />
          Log out
        </button>
      </div>
    </BottomSheet>
  );
}
