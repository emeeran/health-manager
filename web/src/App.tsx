import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { useEffect, useMemo, type ReactNode } from "react";
import { NuqsAdapter } from "nuqs/adapters/react-router";
import {
  Bell,
  BellRing,
  Briefcase,
  DatabaseBackup,
  HardDrive,
  Hospital,
  House,
  Pill,
  Settings as SettingsIcon,
  ShieldCheck,
  Stethoscope,
  Users,
} from "lucide-react";
import { useAuthStore } from "@groot/shell/store/auth";
import { ProtectedRoute } from "@groot/shell/components/ProtectedRoute";
import { Layout } from "@groot/shell/components/Layout";
import { type NavDestination, type ShellConfig, ShellProvider } from "@groot/shell/lib/shell-config";
import { Storage } from "@groot/shell/pages/storage/Storage";
import { Jobs, JobDetail } from "@groot/jobs/client";
import { DEFAULT_SETTINGS_SECTIONS, Settings } from "@groot/shell/pages/settings/Settings";
import { AppearanceSettings, PaletteRoute, useGreyDestination } from "./components/AppearanceSettings";
import { Login } from "@groot/shell/pages/auth/Login";
import { Setup } from "@groot/shell/pages/auth/Setup";
import { GrootUIProvider } from "@groot/ui/provider";
import { BrandMark } from "./components/BrandMark";
import { APP_NAME } from "./lib/app";
import { DashboardPage } from "./pages/Dashboard";
import { MembersPage, NotificationsPage, ProvidersPage, RemindersPage } from "./pages/Lists";
import { MemberDetailPage } from "./pages/MemberDetail";
import { RecordDetailPage } from "./pages/RecordDetail";
import { ConditionDetailPage } from "./pages/ConditionDetail";
import { SchedulePage } from "./pages/Schedule";
import { BackupsPage } from "./pages/Backups";

/**
 * Every page that has a place in the navigation, declared once: each entry
 * becomes a route and a sidebar (`primary`), account-menu and ⌘K entry.
 */
// The server does not mount groot's MCP service (app/app.go), so its settings section goes too.
// Appearance adds the app's Grey palette under the shell's theme picker.
const SETTINGS_SECTIONS = DEFAULT_SETTINGS_SECTIONS.filter((s) => s.id !== "mcp").map((s) =>
  s.id === "appearance"
    ? {
        ...s,
        keywords: [...(s.keywords ?? []), "grey", "gray", "colours", "colors"],
        items: [...(s.items ?? []), { label: "Colours", description: "Default or grey", keywords: ["grey", "gray"] }],
        element: <AppearanceSettings />,
      }
    : s,
);

const PAGES: Array<NavDestination & { element: ReactNode; path?: string }> = [
  { label: "Home", icon: House, to: "/home", primary: true, element: <DashboardPage /> },
  { label: "Members", icon: Users, to: "/members", primary: true, element: <MembersPage /> },
  { label: "Medicines", icon: Pill, to: "/schedule", primary: true, element: <SchedulePage /> },
  { label: "Doctors", icon: Hospital, to: "/providers", primary: true, element: <ProvidersPage /> },
  { label: "Reminders", icon: BellRing, to: "/reminders", primary: true, element: <RemindersPage /> },
  { label: "Notifications", icon: Bell, to: "/notifications", primary: true, element: <NotificationsPage /> },
  { label: "Storage", icon: HardDrive, to: "/storage", element: <Storage /> },
  // Admin-only pages; their APIs refuse other sessions with 403.
  { label: "Backups", icon: DatabaseBackup, to: "/backups", adminOnly: true, element: <BackupsPage /> },
  { label: "Jobs", icon: Briefcase, to: "/jobs", adminOnly: true, element: <Jobs /> },
  {
    label: "Settings",
    icon: SettingsIcon,
    to: "/settings",
    // One sub-route per section (/settings/appearance); full page, no app sidebar.
    path: "/settings/*",
    fullPage: true,
    shortcut: "mod+,",
    element: <Settings sections={SETTINGS_SECTIONS} />,
  },
];

const SHELL_CONFIG: ShellConfig = {
  nav: PAGES,
  brand: { label: APP_NAME, icon: BrandMark, to: "/home" },
  login: {
    tagline: "Your family's health records, in one private place",
    description: "Self-hosted: visits, medicines, labs and appointments stay on your own server.",
    features: [
      { icon: Stethoscope, title: "Every visit", desc: "Records, prescriptions and scans for each family member." },
      { icon: Pill, title: "Medicine schedule", desc: "Daily, as-needed, taper and cycle regimens." },
      { icon: ShieldCheck, title: "Private", desc: "One binary, one SQLite file, on hardware you control." },
    ],
  },
};

function App() {
  const checkAuth = useAuthStore((state) => state.checkAuth);
  // The Grey theme row sits in the account menu and ⌘K after the pages.
  const grey = useGreyDestination();
  const config = useMemo<ShellConfig>(() => ({ ...SHELL_CONFIG, nav: [...PAGES, grey] }), [grey.to]);

  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  return (
    <BrowserRouter>
      <NuqsAdapter>
        <GrootUIProvider>
          <ShellProvider config={config}>
            <Routes>
              <Route path="/login" element={<Login />} />
              <Route path="/setup" element={<Setup />} />
              <Route
                path="/"
                element={
                  <ProtectedRoute>
                    <Layout />
                  </ProtectedRoute>
                }
              >
                <Route index element={<Navigate to="/home" replace />} />
                {PAGES.map((page) => (
                  <Route
                    key={page.to}
                    path={page.path ?? page.to}
                    element={
                      page.adminOnly ? (
                        <ProtectedRoute adminOnly fallback="/home">
                          {page.element}
                        </ProtectedRoute>
                      ) : (
                        page.element
                      )
                    }
                  />
                ))}
                <Route path="theme/grey" element={<PaletteRoute palette="grey" />} />
                <Route path="theme/default" element={<PaletteRoute palette="default" />} />
                <Route path="members/:memberId" element={<MemberDetailPage />} />
                <Route path="members/:memberId/records/:recordId" element={<RecordDetailPage />} />
                <Route path="members/:memberId/conditions/:conditionId" element={<ConditionDetailPage />} />
                <Route
                  path="jobs/:jobId"
                  element={
                    <ProtectedRoute adminOnly fallback="/home">
                      <JobDetail />
                    </ProtectedRoute>
                  }
                />
              </Route>
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </ShellProvider>
        </GrootUIProvider>
      </NuqsAdapter>
    </BrowserRouter>
  );
}

export default App;
