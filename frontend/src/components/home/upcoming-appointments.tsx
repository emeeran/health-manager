import { CalendarClock, MapPin, Stethoscope } from "lucide-react";
import { Link } from "react-router-dom";
import useSWR from "swr";
import { listUpcomingAppointments } from "../../lib/api/appointments";
import type { Appointment } from "../../lib/types/appointment";
import { formatDateTime } from "../../lib/utils";

/** Household-wide next appointments; hidden when there are none. */
export function UpcomingAppointments() {
  const { data } = useSWR<Appointment[]>("/appointments/upcoming", () =>
    listUpcomingAppointments(5),
  );
  if (!data || data.length === 0) return null;

  return (
    <section
      aria-label="Upcoming appointments"
      className="space-y-2 rounded-xl border border-border bg-card p-3 shadow-sm"
    >
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        <CalendarClock className="size-4 text-primary" aria-hidden />
        Upcoming appointments
      </h2>
      <ul className="divide-y divide-border">
        {data.map((appointment) => (
          <li key={appointment.id} className="py-1.5 first:pt-0 last:pb-0">
            <Link
              to={`/members/${appointment.member_id}`}
              className="flex flex-wrap items-baseline justify-between gap-x-3 hover:text-primary"
            >
              <span className="text-sm font-medium">
                {appointment.title}
                {appointment.member_name && (
                  <span className="font-normal text-muted-foreground">
                    {" "}
                    · {appointment.member_name}
                  </span>
                )}
              </span>
              <span className="text-xs text-muted-foreground">
                {formatDateTime(appointment.scheduled_at)}
              </span>
            </Link>
            {(appointment.provider_name || appointment.location) && (
              <span className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                {appointment.provider_name && (
                  <span className="flex items-center gap-1">
                    <Stethoscope className="size-3" aria-hidden />
                    {appointment.provider_name}
                  </span>
                )}
                {appointment.location && (
                  <span className="flex items-center gap-1">
                    <MapPin className="size-3" aria-hidden />
                    {appointment.location}
                  </span>
                )}
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
