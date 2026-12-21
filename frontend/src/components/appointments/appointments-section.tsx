import {
  CalendarCheck,
  CalendarClock,
  CalendarX,
  Check,
  Loader2,
  MapPin,
  Plus,
  Stethoscope,
  Trash2,
} from "lucide-react";
import { AddInSheet, useAddSheetDone } from "../mobile/add-in-sheet";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import useSWR from "swr";
import {
  createAppointment,
  deleteAppointment,
  listAppointments,
  updateAppointment,
} from "../../lib/api/appointments";
import { listProviders } from "../../lib/api/providers";
import type {
  Appointment,
  AppointmentStatus,
} from "../../lib/types/appointment";
import type { Provider } from "../../lib/types/provider";
import { INPUT_CLASS, cn, errorMessage, formatDateTime } from "../../lib/utils";

/** `datetime-local` value for a week from now at 10:00, in local time. */
function nextWeekAtTen(): string {
  const at = new Date();
  at.setDate(at.getDate() + 7);
  at.setHours(10, 0, 0, 0);
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}` +
    `T${pad(at.getHours())}:${pad(at.getMinutes())}`
  );
}

function isUpcoming(appointment: Appointment): boolean {
  return (
    appointment.status === "scheduled" &&
    new Date(appointment.scheduled_at).getTime() >= Date.now()
  );
}

const STATUS_LABELS: Record<AppointmentStatus, string> = {
  scheduled: "Scheduled",
  completed: "Completed",
  cancelled: "Cancelled",
};

/** A member's appointments: add form, upcoming list, and history. */
export default function AppointmentsSection({
  memberId,
}: {
  memberId: string;
}) {
  const key = ["appointments", memberId];
  const {
    data: appointments,
    error,
    isLoading,
    mutate,
  } = useSWR<Appointment[]>(key, () => listAppointments(memberId));
  const [actionError, setActionError] = useState<string | null>(null);

  const all = appointments ?? [];
  const upcoming = all.filter(isUpcoming);
  // History: newest first; includes scheduled ones whose time has passed.
  const past = all
    .filter((a) => !isUpcoming(a))
    .sort(
      (a, b) =>
        new Date(b.scheduled_at).getTime() - new Date(a.scheduled_at).getTime(),
    );

  async function run(action: () => Promise<unknown>) {
    setActionError(null);
    try {
      await action();
      await mutate();
    } catch (err) {
      setActionError(errorMessage(err, "Could not update appointment."));
    }
  }

  const setStatus = (appointment: Appointment, status: AppointmentStatus) =>
    run(() => updateAppointment(memberId, appointment.id, { status }));
  const remove = (appointment: Appointment) =>
    run(() => deleteAppointment(memberId, appointment.id));

  return (
    <section aria-label="Appointments" className="space-y-4">
      <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
        <CalendarClock className="size-5 text-primary" aria-hidden />
        Appointments
      </h2>

      <AddInSheet label="Add appointment">
        <AddAppointmentForm
          memberId={memberId}
          onCreated={() => void mutate()}
        />
      </AddInSheet>

      {(error || actionError) && (
        <p
          role="alert"
          className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger"
        >
          {actionError ??
            `Could not load appointments. ${errorMessage(error, "")}`}
        </p>
      )}

      {isLoading ? (
        <div className="flex items-center justify-center gap-2 p-10 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          Loading appointments…
        </div>
      ) : (
        <>
          {upcoming.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border bg-card p-6 text-center text-sm text-muted-foreground">
              No upcoming appointments. Add one above.
            </p>
          ) : (
            <ul className="space-y-2" aria-label="Upcoming appointments">
              {upcoming.map((appointment) => (
                <AppointmentRow
                  key={appointment.id}
                  appointment={appointment}
                  memberId={memberId}
                  onStatus={setStatus}
                  onDelete={remove}
                />
              ))}
            </ul>
          )}

          {past.length > 0 && (
            <details className="rounded-xl border border-border bg-card px-4 py-3">
              <summary className="cursor-pointer text-sm font-medium">
                Past &amp; cancelled ({past.length})
              </summary>
              <ul className="mt-3 space-y-2" aria-label="Past appointments">
                {past.map((appointment) => (
                  <AppointmentRow
                    key={appointment.id}
                    appointment={appointment}
                    memberId={memberId}
                    onStatus={setStatus}
                    onDelete={remove}
                  />
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}

function AppointmentRow({
  appointment,
  memberId,
  onStatus,
  onDelete,
}: {
  appointment: Appointment;
  memberId: string;
  onStatus: (appointment: Appointment, status: AppointmentStatus) => void;
  onDelete: (appointment: Appointment) => void;
}) {
  const scheduled = appointment.status === "scheduled";
  return (
    <li className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 shadow-sm">
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block truncate text-sm font-medium",
            appointment.status === "cancelled" &&
              "text-muted-foreground line-through",
          )}
        >
          {appointment.title}
        </span>
        <span className="block text-xs text-muted-foreground">
          {formatDateTime(appointment.scheduled_at)}
          {!scheduled && ` · ${STATUS_LABELS[appointment.status]}`}
        </span>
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
        {appointment.notes && (
          <span className="mt-0.5 block text-xs text-muted-foreground">
            {appointment.notes}
          </span>
        )}
      </span>
      {appointment.record_id && (
        <Link
          to={`/members/${memberId}/records/${appointment.record_id}`}
          className="text-xs font-medium text-primary hover:underline"
        >
          Visit record
        </Link>
      )}
      {scheduled && (
        <>
          <button
            type="button"
            onClick={() => onStatus(appointment, "completed")}
            aria-label={`Mark ${appointment.title} completed`}
            className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary"
          >
            <CalendarCheck className="size-4" aria-hidden />
            Done
          </button>
          <button
            type="button"
            onClick={() => onStatus(appointment, "cancelled")}
            aria-label={`Cancel ${appointment.title}`}
            className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-warning/10"
          >
            <CalendarX className="size-4" aria-hidden />
            Cancel
          </button>
        </>
      )}
      {appointment.status === "cancelled" && (
        <button
          type="button"
          onClick={() => onStatus(appointment, "scheduled")}
          aria-label={`Restore ${appointment.title}`}
          className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary"
        >
          <Check className="size-4" aria-hidden />
          Restore
        </button>
      )}
      <button
        type="button"
        onClick={() => onDelete(appointment)}
        aria-label={`Delete appointment ${appointment.title}`}
        className="shrink-0 rounded-lg p-2 text-muted-foreground transition-colors hover:bg-danger/10 hover:text-danger"
      >
        <Trash2 className="size-4" aria-hidden />
      </button>
    </li>
  );
}

function AddAppointmentForm({
  memberId,
  onCreated,
}: {
  memberId: string;
  onCreated: () => void;
}) {
  const { data: providers } = useSWR<Provider[]>("/providers", listProviders);
  const [title, setTitle] = useState("");
  const [scheduledAt, setScheduledAt] = useState(nextWeekAtTen);
  const [providerId, setProviderId] = useState("");
  const [location, setLocation] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const done = useAddSheetDone();

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const at = new Date(scheduledAt);
    if (!title.trim() || Number.isNaN(at.getTime())) {
      setError("Give the appointment a title and a valid date.");
      return;
    }
    setSubmitting(true);
    try {
      await createAppointment(memberId, {
        title: title.trim(),
        scheduled_at: at.toISOString(),
        provider_id: providerId || null,
        location: location.trim() || null,
        notes: notes.trim() || null,
      });
      setTitle("");
      setScheduledAt(nextWeekAtTen());
      setProviderId("");
      setLocation("");
      setNotes("");
      onCreated();
      done();
    } catch (err) {
      setError(errorMessage(err, "Could not add appointment."));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-xl border border-border bg-card p-4 shadow-sm"
      aria-label="Add appointment"
    >
      <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold">
        <Plus className="size-4 text-primary" aria-hidden />
        Add appointment
      </h3>
      <div className="grid items-end gap-3 sm:grid-cols-2">
        <label className="space-y-1.5 text-sm font-medium">
          Title
          <input
            required
            placeholder="e.g. Cardiology follow-up"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className={INPUT_CLASS}
          />
        </label>
        <label className="space-y-1.5 text-sm font-medium">
          Date &amp; time
          <input
            type="datetime-local"
            required
            value={scheduledAt}
            onChange={(e) => setScheduledAt(e.target.value)}
            className={INPUT_CLASS}
          />
        </label>
        <label className="space-y-1.5 text-sm font-medium">
          Doctor
          <select
            value={providerId}
            onChange={(e) => setProviderId(e.target.value)}
            className={INPUT_CLASS}
          >
            <option value="">— None —</option>
            {(providers ?? []).map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.name}
                {provider.specialty ? ` (${provider.specialty})` : ""}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1.5 text-sm font-medium">
          Location
          <input
            placeholder="Clinic / hospital"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            className={INPUT_CLASS}
          />
        </label>
        <label className="space-y-1.5 text-sm font-medium sm:col-span-2">
          Notes
          <input
            placeholder="Bring last lab report, fasting…"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className={INPUT_CLASS}
          />
        </label>
      </div>
      <button
        type="submit"
        disabled={submitting}
        className="mt-3 flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-60"
      >
        {submitting && <Loader2 className="size-4 animate-spin" aria-hidden />}
        Add appointment
      </button>
      {error && (
        <p
          role="alert"
          className="mt-3 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger"
        >
          {error}
        </p>
      )}
    </form>
  );
}
