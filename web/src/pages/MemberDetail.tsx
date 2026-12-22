import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  CalendarClock,
  FlaskConical,
  HeartPulse,
  Hospital,
  Paperclip,
  Pencil,
  Pill,
  Plus,
  ShieldAlert,
  Stethoscope,
  Trash2,
} from "lucide-react";
import { Button } from "@groot/ui/button";
import { Card } from "@groot/ui/card";
import { Badge } from "@groot/ui/badge";
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@groot/ui/breadcrumb";
import { DataField, DataFields } from "@groot/ui/display";
import { EmptyState } from "@groot/ui/empty-state";
import { LoadingState } from "@groot/ui/loading-spinner";
import { listRowClass } from "@groot/ui/list-row";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@groot/ui/tabs";
import { apiClient } from "@groot/shell/lib/api";
import { useAction } from "@groot/shell/lib/feedback";
import { PageLayout } from "@groot/shell/components/layout/PageLayout";
import { ResourceForm } from "../components/ResourceForm";
import { ResourceSection } from "../components/ResourceSection";
import { TrendChart } from "../components/TrendChart";
import {
  HEALTH,
  allergyFields,
  appointmentFields,
  conditionFields,
  crud,
  labFields,
  medicationFields,
  memberFields,
  numericIds,
  recordFields,
  useCareTeam,
  useConditions,
  useEmergency,
  useMember,
  useProviders,
  useSchedule,
  useTimeline,
  useTrends,
  vitalFields,
} from "../lib/health";
import { age, formatDate, formatDateTime, humanize, today, vitalValue } from "../lib/format";
import type { Allergy, Appointment, Condition, HealthRecord, LabResult, Medication, Vital } from "../lib/types";
import { DoseList } from "./Schedule";

const TABS = ["overview", "records", "conditions", "medicines", "labs", "vitals", "allergies", "appointments"] as const;

export function MemberCrumbs({ memberId, name, page }: { memberId: number; name?: string; page?: string }) {
  return (
    <Breadcrumb>
      <BreadcrumbList>
        <BreadcrumbItem>
          <BreadcrumbLink render={<Link to="/members" />}>Members</BreadcrumbLink>
        </BreadcrumbItem>
        <BreadcrumbSeparator />
        <BreadcrumbItem>
          {page ? (
            <BreadcrumbLink render={<Link to={`/members/${memberId}`} />}>{name}</BreadcrumbLink>
          ) : (
            <BreadcrumbPage>{name}</BreadcrumbPage>
          )}
        </BreadcrumbItem>
        {page && (
          <>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              <BreadcrumbPage>{page}</BreadcrumbPage>
            </BreadcrumbItem>
          </>
        )}
      </BreadcrumbList>
    </Breadcrumb>
  );
}

