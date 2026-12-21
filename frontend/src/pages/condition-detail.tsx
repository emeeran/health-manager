import {
  ArrowLeft,
  CalendarClock,
  FlaskConical,
  Loader2,
  Pill,
  Settings2,
  Stethoscope,
} from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import useSWR from "swr";
import { LabTrendGrid } from "../components/labs/lab-trends";
import { updateCondition } from "../lib/api/conditions";
import { getConditionOverview } from "../lib/api/lab-trends";
import { recordTypeMeta } from "../lib/record-types";
import { CONDITION_STATUS_STYLES } from "../lib/types/condition";
import type { ConditionOverview, TrackedLab } from "../lib/types/lab-trend";
import { cn, errorMessage, formatDate, formatDateTime } from "../lib/utils";

const SECTION =
  "space-y-3 rounded-xl border border-border bg-card p-5 shadow-sm";

/** One chronic condition: its lab trends, medications, visits and the
 * member's next appointments, on one page. */
export default function ConditionDetail() {
  const { memberId = "", conditionId = "" } = useParams();
  const { data, error, isLoading, mutate } = useSWR<ConditionOverview>(
    ["condition-overview", memberId, conditionId],
    () => getConditionOverview(memberId, conditionId),
  );
  const back = `/members/${memberId}?tab=conditions`;

  if (isLoading) {
    return (
      <div className="flex items-center justify-center gap-2 p-16 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        Loading condition…
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="mx-auto max-w-4xl space-y-4">
        <BackLink to={back} />
        <p
          role="alert"
          className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger"
        >
          Could not load this condition. {errorMessage(error, "")}
        </p>
      </div>
    );
  }

  const { condition } = data;
  const current = data.medications.filter((m) => m.status === "active");
  const past = data.medications.filter((m) => m.status !== "active");
  const missing = data.tracked_labs.filter((t) => !t.has_data);

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <BackLink to={back} />

      <header className="space-y-1">
        <h1 className="flex flex-wrap items-center gap-2 text-2xl font-semibold tracking-tight">
          {condition.name}
          <span
            className={`rounded-full px-2 py-0.5 text-xs font-medium capitalize ${CONDITION_STATUS_STYLES[condition.status]}`}
          >
            {condition.status}
          </span>
          {condition.icd10_code && (
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground">
              ICD-10 {condition.icd10_code}
            </span>
          )}
        </h1>
        <p className="text-sm text-muted-foreground">
          {condition.onset_date
            ? `Since ${formatDate(condition.onset_date)}`
            : "Onset unknown"}
          {condition.resolution_date &&
            ` · resolved ${formatDate(condition.resolution_date)}`}
        </p>
        {condition.notes && <p className="text-sm">{condition.notes}</p>}
      </header>

      <section aria-label="Tracked tests" className={SECTION}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <FlaskConical className="size-4 text-primary" aria-hidden />
            Tracked tests
            {!condition.tracked_labs_custom && data.tracked_labs.length > 0 && (
              <span className="text-xs font-normal text-muted-foreground">
                (suggested)
              </span>
            )}
          </h2>
          <TestPicker
            memberId={memberId}
            conditionId={condition.id}
            overview={data}
            onSaved={() => void mutate()}
          />
        </div>
        {data.lab_trends.length > 0 ? (
          <LabTrendGrid series={data.lab_trends} memberId={memberId} />
        ) : (
          <p className="text-sm text-muted-foreground">
            {data.tracked_labs.length === 0
              ? "No tests are tracked for this condition yet. Choose the ones your doctor follows."
              : "No results yet for the tracked tests."}
          </p>
        )}
        {missing.length > 0 && data.lab_trends.length > 0 && (
          <p className="text-xs text-muted-foreground">
            No results yet: {missing.map((t) => t.name).join(", ")}
          </p>
        )}
      </section>

      <section aria-label="Medications" className={SECTION}>
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <Pill className="size-4 text-primary" aria-hidden />
          Medications
        </h2>
        {data.medications.length === 0 ? (
          <EmptyLinks what="medications" to={back} />
        ) : (
          <>
            <MedicationList items={current} empty="None currently taken." />
            {past.length > 0 && (
              <details>
                <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
                  Stopped or completed ({past.length})
                </summary>
                <div className="mt-2">
                  <MedicationList items={past} />
                </div>
              </details>
            )}
          </>
        )}
      </section>

      <section aria-label="Visits and records" className={SECTION}>
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <Stethoscope className="size-4 text-primary" aria-hidden />
          Visits &amp; records
        </h2>
        {data.records.length === 0 ? (
          <EmptyLinks what="records" to={back} />
        ) : (
          <ul className="divide-y divide-border">
            {data.records.map((record) => (
              <li key={record.id}>
                <Link
                  to={`/members/${memberId}/records/${record.id}`}
                  className="flex flex-wrap items-baseline justify-between gap-x-3 py-2 hover:text-primary"
                >
                  <span className="text-sm font-medium">
                    {recordTypeMeta(record.record_type).label}
                    {record.doctor_name && (
                      <span className="font-normal text-muted-foreground">
                        {" "}
                        · {record.doctor_name}
                      </span>
                    )}
                    {record.diagnosis && (
                      <span className="block text-xs font-normal text-muted-foreground">
                        {record.diagnosis}
                      </span>
                    )}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {formatDate(record.record_date)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Next appointments" className={SECTION}>
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <CalendarClock className="size-4 text-primary" aria-hidden />
          Next appointments
        </h2>
        {data.upcoming_appointments.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nothing scheduled.{" "}
            <Link
              to={`/members/${memberId}`}
              className="font-medium text-primary hover:underline"
            >
              Add an appointment
            </Link>
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {data.upcoming_appointments.map((a) => (
              <li
                key={a.id}
                className="flex flex-wrap items-baseline justify-between gap-x-3 py-2"
              >
                <span className="text-sm font-medium">
                  {a.title}
                  {a.provider_name && (
                    <span className="font-normal text-muted-foreground">
                      {" "}
                      · {a.provider_name}
                    </span>
                  )}
                </span>
                <span className="text-xs text-muted-foreground">
                  {formatDateTime(a.scheduled_at)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function BackLink({ to }: { to: string }) {
  return (
    <Link
      to={to}
      className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground max-md:hidden"
    >
      <ArrowLeft className="size-4" aria-hidden />
      Conditions
    </Link>
  );
}

function EmptyLinks({ what, to }: { what: string; to: string }) {
  return (
    <p className="text-sm text-muted-foreground">
      No {what} linked yet. Link them from{" "}
      <Link to={to} className="font-medium text-primary hover:underline">
        Conditions → Manage
      </Link>
      .
    </p>
  );
}

function MedicationList({
  items,
  empty,
}: {
  items: ConditionOverview["medications"];
  empty?: string;
}) {
  if (items.length === 0)
    return empty ? (
      <p className="text-sm text-muted-foreground">{empty}</p>
    ) : null;
  return (
    <ul className="space-y-1.5">
      {items.map((m) => (
        <li key={m.id} className="text-sm">
          <span
            className={cn(
              "font-medium",
              m.status !== "active" && "text-muted-foreground",
            )}
          >
            {m.medicine}
          </span>
          {m.dosage && <span> · {m.dosage}</span>}
          {m.timing && (
            <span className="text-muted-foreground"> · {m.timing}</span>
          )}
          <span className="block text-xs text-muted-foreground">
            {m.start_date ? `from ${formatDate(m.start_date)}` : ""}
            {m.end_date ? ` to ${formatDate(m.end_date)}` : ""}
            {m.status !== "active" && ` · ${m.status}`}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Choose which tests this condition follows (checkbox list). */
function TestPicker({
  memberId,
  conditionId,
  overview,
  onSaved,
}: {
  memberId: string;
  conditionId: string;
  overview: ConditionOverview;
  onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Tracked tests first (incl. suggestions without results), then the rest.
  const options: TrackedLab[] = [
    ...overview.tracked_labs,
    ...overview.available_labs.filter(
      (a) => !overview.tracked_labs.some((t) => t.key === a.key),
    ),
  ];

  function start() {
    setSelected(overview.tracked_labs.map((t) => t.key));
    setError(null);
    setOpen(true);
  }

  async function save(value: string[] | null) {
    setSaving(true);
    setError(null);
    try {
      await updateCondition(memberId, conditionId, { tracked_labs: value });
      setOpen(false);
      onSaved();
    } catch (err) {
      setError(errorMessage(err, "Could not save tracked tests."));
    } finally {
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={start}
        className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <Settings2 className="size-3.5" aria-hidden />
        Choose tests
      </button>
    );
  }

  return (
    <fieldset className="w-full space-y-3 rounded-lg border border-border p-3">
      <legend className="px-1 text-xs font-medium">Tests to track</legend>
      {options.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No lab results to choose from yet.
        </p>
      ) : (
        <div className="grid gap-1.5 sm:grid-cols-2">
          {options.map((option) => (
            <label key={option.key} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={selected.includes(option.key)}
                onChange={(e) =>
                  setSelected((prev) =>
                    e.target.checked
                      ? [...prev, option.key]
                      : prev.filter((k) => k !== option.key),
                  )
                }
              />
              {option.name}
              {!option.has_data && (
                <span className="text-xs text-muted-foreground">
                  (no results yet)
                </span>
              )}
            </label>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={saving}
          onClick={() => void save(selected)}
          className="flex items-center gap-2 rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-60"
        >
          {saving && <Loader2 className="size-4 animate-spin" aria-hidden />}
          Save
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted"
        >
          Cancel
        </button>
        {overview.condition.tracked_labs_custom && (
          <button
            type="button"
            disabled={saving}
            onClick={() => void save(null)}
            className="ml-auto text-xs font-medium text-primary hover:underline"
          >
            Use suggestions
          </button>
        )}
      </div>
    </fieldset>
  );
}
