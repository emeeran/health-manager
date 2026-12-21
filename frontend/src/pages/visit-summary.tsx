import { ArrowLeft, Loader2, Printer } from "lucide-react";
import type { ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import useSWR from "swr";
import { useEscapeNavigation } from "../hooks/use-escape-navigation";
import { listAppointments } from "../lib/api/appointments";
import { getLabTrends } from "../lib/api/lab-trends";
import { listMedications } from "../lib/api/medications";
import { getEmergencyCard } from "../lib/api/member-emergency";
import { getMember } from "../lib/api/members";
import { printPage } from "../lib/desktop";
import { formatLabValue } from "../lib/types/lab-trend";
import { errorMessage, formatDate, formatDateTime } from "../lib/utils";

/** Whole years between an ISO birth date and now; null if unparseable. */
function ageFrom(birthDate: string): number | null {
  // Parse YYYY-MM-DD as local midnight; `new Date("YYYY-MM-DD")` is UTC and
  // lands on the previous day west of Greenwich.
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(birthDate);
  const born = match
    ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    : new Date(birthDate);
  if (Number.isNaN(born.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - born.getFullYear();
  const beforeBirthday =
    now.getMonth() < born.getMonth() ||
    (now.getMonth() === born.getMonth() && now.getDate() < born.getDate());
  if (beforeBirthday) age -= 1;
  return age >= 0 ? age : null;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section
      aria-label={title}
      className="break-inside-avoid border-t border-neutral-300 pt-3"
    >
      <h2 className="mb-1.5 text-xs font-semibold tracking-wide text-neutral-600 uppercase">
        {title}
      </h2>
      {children}
    </section>
  );
}

function None() {
  return <p className="text-sm text-neutral-500">None recorded</p>;
}

/**
 * Printable one-page summary to hand to a doctor. Lives outside AppLayout
 * (like the medicine schedule) so no app chrome appears in print output.
 * Composed entirely from existing endpoints.
 */
export default function VisitSummary() {
  const { memberId = "" } = useParams();
  useEscapeNavigation();

  const key = (part: string) =>
    memberId ? `/members/${memberId}/${part}` : null;
  const member = useSWR(memberId ? `/members/${memberId}` : null, () =>
    getMember(memberId),
  );
  const card = useSWR(key("emergency"), () => getEmergencyCard(memberId));
  const meds = useSWR(key("medications?status=active"), () =>
    listMedications(memberId, { status: "active" }),
  );
  const trends = useSWR(key("labs/trends"), () => getLabTrends(memberId));
  const appts = useSWR(key("appointments"), () => listAppointments(memberId));

  const error =
    member.error ?? card.error ?? meds.error ?? trends.error ?? appts.error;
  const { data: m } = member;
  const { data: emergency } = card;
  const { data: activeMeds } = meds;
  const { data: trendData } = trends;
  const { data: apptData } = appts;

  const back = (
    <div className="flex items-center justify-between print:hidden">
      <Link
        to={`/members/${memberId}`}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeft className="size-4" aria-hidden />
        Back to member
      </Link>
      <button
        type="button"
        onClick={printPage}
        className="flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
      >
        <Printer className="size-4" aria-hidden />
        Print / Save PDF
      </button>
    </div>
  );

  if (error) {
    return (
      <div className="mx-auto max-w-3xl space-y-6 p-4">
        {back}
        <p role="alert" className="text-sm text-destructive">
          Could not load the visit summary. {errorMessage(error, "")}
        </p>
      </div>
    );
  }
  if (!m || !emergency || !activeMeds || !trendData || !apptData) {
    return (
      <div className="flex items-center justify-center gap-2 p-10 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        Loading visit summary…
      </div>
    );
  }

  const age = m.birth_date ? ageFrom(m.birth_date) : null;
  const today = new Date();
  const upcoming = apptData
    .filter(
      (a) => a.status === "scheduled" && new Date(a.scheduled_at) >= today,
    )
    .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at))
    .slice(0, 3);
  const labs = [...trendData].sort((a, b) => a.name.localeCompare(b.name));
  const basics: [string, string][] = [
    [
      "Date of birth",
      m.birth_date
        ? `${formatDate(m.birth_date)}${age !== null ? ` (${age} yrs)` : ""}`
        : "—",
    ],
    ["Sex", m.sex ?? "—"],
    ["Blood group", m.blood_group ?? "—"],
    [
      "Emergency contact",
      m.emergency_contact_name
        ? `${m.emergency_contact_name}${m.emergency_contact_phone ? `, ${m.emergency_contact_phone}` : ""}`
        : "—",
    ],
  ];

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-4 print:max-w-none print:p-0">
      {back}

      <article className="space-y-4 rounded-lg border border-neutral-300 bg-white p-6 text-sm text-black print:rounded-none print:border-0 print:p-0">
        <header>
          <p className="text-xs tracking-wide text-neutral-600 uppercase">
            Doctor visit summary
          </p>
          <h1 className="text-2xl font-semibold">{m.name}</h1>
          <dl className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1">
            {basics.map(([label, value]) => (
              <div key={label} className="flex gap-2">
                <dt className="text-neutral-600">{label}:</dt>
                <dd className="font-medium">{value}</dd>
              </div>
            ))}
          </dl>
        </header>

        <Section title="Active conditions">
          {emergency.conditions.length === 0 ? (
            <None />
          ) : (
            <ul className="list-inside list-disc">
              {emergency.conditions.map((c) => (
                <li key={`${c.name}-${c.status}`}>
                  {c.name}{" "}
                  <span className="text-neutral-600">({c.status})</span>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="Active medications">
          {activeMeds.length === 0 ? (
            <None />
          ) : (
            <ul className="space-y-0.5">
              {activeMeds.map((med) => (
                <li key={med.id}>
                  <span className="font-medium">{med.medicine}</span>
                  {med.dosage && ` · ${med.dosage}`}
                  {med.timing && (
                    <span className="text-neutral-600"> · {med.timing}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="Allergies">
          {emergency.allergies.length === 0 ? (
            <None />
          ) : (
            <ul className="space-y-0.5">
              {emergency.allergies.map((a) => (
                <li key={a.substance}>
                  <span className="font-medium">{a.substance}</span>
                  <span className="text-neutral-600">
                    {" "}
                    · {a.severity}
                    {a.reaction ? ` · ${a.reaction}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="Recent lab results">
          {labs.length === 0 ? (
            <None />
          ) : (
            <table className="w-full text-left">
              <thead className="text-xs text-neutral-600">
                <tr>
                  <th className="py-0.5 font-medium">Test</th>
                  <th className="py-0.5 font-medium">Latest</th>
                  <th className="py-0.5 font-medium">Date</th>
                  <th className="py-0.5 font-medium">Range</th>
                </tr>
              </thead>
              <tbody>
                {labs.map((s) => {
                  const flag = s.latest.flag;
                  const abnormal = flag === "low" || flag === "high";
                  return (
                    <tr
                      key={s.key}
                      className="break-inside-avoid border-t border-neutral-200"
                    >
                      <td className="py-0.5">{s.name}</td>
                      <td className={abnormal ? "py-0.5 font-bold" : "py-0.5"}>
                        {formatLabValue(s.latest.value)}
                        {s.unit ? ` ${s.unit}` : ""}
                      </td>
                      <td className="py-0.5">{formatDate(s.latest.date)}</td>
                      <td className={abnormal ? "py-0.5 font-bold" : "py-0.5"}>
                        {abnormal
                          ? flag === "high"
                            ? "HIGH (out of range)"
                            : "LOW (out of range)"
                          : flag === "normal"
                            ? "In range"
                            : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Section>

        <Section title="Upcoming appointments">
          {upcoming.length === 0 ? (
            <None />
          ) : (
            <ul className="space-y-0.5">
              {upcoming.map((a) => (
                <li key={a.id}>
                  <span className="font-medium">{a.title}</span>
                  <span className="text-neutral-600">
                    {" "}
                    · {formatDateTime(a.scheduled_at)}
                    {a.provider_name ? ` · ${a.provider_name}` : ""}
                    {a.location ? ` · ${a.location}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <footer className="border-t border-neutral-300 pt-3 text-xs text-neutral-600">
          Generated on {formatDate(today.toISOString())} from Family Health
          Manager. For reference only; not a substitute for medical records.
        </footer>
      </article>
    </div>
  );
}
