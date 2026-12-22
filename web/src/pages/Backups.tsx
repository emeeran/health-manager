import { DatabaseBackup, Download, Loader2, Plus } from "lucide-react";
import { Button } from "@groot/ui/button";
import { Card } from "@groot/ui/card";
import { EmptyState } from "@groot/ui/empty-state";
import { LoadingState } from "@groot/ui/loading-spinner";
import { listRowClass } from "@groot/ui/list-row";
import { apiClient } from "@groot/shell/lib/api";
import { useAction } from "@groot/shell/lib/feedback";
import { PageLayout } from "@groot/shell/components/layout/PageLayout";
import { HEALTH, useHealth } from "../lib/health";
import { formatBytes } from "@groot/shell/lib/utils";
import { formatDateTime } from "../lib/format";
import type { Backup } from "../lib/types";

export function BackupsPage() {
  const { data, isLoading } = useHealth<Backup[]>("/backups");
  const create = useAction(() => apiClient.post<Backup>("/backups"), {
    success: (b) => `Backup ${b.name} saved`,
    fallback: "Backup failed",
    invalidate: [[...HEALTH]],
  });
  return (
    <PageLayout
      title="Backups"
      description="A database snapshot is taken nightly (the newest 14 are kept). Files attached to records are in Storage → records."
      actions={
        <Button size="sm" onClick={() => void create.run()} disabled={create.isPending}>
          {create.isPending ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
          Back up now
        </Button>
      }
    >
      {isLoading ? (
        <LoadingState />
      ) : !data?.length ? (
        <Card>
          <EmptyState icon={DatabaseBackup} title="No backups yet" description="The first runs tonight, or take one now." />
        </Card>
      ) : (
        <Card className="overflow-hidden p-0">
          <ul className="divide-y divide-border">
            {data.map((b) => (
              <li key={b.path} className={listRowClass}>
                <DatabaseBackup className="size-4 text-muted-foreground" />
                <span className="flex-1 text-sm">{b.name}</span>
                <span className="text-xs text-muted-foreground">
                  {formatBytes(b.size, 1)} · {formatDateTime(b.createdAt)}
                </span>
                <a href={`/api/v1/storage/files/download?filePath=${encodeURIComponent(b.path)}`} aria-label="Download">
                  <Button variant="ghost" size="icon-sm" render={<span />}>
                    <Download className="size-4" />
                  </Button>
                </a>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <p className="text-sm text-muted-foreground">
        To restore: stop the server, replace the database file (DATABASE_URL) with a snapshot, and start it again.
      </p>
    </PageLayout>
  );
}
