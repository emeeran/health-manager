import { useState } from "react";
import dayjs from "dayjs";
import { ChevronLeft, ChevronRight, Pill } from "lucide-react";
import { Button } from "@groot/ui/button";
import { Card } from "@groot/ui/card";
import { Badge } from "@groot/ui/badge";
import { EmptyState } from "@groot/ui/empty-state";
import { LoadingState } from "@groot/ui/loading-spinner";
import { PageLayout } from "@groot/shell/components/layout/PageLayout";
import { useMembers, useSchedule } from "../lib/health";
import { formatDate, humanize, today } from "../lib/format";
import type { DaySchedule } from "../lib/types";

/** A day's doses grouped by slot, with the as-needed medicines below. */
export function DoseList({ schedule, names }: { schedule: DaySchedule; names?: Map<number, string> }) {
  if (schedule.doses.length === 0 && schedule.prn.length === 0) {
    return (
      <Card>
        <EmptyState icon={Pill} title="No medicines due" description="Active medicines with a schedule show here." />
      </Card>
    );
  }
  const slots = [...new Set(schedule.doses.map((d) => d.slot))];
  return (
    <Card className="overflow-hidden p-0">
      <ul className="divide-y divide-border">
        {slots.map((slot) => {
          const doses = schedule.doses.filter((d) => d.slot === slot);
          return (
            <li key={slot} className="space-y-2 px-4 py-3">
              <div className="flex items-baseline justify-between text-xs uppercase tracking-wide text-muted-foreground">
                <span>{humanize(slot)}</span>
                <span>{doses[0].time}</span>
              </div>
              {doses.map((d) => (
                <div key={`${d.medicationId}-${slot}`} className="flex items-center gap-2 text-sm">
                  <Pill className="size-4 text-primary" />
                  <span className="flex-1">
                    {names && <span className="text-muted-foreground">{names.get(d.memberId)} · </span>}
                    {d.medicine}
                    {d.dosage && <span className="text-muted-foreground"> {d.dosage}</span>}
                  </span>
                  {d.count > 1 && <Badge variant="secondary">×{d.count}</Badge>}
                  {d.note && <span className="text-xs text-muted-foreground">{d.note}</span>}
                </div>
              ))}
            </li>
          );
        })}
        {schedule.prn.length > 0 && (
          <li className="space-y-2 px-4 py-3">
            <div className="text-xs uppercase tracking-wide text-muted-foreground">As needed</div>
            {schedule.prn.map((d) => (
              <div key={d.medicationId} className="flex items-center gap-2">
                <Pill className="size-4 text-muted-foreground" />
                <span className="text-sm">
                  {names && <span className="text-muted-foreground">{names.get(d.memberId)} · </span>}
                  {d.medicine} {d.dosage && <span className="text-muted-foreground">{d.dosage}</span>}
                </span>
              </div>
            ))}
          </li>
        )}
      </ul>
    </Card>
  );
}

export function SchedulePage() {
  const [date, setDate] = useState(today());
  const { data, isLoading } = useSchedule(date);
  const members = useMembers();
  const names = new Map((members.data ?? []).map((m) => [m.id, m.name]));
  const shift = (days: number) => setDate(dayjs(date).add(days, "day").format("YYYY-MM-DD"));
  return (
    <PageLayout
      title="Medicine schedule"
      description={formatDate(date)}
      actions={
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon-sm" aria-label="Previous day" onClick={() => shift(-1)}>
            <ChevronLeft className="size-4" />
          </Button>
          <Button variant="outline" size="sm" onClick={() => setDate(today())}>
            Today
          </Button>
          <Button variant="outline" size="icon-sm" aria-label="Next day" onClick={() => shift(1)}>
            <ChevronRight className="size-4" />
          </Button>
        </div>
      }
    >
      {isLoading || !data ? <LoadingState /> : <DoseList schedule={data} names={names} />}
    </PageLayout>
  );
}
