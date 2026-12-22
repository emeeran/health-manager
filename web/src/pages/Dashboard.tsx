import { Link } from "react-router-dom";
import { AlertTriangle, Bell, CalendarClock, Pill, Stethoscope, Users } from "lucide-react";
import { Card } from "@groot/ui/card";
import { Badge } from "@groot/ui/badge";
import { EmptyState } from "@groot/ui/empty-state";
import { LoadingState } from "@groot/ui/loading-spinner";
import { StatTile } from "@groot/ui/stat-tile";
import { listRowClass } from "@groot/ui/list-row";
import { PageLayout } from "@groot/shell/components/layout/PageLayout";
import { useDashboard } from "../lib/health";
import { age, formatDate, formatDateTime, humanize } from "../lib/format";
import { DoseList } from "./Schedule";

export function DashboardPage() {
  const { data, isLoading } = useDashboard();
  if (isLoading || !data) {
    return (
      <PageLayout title="Home">
        <LoadingState />
      </PageLayout>
    );
  }
  const names = new Map(data.members.map((m) => [m.member.id, m.member.name]));
  return (
    <PageLayout title="Home" description="Your family's health at a glance" maxWidth="7xl">
      <div className="grid gap-3 sm:grid-cols-4">
        <StatTile label="Members" value={data.members.length} icon={<Users className="size-3.5" />} />
        <StatTile label="Doses today" value={data.today.doses.length} icon={<Pill className="size-3.5" />} />
        <StatTile label="Appointments (14 days)" value={data.upcomingAppointments.length} icon={<CalendarClock className="size-3.5" />} />
        <StatTile label="Unread notifications" value={data.unreadNotifications} icon={<Bell className="size-3.5" />} />
      </div>

      {data.members.length === 0 ? (
        <Card>
          <EmptyState
            icon={Users}
            title="Add your family"
            description="Start by adding the people whose health you look after."
            action={
              <Link to="/members" className="text-sm text-primary underline">
                Go to members
              </Link>
            }
          />
        </Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {data.members.map((s) => (
            <Link key={s.member.id} to={`/members/${s.member.id}`}>
              <Card className="h-full space-y-2 p-4 transition-colors hover:bg-muted/50">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-semibold">{s.member.name}</span>
                  <span className="text-xs text-muted-foreground">
                    {humanize(s.member.relationship)} {age(s.member.birthDate) && `· ${age(s.member.birthDate)}`}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5 text-xs">
                  <Badge variant="secondary">{s.activeConditions} conditions</Badge>
                  <Badge variant="secondary">{s.activeMedications} medicines</Badge>
                  {s.allergies > 0 && <Badge variant="destructive">{s.allergies} allergies</Badge>}
                  {s.abnormalLabs > 0 && (
                    <Badge variant="destructive">
                      <AlertTriangle className="size-3" /> {s.abnormalLabs} labs out of range
                    </Badge>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  {s.lastVisit ? `Last record ${formatDate(s.lastVisit)}` : "No records yet"}
                </p>
              </Card>
            </Link>
          ))}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="space-y-3">
          <h2 className="text-base font-semibold">Today's medicines</h2>
          <DoseList schedule={data.today} names={names} />
        </section>
        <section className="space-y-3">
          <h2 className="text-base font-semibold">Coming up</h2>
          <Card className="overflow-hidden p-0">
            {data.upcomingAppointments.length + data.dueReminders.length === 0 ? (
              <EmptyState icon={CalendarClock} title="Nothing scheduled" description="No appointments in the next two weeks." />
            ) : (
              <ul className="divide-y divide-border">
                {data.dueReminders.map((r) => (
                  <li key={`r${r.id}`} className={listRowClass}>
                    <Bell className="size-4 text-muted-foreground" />
                    <span className="flex-1 text-sm">{r.title}</span>
                    <span className="text-xs text-muted-foreground">{formatDateTime(r.remindAt)}</span>
                  </li>
                ))}
                {data.upcomingAppointments.map((a) => (
                  <li key={`a${a.id}`}>
                    <Link to={`/members/${a.memberId}?tab=appointments`} className={listRowClass}>
                      <CalendarClock className="size-4 text-muted-foreground" />
                      <span className="flex-1 text-sm">
                        {names.get(a.memberId)}: {a.title}
                      </span>
                      <span className="text-xs text-muted-foreground">{formatDateTime(a.scheduledAt)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <h2 className="pt-3 text-base font-semibold">Recent records</h2>
          <Card className="overflow-hidden p-0">
            {data.recentRecords.length === 0 ? (
              <EmptyState icon={Stethoscope} title="No records yet" />
            ) : (
              <ul className="divide-y divide-border">
                {data.recentRecords.map((r) => (
                  <li key={r.id}>
                    <Link to={`/members/${r.memberId}/records/${r.id}`} className={listRowClass}>
                      <Stethoscope className="size-4 text-muted-foreground" />
                      <span className="flex-1 truncate text-sm">
                        {names.get(r.memberId)}: {r.title || r.diagnosis || humanize(r.recordType)}
                      </span>
                      <span className="text-xs text-muted-foreground">{formatDate(r.recordDate)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </section>
      </div>
    </PageLayout>
  );
}
