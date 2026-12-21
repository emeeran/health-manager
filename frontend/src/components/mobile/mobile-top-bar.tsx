import { ChevronLeft, Plus } from "lucide-react";
import {
  Link,
  matchPath,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import useSWR from "swr";
import { useI18n } from "../../lib/i18n";
import type { Member } from "../../lib/types/member";
import { AppLogo } from "../layout/app-logo";
import { NotificationBell } from "../layout/notification-bell";

interface Screen {
  /** Shown in the bar; null on Home, where the brand sits instead. */
  title: string | null;
  /** Detail screens get a back arrow to this path. */
  back?: string;
  /** The page's primary "add" action, opened with ?add=1. */
  addLabel?: string;
}

/** Resolve the current route to its phone top-bar configuration. */
function useScreen(): Screen {
  const { pathname } = useLocation();
  const { t } = useI18n();
  const memberMatch = matchPath("/members/:memberId/*", pathname);
  const memberId = memberMatch?.params.memberId;
  // Same SWR key as the member page, so this is a cache hit, not a fetch.
  const { data: member } = useSWR<Member>(
    memberId ? `/members/${memberId}` : null,
  );

  if (pathname === "/") return { title: null };
  if (pathname === "/members")
    return { title: t.nav.members, addLabel: "Add member" };
  if (pathname === "/medicines")
    return { title: t.nav.medicines, addLabel: "Add medicine" };
  if (pathname === "/providers")
    return { title: t.nav.providers, addLabel: "Add provider" };
  if (pathname === "/settings") return { title: t.nav.settings };
  if (pathname === "/data-hygiene") return { title: t.nav.dataHygiene };

  if (memberId) {
    const name = member?.name ?? "Member";
    const memberPath = `/members/${memberId}`;
    if (matchPath("/members/:memberId", pathname))
      return { title: name, back: "/members" };
    if (pathname.includes("/records/"))
      return { title: "Record", back: `${memberPath}?tab=records` };
    if (pathname.includes("/conditions/"))
      return { title: "Condition", back: `${memberPath}?tab=conditions` };
    if (pathname.endsWith("/emergency"))
      return { title: "ICE card", back: memberPath };
    return { title: name, back: memberPath };
  }
  return { title: "" };
}

/**
 * Phone app bar: brand on Home, the screen title elsewhere, a back arrow on
 * detail screens and the screen's "add" action on list screens. Account,
 * theme and secondary pages live in the tab bar's More sheet.
 */
export function MobileTopBar() {
  const screen = useScreen();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  function goBack() {
    // Prefer real history (keeps scroll and tab state); fall back to the
    // parent screen when the page was opened directly.
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) navigate(-1);
    else navigate(screen.back ?? "/");
  }

  return (
    <header className="sticky top-0 z-30 flex h-[calc(3.5rem+env(safe-area-inset-top))] shrink-0 items-center gap-1 border-b border-border/70 bg-card/95 px-2 pt-[env(safe-area-inset-top)] backdrop-blur">
      {screen.back && (
        <button
          type="button"
          onClick={goBack}
          aria-label="Back"
          className="flex size-10 shrink-0 items-center justify-center rounded-full text-foreground transition-colors hover:bg-muted"
        >
          <ChevronLeft className="size-6" aria-hidden />
        </button>
      )}

      {screen.title === null ? (
        <Link
          to="/"
          className="flex min-w-0 items-center gap-2 rounded-lg pl-1"
          aria-label="Family Health Manager — home"
        >
          <AppLogo className="size-9 shrink-0" />
          <span className="truncate text-base font-semibold tracking-tight">
            Family Health Manager
          </span>
        </Link>
      ) : (
        <h1
          className={
            "min-w-0 truncate font-semibold tracking-tight " +
            (screen.back ? "text-base" : "pl-2 text-xl")
          }
        >
          {screen.title}
        </h1>
      )}

      <div className="ml-auto flex shrink-0 items-center">
        {screen.addLabel && (
          <button
            type="button"
            aria-label={screen.addLabel}
            onClick={() => {
              const next = new URLSearchParams(searchParams);
              next.set("add", "1");
              setSearchParams(next);
            }}
            className="flex size-10 items-center justify-center rounded-full text-primary transition-colors hover:bg-primary/10"
          >
            <Plus className="size-6" aria-hidden />
          </button>
        )}
        {!screen.back && <NotificationBell />}
      </div>
    </header>
  );
}
