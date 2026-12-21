import { Loader2, ScanLine } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import useSWR from "swr";
import {
  AlertStrip,
  FamilyStrip,
  HealthOverview,
  QuickActions,
} from "../components/home/dashboard-cards";
import { ActivityFeed } from "../components/home/activity-feed";
import { ScanRecordModal } from "../components/scan/scan-record-modal";
import { useFileDrop } from "../hooks/use-file-drop";
import { useIsMobile } from "../hooks/use-is-mobile";
import { MobileHome } from "../components/mobile/mobile-home";
import { TodayCard } from "../components/home/today-card";
import { UpcomingAppointments } from "../components/home/upcoming-appointments";
import { getDashboardSummary } from "../lib/api/dashboard";
import { listMembers } from "../lib/api/members";
import type { DashboardSummary } from "../lib/types/dashboard";
import type { Member } from "../lib/types/member";
import { errorMessage } from "../lib/utils";

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

export default function Home() {
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  // Scan from Home: the dialog asks whose record it is.
  const [scan, setScan] = useState<{ files: File[] } | null>(null);
  const { data: members } = useSWR<Member[]>("/members", listMembers);
  const {
    data: summary,
    error,
    isLoading,
  } = useSWR<DashboardSummary>("dashboard-summary", getDashboardSummary, {
    revalidateOnFocus: false,
    dedupingInterval: 30_000,
  });

  const canScan = (members?.length ?? 0) > 0;
  const dragging = useFileDrop((files) => setScan({ files }), canScan && !scan);

  if (isLoading || (!summary && !error)) {
    return (
      <div className="mx-auto max-w-5xl space-y-6">
        <div className="flex items-center justify-center gap-2 p-16 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          Loading dashboard…
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="mx-auto max-w-5xl">
        <p
          role="alert"
          className="mt-4 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger"
        >
          Could not load the dashboard. {errorMessage(error, "")}
        </p>
      </div>
    );
  }

  const activeMembers = members ?? [];
  const alerts = summary?.alerts ?? [];
  const scores = summary?.scores ?? [];
  const householdName = summary?.household_name || "My family";
  const firstMemberId = activeMembers[0]?.id ?? "";

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      {isMobile ? (
        <MobileHome
          summary={summary ?? {}}
          members={activeMembers}
          onScan={() => setScan({ files: [] })}
        />
      ) : (
        <>
          <header>
            <h1 className="text-lg font-semibold tracking-tight sm:text-2xl">
              {greeting()}, {householdName}
            </h1>
            <p className="text-xs text-muted-foreground sm:text-sm">
              {activeMembers.length} member
              {activeMembers.length !== 1 ? "s" : ""}
              {summary?.record_activity?.total_last_30_days != null &&
                ` · ${summary.record_activity.total_last_30_days} records this month`}
            </p>
          </header>

          <HealthOverview scores={scores} members={activeMembers} />

          <QuickActions
            firstMemberId={firstMemberId}
            onScan={() => setScan({ files: [] })}
          />

          <AlertStrip alerts={alerts} />

          <TodayCard />

          <UpcomingAppointments />

          {/* The overview rows already link to each member. */}
          {scores.length === 0 && <FamilyStrip members={activeMembers} />}

          <ActivityFeed summary={summary ?? {}} />
        </>
      )}

      {scan && (
        <ScanRecordModal
          initialFiles={scan.files}
          onClose={() => setScan(null)}
          onSaved={(record, memberId) => {
            setScan(null);
            void navigate(`/members/${memberId}/records/${record.id}`);
          }}
        />
      )}

      {dragging && (
        <div
          aria-hidden
          className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-primary/10 p-6"
        >
          <div className="flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-primary bg-card px-10 py-8 text-center shadow-lg">
            <ScanLine className="size-8 text-primary" />
            <p className="text-base font-semibold">
              Drop to scan into a new record
            </p>
            <p className="text-sm text-muted-foreground">
              You choose the member and review everything before saving
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
