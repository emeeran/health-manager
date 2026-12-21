import { Home, MoreHorizontal, Pill, Plus, Users } from "lucide-react";
import { useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { useI18n } from "../../lib/i18n";
import { cn } from "../../lib/utils";
import { MoreSheet, MORE_PATHS } from "./more-sheet";
import { QuickAddSheet } from "./quick-add-sheet";

const TABS = [
  { to: "/", labelKey: "home", icon: Home },
  { to: "/members", labelKey: "members", icon: Users },
  null, // the centre "+" button
  { to: "/medicines", labelKey: "medicines", icon: Pill },
] as const;

const tabClass =
  "flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors";

function TabIcon({
  icon: Icon,
  active,
}: {
  icon: typeof Home;
  active: boolean;
}) {
  return (
    <span
      className={cn(
        "flex h-7 w-14 items-center justify-center rounded-full transition-colors",
        active && "bg-primary/15",
      )}
    >
      <Icon className="size-5" aria-hidden />
    </span>
  );
}

/**
 * Phone tab bar: Home, Members, a centre "+" for quick adds, Medicines and
 * More (a sheet with the less frequent screens, theme and account).
 */
export function MobileTabBar() {
  const { t } = useI18n();
  const { pathname } = useLocation();
  const [sheet, setSheet] = useState<"add" | "more" | null>(null);
  const moreActive = MORE_PATHS.some((path) => pathname.startsWith(path));

  return (
    <>
      <nav
        aria-label="Tab bar"
        className="fixed inset-x-0 bottom-0 z-40 flex border-t border-border bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur"
      >
        {TABS.map((tab) =>
          tab === null ? (
            <div key="add" className="flex flex-1 items-center justify-center">
              <button
                type="button"
                onClick={() => setSheet("add")}
                aria-label="Quick add"
                aria-haspopup="dialog"
                className="flex size-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-md shadow-primary/30 transition-transform active:scale-95"
              >
                <Plus className="size-6" aria-hidden />
              </button>
            </div>
          ) : (
            <NavLink
              key={tab.to}
              to={tab.to}
              end={tab.to === "/"}
              className={({ isActive }) =>
                cn(
                  tabClass,
                  isActive ? "text-primary" : "text-muted-foreground",
                )
              }
            >
              {({ isActive }) => (
                <>
                  <TabIcon icon={tab.icon} active={isActive} />
                  {t.nav[tab.labelKey]}
                </>
              )}
            </NavLink>
          ),
        )}
        <button
          type="button"
          onClick={() => setSheet("more")}
          aria-haspopup="dialog"
          className={cn(
            tabClass,
            moreActive ? "text-primary" : "text-muted-foreground",
          )}
        >
          <TabIcon icon={MoreHorizontal} active={moreActive} />
          More
        </button>
      </nav>

      {sheet === "add" && <QuickAddSheet onClose={() => setSheet(null)} />}
      {sheet === "more" && <MoreSheet onClose={() => setSheet(null)} />}
    </>
  );
}
