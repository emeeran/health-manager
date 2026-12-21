import { Suspense, lazy, useState } from "react";
import { Link } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  CalendarPlus,
  ChevronDown,
  HeartPulse,
  Radar,
  ScanLine,
} from "lucide-react";
import {
  ALERT_SEVERITY_STYLES,
  type DashboardAlert,
  type MemberScore,
} from "../../lib/types/dashboard";
import type { Member } from "../../lib/types/member";

const inputChip =
  "flex items-center gap-2 rounded-xl border border-border bg-card px-4 py-2 text-sm font-medium shadow-sm transition-colors hover:border-primary/50";

const FamilyRadar = lazy(() => import("./family-radar"));

/** Dismissal-free alert strip (severity-colored) from the dashboard feed. */
export function AlertStrip({ alerts }: { alerts: DashboardAlert[] }) {
  if (alerts.length === 0) return null;
  return (
    <section aria-label="Health alerts" className="space-y-2">
      {alerts.slice(0, 4).map((alert) => (
        <div
          key={alert.id}
          role="alert"
          className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-sm ${ALERT_SEVERITY_STYLES[alert.severity] ?? ALERT_SEVERITY_STYLES.low}`}
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="font-medium">{alert.title}</p>
            <p className="mt-0.5 text-xs opacity-80">
              {alert.message}
              {alert.member_name ? ` · ${alert.member_name}` : ""}
            </p>
          </div>
        </div>
      ))}
    </section>
  );
}

/** Member chips row linking to each member's page. */
export function FamilyStrip({ members }: { members: Member[] }) {
  if (members.length === 0) return null;
  return (
    <nav aria-label="Family members" className="flex flex-wrap gap-2">
      {members.map((member) => (
        <Link
          key={member.id}
          to={`/members/${member.id}`}
          className={inputChip}
        >
          <span className="flex size-6 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary">
            {member.name.charAt(0).toUpperCase()}
          </span>
          {member.name}
        </Link>
      ))}
    </nav>
  );
}

const actionClass =
  "flex min-h-10 min-w-0 items-center justify-center gap-1 rounded-lg border border-border bg-card px-1.5 text-xs font-medium shadow-sm transition-colors hover:border-primary/50 hover:bg-primary/5 sm:px-3 sm:text-sm";

/** Quick actions: scan a record / new record / add vital. */
export function QuickActions({
  firstMemberId,
  onScan,
}: {
  firstMemberId: string;
  onScan: () => void;
}) {
  const links = [
    {
      label: "New record",
      icon: CalendarPlus,
      to: firstMemberId ? `/members/${firstMemberId}` : "/members",
    },
    {
      label: "Add vital",
      icon: Activity,
      to: firstMemberId ? `/members/${firstMemberId}?tab=trends` : "/members",
    },
  ];
  return (
    <div
      role="group"
      aria-label="Quick actions"
      className="grid grid-cols-3 gap-2 sm:flex sm:flex-wrap"
    >
      <button
        type="button"
        onClick={onScan}
        disabled={!firstMemberId}
        aria-label="Scan record"
        title="Photograph a record, or drop a file on this page"
        className={`${actionClass} border-primary/40 text-primary disabled:opacity-50`}
      >
        <ScanLine className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate">Scan</span>
      </button>
      {links.map(({ label, icon: Icon, to }) => (
        <Link key={label} to={to} className={actionClass}>
          <Icon className="size-3.5 shrink-0 text-primary" aria-hidden />
          <span className="truncate">{label}</span>
        </Link>
      ))}
    </div>
  );
}

/** Per-member health scores in one compact card (+ radar comparison when
 * ≥2 members). Rows stack vertically and never scroll sideways. */
export function HealthOverview({
  scores,
  members,
}: {
  scores: MemberScore[];
  members: Member[];
}) {
  const [compareOpen, setCompareOpen] = useState(false);
  if (scores.length === 0) return null;
  const nameOf = (score: MemberScore) =>
    score.name ||
    members.find((member) => member.id === score.member_id)?.name ||
    "Member";

  const withBreakdown = scores.filter(
    (score) =>
      score.score_breakdown && Object.keys(score.score_breakdown).length > 0,
  );
  const sharedKeys =
    withBreakdown.length >= 2 &&
    withBreakdown.every(
      (score) =>
        Object.keys(score.score_breakdown ?? []).length ===
        Object.keys(withBreakdown[0].score_breakdown ?? []).length,
    )
      ? Object.keys(withBreakdown[0].score_breakdown ?? {})
      : null;

  return (
    <section
      aria-label="Health overview"
      className="min-w-0 overflow-hidden rounded-xl border border-border bg-card shadow-sm"
    >
      <div className="flex items-center gap-2 px-3 pb-1 pt-2.5">
        <h2 className="flex min-w-0 flex-1 items-center gap-2 text-sm font-semibold">
          <HeartPulse className="size-4 shrink-0 text-primary" aria-hidden />
          Health overview
        </h2>
        {sharedKeys && (
          <button
            type="button"
            onClick={() => setCompareOpen((open) => !open)}
            aria-expanded={compareOpen}
            className="-my-1 flex min-h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Radar className="size-3.5" aria-hidden />
            {compareOpen ? "Hide comparison" : "Compare"}
          </button>
        )}
      </div>
      <ul className="divide-y divide-border">
        {scores.map((score) => (
          <ScoreRow key={score.member_id} score={score} name={nameOf(score)} />
        ))}
      </ul>
      {sharedKeys && compareOpen && (
        <div className="min-w-0 overflow-hidden border-t border-border">
          <Suspense
            fallback={
              <div className="p-10 text-center text-sm text-muted-foreground">
                Loading chart…
              </div>
            }
          >
            <FamilyRadar scores={withBreakdown} keys={sharedKeys} />
          </Suspense>
        </div>
      )}
    </section>
  );
}

const RISK_DOT: Record<string, string> = {
  high: "bg-danger",
  moderate: "bg-warning",
  low: "bg-emerald-500",
};

/** One member's score row: name + risk, score with bar, expandable reasons. */
function ScoreRow({ score, name }: { score: MemberScore; name: string }) {
  const [open, setOpen] = useState(false);
  const reasons = Object.entries(score.score_breakdown ?? {});
  const value = Math.max(0, Math.min(100, score.health_score));

  return (
    <li className="min-w-0">
      <div className="flex items-center gap-2.5 px-3 py-2">
        <Link
          to={score.member_id ? `/members/${score.member_id}` : "/members"}
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg hover:text-primary"
        >
          <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary">
            {name.charAt(0).toUpperCase()}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">{name}</span>
            {score.risk_level && (
              <span className="flex items-center gap-1 text-[11px] capitalize leading-tight text-muted-foreground">
                <span
                  className={`size-1.5 shrink-0 rounded-full ${RISK_DOT[score.risk_level] ?? RISK_DOT.low}`}
                  aria-hidden
                />
                {score.risk_level} risk
              </span>
            )}
          </span>
        </Link>
        <div className="w-14 shrink-0 text-right">
          <p className="text-sm font-semibold leading-none tabular-nums">
            {score.health_score}
            <span className="text-[10px] font-normal text-muted-foreground">
              /100
            </span>
          </p>
          <div
            className="mt-1 h-1 w-full overflow-hidden rounded-full bg-muted"
            role="meter"
            aria-label={`${name} health score`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={value}
          >
            <div
              className="h-full rounded-full bg-primary"
              style={{ width: `${value}%` }}
            />
          </div>
        </div>
        {reasons.length > 0 && (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-label={`${open ? "Hide" : "Show"} score details for ${name}`}
            className="-mr-1.5 flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <ChevronDown
              className={`size-4 transition-transform ${open ? "rotate-180" : ""}`}
              aria-hidden
            />
          </button>
        )}
      </div>
      {open && reasons.length > 0 && (
        <ul className="space-y-1 bg-muted/40 px-3 py-2 text-xs">
          {reasons.map(([key, item]) => (
            <li key={key} className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 text-muted-foreground">
                {item.label}
              </span>
              <span className="shrink-0 font-medium tabular-nums">
                {item.score}/{item.max}
              </span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