export function MemberDetailPage() {
  const id = Number(useParams().memberId);
  const member = useMember(id);
  const [params, setParams] = useSearchParams();
  const tab = TABS.includes(params.get("tab") as (typeof TABS)[number]) ? params.get("tab")! : "overview";
  const [editing, setEditing] = useState(false);
  const save = useAction((p: Record<string, unknown>) => crud("/members").update(id, p), {
    success: "Saved",
    fallback: "Unable to save",
    invalidate: [[...HEALTH]],
  });

  if (member.isLoading) return <LoadingState />;
  if (!member.data) {
    return (
      <PageLayout title="Member not found">
        <Link to="/members" className="text-primary underline">
          Back to members
        </Link>
      </PageLayout>
    );
  }
  const m = member.data;
  return (
    <PageLayout
      title={m.name}
      breadcrumb={<MemberCrumbs memberId={id} name={m.name} />}
      description={[humanize(m.relationship), age(m.birthDate), m.bloodGroup].filter(Boolean).join(" · ")}
      actions={
        <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
          <Pencil className="size-4" />
          Edit
        </Button>
      }
      maxWidth="7xl"
    >
      <Tabs value={tab} onValueChange={(t) => setParams({ tab: t }, { replace: true })}>
        <div className="overflow-x-auto">
          <TabsList>
            {TABS.map((t) => (
              <TabsTrigger key={t} value={t}>
                {humanize(t)}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value="overview" className="pt-4">
          <Overview memberId={id} />
        </TabsContent>
        <TabsContent value="records" className="pt-4">
          <Records memberId={id} />
        </TabsContent>
        <TabsContent value="conditions" className="pt-4">
          <Conditions memberId={id} />
        </TabsContent>
        <TabsContent value="medicines" className="pt-4">
          <Medicines memberId={id} />
        </TabsContent>
        <TabsContent value="labs" className="pt-4">
          <Labs memberId={id} />
        </TabsContent>
        <TabsContent value="vitals" className="pt-4">
          <Vitals memberId={id} />
        </TabsContent>
        <TabsContent value="allergies" className="pt-4">
          <Allergies memberId={id} />
        </TabsContent>
        <TabsContent value="appointments" className="pt-4">
          <Appointments memberId={id} />
        </TabsContent>
      </Tabs>
      <ResourceForm
        open={editing}
        onOpenChange={setEditing}
        title="Edit member"
        fields={memberFields}
        row={m as unknown as Record<string, unknown>}
        onSubmit={async (p) => {
          const r = await save.run(p);
          if (!r.ok) throw r.reason === "failed" ? r.error : new Error("Not saved");
        }}
      />
    </PageLayout>
  );
}

function Overview({ memberId }: { memberId: number }) {
  const card = useEmergency(memberId);
  const timeline = useTimeline(memberId);
  const schedule = useSchedule(today(), memberId);
  if (!card.data) return <LoadingState />;
  const { member: m, allergies, conditions, medications } = card.data;
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="space-y-6 lg:col-span-2">
        <Card className="space-y-4 p-4">
          <h2 className="flex items-center gap-2 font-semibold">
            <ShieldAlert className="size-4 text-destructive" /> Emergency card
          </h2>
          <DataFields>
            <DataField label="Blood group">{m.bloodGroup ?? "—"}</DataField>
            <DataField label="Born">{m.birthDate ? formatDate(m.birthDate) : "—"}</DataField>
            <DataField label="Emergency contact">
              {m.emergencyContactName ? `${m.emergencyContactName} ${m.emergencyContactPhone ?? ""}` : "—"}
            </DataField>
            <DataField label="Phone">{m.phone ?? "—"}</DataField>
          </DataFields>
          <div className="space-y-1">
            <div className="text-xs uppercase tracking-wide text-muted-foreground">Allergies</div>
            <div className="flex flex-wrap gap-1.5">
              {allergies.length === 0 ? (
                <span className="text-sm text-muted-foreground">None recorded</span>
              ) : (
                allergies.map((a) => (
                  <Badge key={a.id} variant={a.severity === "mild" ? "secondary" : "destructive"}>
                    {a.substance} ({a.severity})
                  </Badge>
                ))
              )}
            </div>
          </div>
          <div className="space-y-1">
            <div className="text-xs uppercase tracking-wide text-muted-foreground">Conditions</div>
            <div className="flex flex-wrap gap-1.5">
              {conditions.length === 0 ? (
                <span className="text-sm text-muted-foreground">None</span>
              ) : (
                conditions.map((c) => (
                  <Link key={c.id} to={`/members/${memberId}/conditions/${c.id}`}>
                    <Badge variant="outline">{c.name}</Badge>
                  </Link>
                ))
              )}
            </div>
          </div>
          <div className="space-y-1">
            <div className="text-xs uppercase tracking-wide text-muted-foreground">Current medicines</div>
            <p className="text-sm">
              {medications.length === 0 ? "None" : medications.map((x) => `${x.medicine}${x.dosage ? " " + x.dosage : ""}`).join(", ")}
            </p>
          </div>
          {(m.medicalHistory || m.familyMedicalHistory || m.notes) && (
            <div className="space-y-3">
              {m.medicalHistory && <DataField label="Medical history" valueClassName="whitespace-pre-wrap">{m.medicalHistory}</DataField>}
              {m.familyMedicalHistory && (
                <DataField label="Family history" valueClassName="whitespace-pre-wrap">{m.familyMedicalHistory}</DataField>
              )}
              {m.notes && <DataField label="Notes" valueClassName="whitespace-pre-wrap">{m.notes}</DataField>}
            </div>
          )}
        </Card>
        <section className="space-y-3">
          <h2 className="text-base font-semibold">Timeline</h2>
          <Card className="overflow-hidden p-0">
            {!timeline.data?.length ? (
              <EmptyState icon={Activity} title="Nothing yet" description="Records, labs and appointments appear here by date." />
            ) : (
              <ul className="divide-y divide-border">
                {timeline.data.slice(0, 50).map((t) => (
                  <li key={`${t.kind}${t.item.id}`}>
                    <Link
                      to={t.kind === "record" ? `/members/${memberId}/records/${t.item.id}` : `?tab=${t.kind === "lab" ? "labs" : "appointments"}`}
                      className={listRowClass}
                    >
                      {t.kind === "record" ? (
                        <Stethoscope className="size-4 text-muted-foreground" />
                      ) : t.kind === "lab" ? (
                        <FlaskConical className="size-4 text-muted-foreground" />
                      ) : (
                        <CalendarClock className="size-4 text-muted-foreground" />
                      )}
                      <span className="flex-1 truncate text-sm">{t.title}</span>
                      <span className="text-xs text-muted-foreground">{formatDate(t.date)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </section>
      </div>
      <div className="space-y-6">
        <section className="space-y-3">
          <h2 className="text-base font-semibold">Today's medicines</h2>
          {schedule.data && <DoseList schedule={schedule.data} />}
        </section>
        <CareTeam memberId={memberId} />
      </div>
    </div>
  );
}

function CareTeam({ memberId }: { memberId: number }) {
  const team = useCareTeam(memberId);
  const providers = useProviders();
  const [adding, setAdding] = useState(false);
  const put = useAction(
    (p: Record<string, unknown>) => apiClient.put(`/members/${memberId}/providers/${p.providerId}`, { uhid: p.uhid ?? null }),
    { success: "Care team updated", fallback: "Unable to update", invalidate: [[...HEALTH]] },
  );
  const remove = useAction((pid: number) => apiClient.delete(`/members/${memberId}/providers/${pid}`), {
    confirm: { title: "Remove from care team?", destructive: true, confirmLabel: "Remove" },
    fallback: "Unable to remove",
    invalidate: [[...HEALTH]],
  });
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">Care team</h2>
        <Button size="sm" variant="outline" onClick={() => setAdding(true)} disabled={!providers.data?.length}>
          <Plus className="size-4" /> Add
        </Button>
      </div>
      <Card className="overflow-hidden p-0">
        {!team.data?.length ? (
          <EmptyState
            icon={Hospital}
            title="No providers"
            description={providers.data?.length ? "Add this member's doctors." : "Add providers on the Providers page first."}
          />
        ) : (
          <ul className="divide-y divide-border">
            {team.data.map((e) => (
              <li key={e.provider.id} className={listRowClass}>
                <span className="min-w-0 flex-1 text-sm">
                  <span className="font-medium">{e.provider.name}</span>
                  <span className="block text-xs text-muted-foreground">
                    {[e.provider.specialty, e.provider.hospital, e.uhid && `UHID ${e.uhid}`].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <Button variant="ghost" size="icon-sm" aria-label="Remove" onClick={() => void remove.run(e.provider.id)}>
                  <Trash2 className="size-4" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <ResourceForm
        open={adding}
        onOpenChange={setAdding}
        title="Add to care team"
        fields={[
          { name: "providerId", label: "Provider", type: "select", required: true, options: (providers.data ?? []).map((p) => [String(p.id), p.name]) },
          { name: "uhid", label: "Patient id (UHID)", hint: "The hospital's id for this member" },
        ]}
        onSubmit={async (p) => {
          const r = await put.run(p);
          if (!r.ok) throw r.reason === "failed" ? r.error : new Error("Not saved");
        }}
      />
    </section>
  );
}

function Records({ memberId }: { memberId: number }) {
  const providers = useProviders();
  const conditions = useConditions(memberId);
  return (
    <ResourceSection<HealthRecord>
      noun="record"
      path={`/members/${memberId}/records`}
      fields={recordFields(providers.data, conditions.data)}
      toPayload={(p) => numericIds(p, "providerId", "conditionId")}
      icon={Stethoscope}
      empty="No visits or records yet"
      render={(r) => (
        <Link to={`/members/${memberId}/records/${r.id}`} className="block">
          <span className="font-medium">{r.title || r.diagnosis || humanize(r.recordType)}</span>
          <span className="ml-2 text-sm text-muted-foreground">
            {formatDate(r.recordDate)} · {humanize(r.recordType)}
            {r.doctorName && ` · ${r.doctorName}`}
          </span>
          {r.attachments.length > 0 && (
            <Badge variant="secondary" className="ml-2">
              <Paperclip className="size-3" /> {r.attachments.length}
            </Badge>
          )}
        </Link>
      )}
    />
  );
}

const statusTone = (s: string) => (s === "resolved" || s === "completed" || s === "stopped" || s === "cancelled" ? "secondary" : "outline");

function Conditions({ memberId }: { memberId: number }) {
  return (
    <ResourceSection<Condition>
      noun="condition"
      path={`/members/${memberId}/conditions`}
      fields={conditionFields}
      icon={HeartPulse}
      render={(c) => (
        <Link to={`/members/${memberId}/conditions/${c.id}`} className="block">
          <span className="font-medium">{c.name}</span>
          <Badge variant={statusTone(c.status)} className="ml-2">
            {humanize(c.status)}
          </Badge>
          {c.onsetDate && <span className="ml-2 text-sm text-muted-foreground">since {formatDate(c.onsetDate)}</span>}
        </Link>
      )}
    />
  );
}

function Medicines({ memberId }: { memberId: number }) {
  const conditions = useConditions(memberId);
  return (
    <ResourceSection<Medication>
      noun="medicine"
      path={`/members/${memberId}/medications`}
      fields={medicationFields(conditions.data)}
      toPayload={(p) => numericIds(p, "conditionId")}
      icon={Pill}
      render={(x) => (
        <div>
          <span className="font-medium">{x.medicine}</span>
          {x.dosage && <span className="ml-1 text-sm">{x.dosage}</span>}
          <Badge variant={statusTone(x.status)} className="ml-2">
            {humanize(x.status)}
          </Badge>
          <span className="block text-sm text-muted-foreground">
            {x.scheduleType === "prn"
              ? "As needed"
              : `${humanize(x.scheduleType)}: ${(x.schedule?.slots?.length ? x.schedule.slots : ["morning", "evening"]).map(humanize).join(", ")}`}
            {x.timing && ` · ${x.timing}`}
            {x.startDate && ` · from ${formatDate(x.startDate)}`}
            {x.endDate && ` to ${formatDate(x.endDate)}`}
          </span>
        </div>
      )}
    />
  );
}

function Labs({ memberId }: { memberId: number }) {
  const trends = useTrends(memberId);
  return (
    <div className="space-y-6">
      {!!trends.data?.length && (
        <section className="space-y-3">
          <h2 className="text-base font-semibold">Trends</h2>
          <div className="grid gap-3 md:grid-cols-2">
            {trends.data
              .filter((s) => s.points.length > 1)
              .map((s) => (
                <Card key={s.testName} className="space-y-1 p-4">
                  <div className="flex items-baseline justify-between">
                    <span className="font-medium">{s.testName}</span>
                    <span className="text-sm">
                      {s.latest.value} {s.units}
                      {(s.latest.flag === "high" || s.latest.flag === "low") && (
                        <Badge variant="destructive" className="ml-2">
                          {s.latest.flag}
                        </Badge>
                      )}
                    </span>
                  </div>
                  <TrendChart series={s} />
                </Card>
              ))}
          </div>
        </section>
      )}
      <ResourceSection<LabResult>
        title="Results"
        noun="lab result"
        path={`/members/${memberId}/labs`}
        fields={labFields}
        icon={FlaskConical}
        render={(l) => (
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-medium">{l.testName}</span>
            <span className="text-sm">
              {l.result} {l.units}
            </span>
            {(l.flag === "high" || l.flag === "low") && (
              <Badge variant="destructive">
                <AlertTriangle className="size-3" /> {l.flag}
              </Badge>
            )}
            <span className="text-sm text-muted-foreground">
              {l.refRange && `ref ${l.refRange}`} {l.resultDate && `· ${formatDate(l.resultDate)}`}
            </span>
          </div>
        )}
      />
    </div>
  );
}

function Vitals({ memberId }: { memberId: number }) {
  return (
    <ResourceSection<Vital>
      noun="vital"
      path={`/members/${memberId}/vitals`}
      fields={vitalFields}
      icon={Activity}
      empty="No measurements yet"
      render={(v) => (
        <div>
          <span className="font-medium">{humanize(v.vitalType)}</span>
          <span className="ml-2 text-sm">{vitalValue(v)}</span>
          <span className="ml-2 text-sm text-muted-foreground">
            {formatDateTime(v.measuredAt)}
            {v.glucoseContext && ` · ${humanize(v.glucoseContext)}`}
          </span>
        </div>
      )}
    />
  );
}

function Allergies({ memberId }: { memberId: number }) {
  return (
    <ResourceSection<Allergy>
      noun="allergy"
      path={`/members/${memberId}/allergies`}
      fields={allergyFields}
      icon={ShieldAlert}
      empty="No allergies recorded"
      render={(a) => (
        <div>
          <span className="font-medium">{a.substance}</span>
          <Badge variant={a.severity === "mild" ? "secondary" : "destructive"} className="ml-2">
            {a.severity}
          </Badge>
          {a.verified && <span className="ml-2 text-xs text-muted-foreground">verified</span>}
          {a.reaction && <span className="block text-sm text-muted-foreground">{a.reaction}</span>}
        </div>
      )}
    />
  );
}

function Appointments({ memberId }: { memberId: number }) {
  const providers = useProviders();
  const names = new Map((providers.data ?? []).map((p) => [p.id, p.name]));
  return (
    <ResourceSection<Appointment>
      noun="appointment"
      path={`/members/${memberId}/appointments`}
      fields={appointmentFields(providers.data)}
      toPayload={(p) => numericIds(p, "providerId")}
      icon={CalendarClock}
      render={(a) => (
        <div>
          <span className="font-medium">{a.title}</span>
          <Badge variant={statusTone(a.status)} className="ml-2">
            {humanize(a.status)}
          </Badge>
          <span className="block text-sm text-muted-foreground">
            {formatDateTime(a.scheduledAt)}
            {a.providerId && ` · ${names.get(a.providerId) ?? ""}`}
            {a.location && ` · ${a.location}`}
          </span>
        </div>
      )}
    />
  );
}
