import { Bell, CalendarClock, CheckCircle2, Sun } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import useSWR from "swr";
import { getToday } from "../../lib/api/dashboard";
import type { TodaySummary } from "../../lib/types/today";
import { formatDateTime } from "../../lib/utils";

function Group({
  title,
  icon,
  children,
}: {
  title: string;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <div>
      <h3 className="mb-1 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {icon}
        {title}
      </h3>
      <ul className="divide-y divide-border">{children}</ul>
    </div>
  );
}

const rowLink =
  "flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-1.5 hover:text-primary";

/** Household-wide "what needs doing today": appointments and reminders.
 * Medicine doses live on each member's page (TodaysMedicinesCard). */
export function TodayCard() {
  const { data, error } = useSWR<TodaySummary>("dashboard-today", getToday, {
    revalidateOnFocus: false,
  });
  if (error) {
    return (
      <p
        role="alert"
        className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger"
      >
        Could not load today&apos;s items.
      </p>
    );
  }
  if (!data) return null;

  const empty = data.appointments.length === 0 && data.reminders.length === 0;

  return (
    <section
      aria-labelledby="today-heading"
      className={
        empty
          ? "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-border bg-card px-3 py-2.5 shadow-sm"
          : "space-y-2 rounded-xl border border-border bg-card p-3 shadow-sm"
      }
    >
      <h2
        id="today-heading"
        className="flex items-center gap-2 text-sm font-semibold"
      >
        <Sun className="size-4 text-primary" aria-hidden />
        Today
      </h2>

      {empty ? (
        <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground sm:text-sm">
          <CheckCircle2 className="size-3.5 shrink-0" aria-hidden />
          Nothing scheduled today
        </p>
      ) : (
        <>
          {data.reminders.length > 0 && (
            <Group
              title="Reminders"
              icon={<Bell className="size-3.5" aria-hidden />}
            >
              {data.reminders.map((r) => (
                <li key={r.id}>
                  <Link to={`/members/${r.member_id}`} className={rowLink}>
                    <span className="text-sm font-medium">
                      {r.title}
                      <span className="font-normal text-muted-foreground">
                        {" "}
                        · {r.member_name}
                      </span>
                    </span>
                    <span
                      className={`text-xs ${r.overdue ? "font-medium text-danger" : "text-muted-foreground"}`}
                    >
                      {r.overdue ? "Overdue · " : ""}
                      {formatDateTime(r.remind_at)}
                    </span>
                  </Link>
                </li>
              ))}
            </Group>
          )}
          {data.appointments.length > 0 && (
            <Group
              title="Appointments in the next 48 hours"
              icon={<CalendarClock className="size-3.5" aria-hidden />}
            >
              {data.appointments.map((a) => (
                <li key={a.id}>
                  <Link to={`/members/${a.member_id}`} className={rowLink}>
                    <span className="text-sm font-medium">
                      {a.title}
                      <span className="font-normal text-muted-foreground">
                        {" "}
                        · {a.member_name}
                        {a.location ? ` · ${a.location}` : ""}
                      </span>
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {formatDateTime(a.scheduled_at)}
                    </span>
                  </Link>
                </li>
              ))}
            </Group>
          )}
        </>
      )}
    </section>
  );
}
