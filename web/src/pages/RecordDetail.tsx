import { useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Download, Eye, FileText, Loader2, Paperclip, Pencil, Trash2, Upload } from "lucide-react";
import { Button } from "@groot/ui/button";
import { Card } from "@groot/ui/card";
import { Badge } from "@groot/ui/badge";
import { DataField, DataFields } from "@groot/ui/display";
import { EmptyState } from "@groot/ui/empty-state";
import { LoadingState } from "@groot/ui/loading-spinner";
import { listRowClass } from "@groot/ui/list-row";
import { apiClient } from "@groot/shell/lib/api";
import { useAction } from "@groot/shell/lib/feedback";
import { PageLayout } from "@groot/shell/components/layout/PageLayout";
import { ResourceForm } from "../components/ResourceForm";
import { HEALTH, crud, recordFields, uploadAttachments, useCareTeam, useConditions, useMember, useProviders, useRecord } from "../lib/health";
import { formatBytes } from "@groot/shell/lib/utils";
import { formatDate, humanize, recordTitle } from "../lib/format";
import { MemberCrumbs } from "./MemberDetail";

export function RecordDetailPage() {
  const params = useParams();
  const memberId = Number(params.memberId);
  const id = Number(params.recordId);
  const navigate = useNavigate();
  const member = useMember(memberId);
  const record = useRecord(memberId, id);
  const providers = useProviders();
  const careTeam = useCareTeam(memberId);
  const conditions = useConditions(memberId);
  const [editing, setEditing] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const api = crud(`/members/${memberId}/records`);

  const save = useAction((p: Record<string, unknown>) => api.update(id, p), {
    success: "Saved",
    fallback: "Unable to save",
    invalidate: [[...HEALTH]],
  });
  const remove = useAction(() => api.remove(id), {
    confirm: { title: "Delete this record?", description: "Its attachments are deleted too.", destructive: true, confirmLabel: "Delete" },
    success: "Record deleted",
    fallback: "Unable to delete",
    invalidate: [[...HEALTH]],
    onSuccess: () => navigate(`/members/${memberId}?tab=records`),
  });
  const upload = useAction((files: FileList) => uploadAttachments(id, Array.from(files)), {
    success: "Uploaded",
    fallback: "Upload failed",
    invalidate: [[...HEALTH]],
  });
  const removeFile = useAction((fid: number) => apiClient.delete(`/attachments/${fid}`), {
    confirm: { title: "Delete this file?", destructive: true, confirmLabel: "Delete" },
    fallback: "Unable to delete",
    invalidate: [[...HEALTH]],
  });

  if (record.isLoading) return <LoadingState />;
  const r = record.data;
  if (!r) {
    return (
      <PageLayout title="Record not found">
        <Link to={`/members/${memberId}`} className="text-primary underline">
          Back
        </Link>
      </PageLayout>
    );
  }
  const provider = providers.data?.find((p) => p.id === r.providerId);
  const condition = conditions.data?.find((c) => c.id === r.conditionId);
  const text: Array<[string, string | null]> = [
    ["Complaint / reason", r.complaint],
    ["Investigations", r.investigations],
    ["Diagnosis", r.diagnosis],
    ["Clinical notes", r.clinicalData],
    ["Prescription", r.prescriptionText],
    ["Summary", r.summary],
  ];
  const title = recordTitle(r);
  // The care team, plus the record's own doctor if it has left the team, so editing keeps it.
  const doctors = careTeam.data?.map((e) => e.provider);
  if (doctors && provider && !doctors.some((d) => d.id === provider.id)) doctors.push(provider);

  return (
    <PageLayout
      title={title}
      breadcrumb={<MemberCrumbs memberId={memberId} name={member.data?.name} page={title} />}
      titleAdornment={<Badge variant="secondary">{humanize(r.recordType)}</Badge>}
      actions={
        <>
          <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
            <Pencil className="size-4" /> Edit
          </Button>
          <Button variant="destructive" size="sm" onClick={() => void remove.run()}>
            <Trash2 className="size-4" /> Delete
          </Button>
        </>
      }
    >
      <Card className="space-y-5 p-4">
        <DataFields>
          <DataField label="Date">
            {formatDate(r.recordDate)} {r.recordTime}
          </DataField>
          <DataField label="Review">{r.reviewDate ? formatDate(r.reviewDate) : "—"}</DataField>
          <DataField label="Doctor">{provider?.name || r.doctorName || "—"}</DataField>
          <DataField label="Condition">
            {condition ? <Link className="text-primary underline" to={`/members/${memberId}/conditions/${condition.id}`}>{condition.name}</Link> : "—"}
          </DataField>
        </DataFields>
        {text
          .filter(([, v]) => v)
          .map(([label, v]) => (
            <DataField key={label} label={label} valueClassName="whitespace-pre-wrap">
              {v}
            </DataField>
          ))}
        {r.tags && (
          <div className="flex flex-wrap gap-1.5">
            {r.tags.split(",").map((t) => (
              <Badge key={t} variant="outline">
                {t.trim()}
              </Badge>
            ))}
          </div>
        )}
      </Card>

      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold">Attachments</h2>
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            accept="image/*,application/pdf"
            onChange={(e) => {
              if (e.target.files?.length) void upload.run(e.target.files).then(() => (e.target.value = ""));
            }}
          />
          <Button size="sm" variant="outline" disabled={upload.isPending} onClick={() => fileInput.current?.click()}>
            {upload.isPending ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
            Upload
          </Button>
        </div>
        <Card className="overflow-hidden p-0">
          {r.attachments.length === 0 ? (
            <EmptyState icon={Paperclip} title="No files" description="Attach scans, reports or prescriptions (PDF or images, up to 50 MB)." />
          ) : (
            <ul className="divide-y divide-border">
              {r.attachments.map((a) => (
                <li key={a.id} className={listRowClass}>
                  <FileText className="size-4 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate text-sm">{a.originalName}</span>
                  <span className="text-xs text-muted-foreground">{formatBytes(a.size, 1)}</span>
                  <a href={`/api/v1/attachments/${a.id}?inline=1`} target="_blank" rel="noreferrer" aria-label="View">
                    <Button variant="ghost" size="icon-sm" render={<span />}>
                      <Eye className="size-4" />
                    </Button>
                  </a>
                  <a href={`/api/v1/attachments/${a.id}`} aria-label="Download">
                    <Button variant="ghost" size="icon-sm" render={<span />}>
                      <Download className="size-4" />
                    </Button>
                  </a>
                  <Button variant="ghost" size="icon-sm" aria-label="Delete file" onClick={() => void removeFile.run(a.id)}>
                    <Trash2 className="size-4" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </section>

      <ResourceForm
        open={editing}
        onOpenChange={setEditing}
        title="Edit record"
        fields={recordFields(doctors)}
        row={r as unknown as Record<string, unknown>}
        action={save}
      />
    </PageLayout>
  );
}
