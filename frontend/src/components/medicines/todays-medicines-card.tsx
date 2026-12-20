import { ChevronRight, Pill } from "lucide-react";
import { Link } from "react-router-dom";
import useSWR from "swr";
import { getToday } from "../../lib/api/dashboard";
import { doseTime } from "../../lib/types/adherence";
import type { TodayDose, TodaySummary } from "../../lib/types/today";

interface SlotGroup {
  key: string;
  slot: string;
  time: string;
  doses: TodayDose[];
}

/** Group a member's doses by slot + clock time, in schedule order. */
function groupBySlot(doses: TodayDose[]): SlotGroup[] {
  const groups = new Map<string, SlotGroup>();
  const sorted = [...doses].sort((a, b) =>
    a.scheduled_time.localeCompare(b.scheduled_time),
  );
  for (const dose of sorted) {
    const key = `${dose.slot}|${dose.scheduled_time}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        slot: dose.slot,
        time: doseTime(dose.scheduled_time),
        doses: [],
      };
      groups.set(key, group);
    }
    group.doses.push(dose);
  }
  return [...groups.values()];
}

/**
 * Compact "today's medicines" for one member: one row per dose slot, the
 * medicines as chips. Shares the household /dashboard/today fetch (same SWR
 * key as the home Today card) and filters client-side, so no extra API.
 * Renders nothing when the member has no doses today.
 */
export function TodaysMedicinesCard({ memberId }: { memberId: string }) {
  const { data } = useSWR<TodaySummary>("dashboard-today", getToday, {
    revalidateOnFocus: false,
  });
  const doses = (data?.doses ?? []).filter((d) => d.member_id === memberId);
  if (doses.length === 0) return null;
  const groups = groupBySlot(doses);

  return (
    <section
      aria-labelledby="todays-medicines-heading"
      className="rounded-xl border border-border bg-card p-4 shadow-sm"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2
          id="todays-medicines-heading"
          className="flex items-center gap-2 text-sm font-semibold"
        >
          <Pill className="size-4 text-primary" aria-hidden />
          Today&apos;s medicines
          <span className="rounded-full bg-muted px-1.5 text-xs font-medium tabular-nums text-muted-foreground">
            {doses.length}
          </span>
        </h2>
        <Link
          to={`/medicines?member=${encodeURIComponent(memberId)}`}
          className="-my-1 flex items-center gap-0.5 rounded-lg px-2 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/10"
        >
          Manage
          <ChevronRight className="size-3.5" aria-hidden />
        </Link>
      </div>
      <ul className="divide-y divide-border">
        {groups.map((group) => (
          <li
            key={group.key}
            className="flex items-start gap-3 py-2 first:pt-0 last:pb-0"
          >
            <span className="w-20 shrink-0 pt-0.5 text-xs leading-tight text-muted-foreground">
              <span className="block font-medium capitalize text-foreground">
                {group.slot}
              </span>
              <span className="tabular-nums">{group.time}</span>
            </span>
            <span className="flex min-w-0 flex-1 flex-wrap gap-1.5">
              {group.doses.map((dose) => (
                <span
                  key={dose.medication_id}
                  className="rounded-md bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary"
                  title={dose.annotation ?? undefined}
                >
                  {dose.medicine}
                  {dose.dosage ? ` ${dose.dosage}` : ""}
                  {dose.dose_count > 1 ? ` × ${dose.dose_count}` : ""}
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
