import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { FlaskConical, Pencil, Pill, Stethoscope } from "lucide-react";
import { Button } from "@groot/ui/button";
import { Card } from "@groot/ui/card";
import { Badge } from "@groot/ui/badge";
import { DataField, DataFields } from "@groot/ui/display";
import { EmptyState } from "@groot/ui/empty-state";
import { LoadingState } from "@groot/ui/loading-spinner";
import { listRowClass } from "@groot/ui/list-row";
import { useAction } from "@groot/shell/lib/feedback";
import { PageLayout } from "@groot/shell/components/layout/PageLayout";
import { ResourceForm } from "../components/ResourceForm";
import { TrendChart } from "../components/TrendChart";
import { HEALTH, conditionFields, crud, useConditionOverview, useMember } from "../lib/health";
import { formatDate, humanize } from "../lib/format";
import { MemberCrumbs } from "./MemberDetail";

export function ConditionDetailPage() {
  const params = useParams();
  const memberId = Number(params.memberId);
  const id = Number(params.conditionId);
  const member = useMember(memberId);
  const { data, isLoading } = useConditionOverview(memberId, id);
  const [editing, setEditing] = useState(false);
  const save = useAction((p: Record<string, unknown>) => crud(`/members/${memberId}/conditions`).update(id, p), {
    success: "Saved",
    fallback: "Unable to save",
    invalidate: [[...HEALTH]],
  });

  if (isLoading) return <LoadingState />;
  if (!data) return <PageLayout title="Condition not found">{null}</PageLayout>;
  const c = data.condition;
  return (
    <PageLayout
      title={c.name}
      breadcrumb={<MemberCrumbs memberId={memberId} name={member.data?.name} page={c.name} />}
      titleAdornment={<Badge variant="secondary">{humanize(c.status)}</Badge>}
      actions={
        <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
          <Pencil className="size-4" /> Edit
        </Button>
      }
      maxWidth="7xl"
    >
      <Card className="space-y-4 p-4">
        <DataFields>
          <DataField label="Onset">{c.onsetDate ? formatDate(c.onsetDate) : "—"}</DataField>
          <DataField label="Resolved">{c.resolutionDate ? formatDate(c.resolutionDate) : "—"}</DataField>
          <DataField label="ICD-10">{c.icd10Code ?? "—"}</DataField>
          <DataField label="Tracked tests">{c.trackedLabs?.length ? c.trackedLabs.join(", ") : "—"}</DataField>
        </DataFields>
        {c.notes && (
          <DataField label="Notes" valueClassName="whitespace-pre-wrap">
            {c.notes}
          </DataField>
        )}
      </Card>

      <section className="space-y-3">
        <h2 className="text-base font-semibold">Tracked labs</h2>
        {data.labs.length === 0 ? (
          <Card>
            <EmptyState
              icon={FlaskConical}
              title="No tracked lab values"
              description="Name the tests to follow under Edit → Tracked lab tests; their results chart here."
            />
          </Card>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {data.labs.map((s) => (
              <Card key={s.testName} className="space-y-1 p-4">
                <div className="flex items-baseline justify-between">
                  <span className="font-medium">{s.testName}</span>
                  <span className="text-sm">
                    {s.latest.value} {s.units}
                  </span>
                </div>
                <TrendChart series={s} />
              </Card>
            ))}
          </div>
        )}
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="space-y-3">
          <h2 className="text-base font-semibold">Medicines</h2>
          <Card className="overflow-hidden p-0">
            {data.medications.length === 0 ? (
              <EmptyState icon={Pill} title="None linked" description="Pick this condition on a medicine to link it." />
            ) : (
              <ul className="divide-y divide-border">
                {data.medications.map((m) => (
                  <li key={m.id} className={listRowClass}>
                    <Pill className="size-4 text-muted-foreground" />
                    <span className="flex-1 text-sm">
                      {m.medicine} {m.dosage}
                    </span>
                    <Badge variant="outline">{humanize(m.status)}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </section>
        <section className="space-y-3">
          <h2 className="text-base font-semibold">Visits</h2>
          <Card className="overflow-hidden p-0">
            {data.records.length === 0 ? (
              <EmptyState icon={Stethoscope} title="None linked" description="Pick this condition on a record to link it." />
            ) : (
              <ul className="divide-y divide-border">
                {data.records.map((r) => (
                  <li key={r.id}>
                    <Link to={`/members/${memberId}/records/${r.id}`} className={listRowClass}>
                      <Stethoscope className="size-4 text-muted-foreground" />
                      <span className="flex-1 truncate text-sm">{r.title || r.diagnosis || humanize(r.recordType)}</span>
                      <span className="text-xs text-muted-foreground">{formatDate(r.recordDate)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </section>
      </div>

      <ResourceForm
        open={editing}
        onOpenChange={setEditing}
        title="Edit condition"
        fields={conditionFields}
        row={c as unknown as Record<string, unknown>}
        onSubmit={async (p) => {
          const r = await save.run(p);
          if (!r.ok) throw r.reason === "failed" ? r.error : new Error("Not saved");
        }}
      />
    </PageLayout>
  );
}
