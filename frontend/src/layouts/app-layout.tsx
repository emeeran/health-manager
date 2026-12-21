import { Outlet } from "react-router-dom";
import { MobileTabBar } from "../components/mobile/mobile-tab-bar";
import { MobileTopBar } from "../components/mobile/mobile-top-bar";
import { Header } from "../components/layout/header";
import { OfflineBanner } from "../components/layout/offline-banner";
import { UpdateToast } from "../components/layout/update-toast";
import { Sidebar } from "../components/layout/sidebar";
import { useEscapeNavigation } from "../hooks/use-escape-navigation";
import { useIsMobile } from "../hooks/use-is-mobile";
import { I18nProvider } from "../lib/i18n";
import { cn } from "../lib/utils";

export default function AppLayout() {
  useEscapeNavigation();
  // Phones get their own shell (title bar + tab bar with quick add), not the
  // desktop sidebar/header squeezed down.
  const isMobile = useIsMobile();

  return (
    <I18nProvider>
      <div className="flex h-dvh overflow-hidden">
        {!isMobile && <Sidebar />}
        <div className="flex min-w-0 flex-1 flex-col">
          {isMobile ? <MobileTopBar /> : <Header />}
          <OfflineBanner />
          <UpdateToast />
          <main
            className={cn(
              "flex-1 overflow-y-auto overflow-x-hidden overscroll-contain",
              isMobile
                ? "bg-background px-3 pb-[calc(5.5rem+env(safe-area-inset-bottom))] pt-3"
                : "px-6 pb-6 pt-6",
            )}
          >
            <Outlet />
          </main>
        </div>
        {isMobile && <MobileTabBar />}
      </div>
    </I18nProvider>
  );
}
