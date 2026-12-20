import { Outlet } from "react-router-dom";
import { BottomNav } from "../components/layout/bottom-nav";
import { Header } from "../components/layout/header";
import { OfflineBanner } from "../components/layout/offline-banner";
import { UpdateToast } from "../components/layout/update-toast";
import { Sidebar } from "../components/layout/sidebar";
import { useEscapeNavigation } from "../hooks/use-escape-navigation";
import { I18nProvider } from "../lib/i18n";

export default function AppLayout() {
  useEscapeNavigation();

  return (
    <I18nProvider>
      <div className="flex h-dvh overflow-hidden">
        <div className="hidden md:flex">
          <Sidebar />
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <Header />
          <OfflineBanner />
          <UpdateToast />
          {/* Phones: tighter gutters, and bottom padding clears the fixed
              tab bar plus the gesture-bar inset. */}
          <main className="flex-1 overflow-y-auto overscroll-contain px-4 pb-[calc(5rem+env(safe-area-inset-bottom))] pt-4 sm:px-6 sm:pt-6 md:pb-6">
            <Outlet />
          </main>
        </div>
        <BottomNav />
      </div>
    </I18nProvider>
  );
}
