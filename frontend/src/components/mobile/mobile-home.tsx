import {
  Bell,
  CalendarClock,
  ChevronRight,
  FileText,
  ScanLine,
} from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import useSWR from "swr";
import { listUpcomingAppointments } from "../../lib/api/appointments";
import { getToday } from "../../lib/api/dashboard";
import { recordTypeMeta } from "../../lib/record-types";
import type { Appointment } from "../../lib/types/appointment";
import type { DashboardSummary, MemberScore } from "../../lib/types/dashboard";
import type { Member } from "../../lib/types/member";
import type { TodaySummary } from "../../lib/types/today";
import { cn, formatDate } from "../../lib/utils";
import { AlertStrip } from "../home/dashboard-cards";

/** Section: a small label above an inset card, phone-settings style. */
function Section({
  title,
  action,
  children,
  label,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
  label?: string;
}) {
  return (
    <section aria-label={label ?? title} className="space-y-1.5">
      <div className="flex items-center justify-between px-1">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {title}
        </h2>
        {action}
      </div>
      <div className="overflow-hidden rounded-2xl bg-card shadow-sm ring-1 ring-border/70">
        {children}
      </div>
    </section>
  );
}

const TIME = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});
const WEEKDAY = new Intl.DateTimeFormat(undefined, { weekday: "short" });

/** "Today" / "Tomorrow" / "Sat 26". */
function dayLabel(date: Date): string {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const days = Math.floor((date.getTime() - start.getTime()) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days < 0) return "Overdue";
  return `${WEEKDAY.format(date)} ${date.getDate()}`;
}

interface UpNextItem {
  key: string;
  kind: "appointment" | "reminder";
  title: string;
  detail: string;
  at: Date;
  memberId: string;
  overdue: boolean;
}

/** Appointments (next few) and today's reminders as one timeline. */
function useUpNext(): UpNextItem[] | undefined {
  const { data: today } = useSWR<TodaySummary>("dashboard-today", getToday, {
    revalidateOnFocus: false,
  });
  const { data: appointments } = useSWR<Appointment[]>(
    "/appointments/upcoming",
    () => listUpcomingAppointments(5),
  );
  if (!today && !appointments) return undefined;

  const items: UpNextItem[] = [
    ...(today?.reminders ?? []).map((r) => ({
      key: `r-${r.id}`,
      kind: "reminder" as const,
      title: r.title,
      detail: r.member_name,
      at: new Date(r.remind_at),
      memberId: r.member_id,
      overdue: r.overdue,
    })),
    ...(appointments ?? []).map((a) => ({
      key: `a-${a.id}`,
      kind: "appointment" as const,
      title: a.title,
      detail: [a.member_name, a.location ?? a.provider_name]
        .filter(Boolean)
        .join(" · "),
      at: new Date(a.scheduled_at),
      memberId: a.member_id,
      overdue: false,
    })),
  ];
  return items.sort((a, b) => a.at.getTime() - b.at.getTime()).slice(0, 5);
}

function UpNext() {
  const items = useUpNext();
  if (!items) return null;
  return (
    <Section title="Up next">
      {items.length === 0 ? (
        <p className="px-4 py-3.5 text-sm text-muted-foreground">
          Nothing scheduled — enjoy the quiet.
        </p>
      ) : (
        <ul className="divide-y divide-border/70">
          {items.map((item) => {
            const Icon = item.kind === "reminder" ? Bell : CalendarClock;
            return (
              <li key={item.key}>
                <Link
                  to={`/members/${item.memberId}`}
                  className="flex items-center gap-3 px-3 py-2.5 active:bg-muted"
                >
                  <span
                    className={cn(
                      "flex w-14 shrink-0 flex-col items-center rounded-xl py-1 text-center",
                      item.overdue
                        ? "bg-danger/10 text-danger"
                        : "bg-primary/10 text-primary",
                    )}
                  >
                    <span className="text-[10px] font-semibold uppercase leading-tight">
                      {item.overdue ? "Overdue" : dayLabel(item.at)}
                    </span>
                    <span className="text-xs font-semibold tabular-nums leading-tight">
                      {TIME.format(item.at)}
                    </span>
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 text-sm font-medium">
                      <Icon
                        className="size-3.5 shrink-0 text-muted-foreground"
                        aria-label={item.kind}
                      />
                      <span className="truncate">{item.title}</span>
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {item.detail}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

const RING_COLOR: Record<string, string> = {
  high: "text-danger",
  moderate: "text-warning",
  low: "text-emerald-500",
};

/** Circular score gauge, coloured by risk. */
function ScoreRing({ score }: { score: MemberScore }) {
  const value = Math.max(0, Math.min(100, score.health_score));
  const r = 17;
  const c = 2 * Math.PI * r;
  return (
    <span
      className="relative flex size-11 shrink-0 items-center justify-center"
      role="meter"
      aria-label="Health score"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
    >
      <svg viewBox="0 0 40 40" className="absolute inset-0 -rotate-90">
        <circle
          cx="20"
          cy="20"
          r={r}
          fill="none"
          strokeWidth="3.5"
          className="stroke-muted"
        />
        <circle
          cx="20"
          cy="20"
          r={r}
          fill="none"
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - value / 100)}
          className={cn(
            "stroke-current",
            RING_COLOR[score.risk_level ?? ""] ?? "text-primary",
          )}
        />
      </svg>
      <span className="text-xs font-semibold tabular-nums">{value}</span>
    </span>
  );
}

function Family({
  members,
  scores,
}: {
  members: Member[];
  scores: MemberScore[];
}) {
  if (members.length === 0) {
    return (
      <Section title="Family">
        <Link
          to="/members?add=1"
          className="flex items-center gap-3 px-4 py-3.5 text-sm font-medium text-primary"
        >
          Add your first family member
          <ChevronRight className="ml-auto size-4" aria-hidden />
        </Link>
      </Section>
    );
  }
  const scoreOf = new Map(scores.map((s) => [s.member_id, s]));
  return (
    <Section title="Family" label="Health overview">
      <ul className="divide-y divide-border/70">
        {members.map((member) => {
          const score = scoreOf.get(member.id);
          return (
            <li key={member.id}>
              <Link
                to={`/members/${member.id}`}
                className="flex items-center gap-3 px-3 py-2.5 active:bg-muted"
              >
                <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/15 text-sm font-semibold text-primary">
                  {member.name.charAt(0).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {member.name}
                  </span>
                  <span className="block text-xs capitalize text-muted-foreground">
                    {score?.risk_level
                      ? `${score.risk_level} risk`
                      : member.relationship}
                  </span>
                </span>
                {score && <ScoreRing score={score} />}
                <ChevronRight
                  className="size-4 shrink-0 text-muted-foreground"
                  aria-hidden
                />
              </Link>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function RecentRecords({ summary }: { summary: DashboardSummary }) {
  const records = (summary.recent_records ?? []).slice(0, 4);
  if (records.length === 0) return null;
  return (
    <Section title="Recent records">
      <ul className="divide-y divide-border/70">
        {records.map((record) => (
          <li key={record.id}>
            <Link
              to={`/members/${record.member_id}/records/${record.id}`}
              className="flex items-center gap-3 px-3 py-2.5 active:bg-muted"
            >
              <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground">
                <FileText className="size-4" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">
                  {record.diagnosis || recordTypeMeta(record.record_type).label}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {[
                    record.member_name,
                    record.diagnosis
                      ? recordTypeMeta(record.record_type).label
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
              {record.record_date && (
                <span className="shrink-0 text-xs text-muted-foreground">
                  {formatDate(record.record_date)}
                </span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

/** Phone home: greeting, alerts, what's next, the family, recent records. */
export function MobileHome({
  summary,
  members,
  onScan,
}: {
  summary: DashboardSummary;
  members: Member[];
  onScan: () => void;
}) {
  return (
    <div className="space-y-5">
      <header className="flex items-end justify-between gap-3 px-1 pt-1">
        <div className="min-w-0">
          <p className="text-sm text-muted-foreground">{greeting()}</p>
          <h1 className="truncate text-2xl font-semibold tracking-tight">
            {summary.household_name || "My family"}
          </h1>
        </div>
        {members.length > 0 && (
          <button
            type="button"
            onClick={onScan}
            aria-label="Scan record"
            className="flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-primary/10 px-4 text-sm font-medium text-primary active:bg-primary/20"
          >
            <ScanLine className="size-4" aria-hidden />
            Scan
          </button>
        )}
      </header>

      <AlertStrip alerts={summary.alerts ?? []} />
      <UpNext />
      <Family members={members} scores={summary.scores ?? []} />
      <RecentRecords summary={summary} />
    </div>
  );
}
