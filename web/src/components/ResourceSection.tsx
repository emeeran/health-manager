import { useState, type ReactNode } from "react";
import { Pencil, Plus, RotateCcw, Trash2, type LucideIcon } from "lucide-react";
import { Button } from "@groot/ui/button";
import { Card } from "@groot/ui/card";
import { EmptyState, ErrorState } from "@groot/ui/empty-state";
import { SkeletonList } from "@groot/ui/loading-skeleton";
import { listRowClass } from "@groot/ui/list-row";
import { useAction } from "@groot/shell/lib/feedback";
import { cn } from "@groot/ui/lib/utils";
import { HEALTH, crud, useHealth } from "../lib/health";
import { ResourceForm, type FieldSpec } from "./ResourceForm";

interface Row {
  id: number;
}

/**
 * A card listing one collection with add, edit and delete: the building
 * block of the member page and the top-level lists.
 */
export function ResourceSection<T extends Row>({
  title,
  noun,
  path,
  fields,
  render,
  icon,
  empty,
}: {
  title?: string;
  /** "allergy": "Add allergy", "Delete allergy?". */
  noun: string;
  /** The collection path, e.g. "/members/3/allergies". */
  path: string;
  fields: FieldSpec[];
  render: (row: T) => ReactNode;
  icon: LucideIcon;
  empty?: string;
}) {
  const list = useHealth<T[]>(path);
  const api = crud(path);
  const [editing, setEditing] = useState<T | null | undefined>(undefined);
  const remove = useAction(api.remove, {
    confirm: { title: `Delete ${noun}?`, description: "This cannot be undone.", destructive: true, confirmLabel: "Delete" },
    success: `${noun.charAt(0).toUpperCase() + noun.slice(1)} deleted`,
    fallback: `Unable to delete ${noun}`,
    invalidate: [[...HEALTH]],
  });
  const save = useAction(
    (p: Record<string, unknown>) => (editing ? api.update(editing.id, p) : api.create(p)),
    { success: "Saved", fallback: `Unable to save ${noun}`, invalidate: [[...HEALTH]] },
  );

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        {title ? <h2 className="text-base font-semibold">{title}</h2> : <span />}
        <Button size="sm" variant="outline" onClick={() => setEditing(null)}>
          <Plus className="size-4" />
          Add {noun}
        </Button>
      </div>
      <Card className="overflow-hidden p-0">
        {list.isLoading ? (
          <SkeletonList rows={3} />
        ) : list.isError ? (
          <ErrorState
            title={`Failed to load`}
            description="Please try again."
            action={
              <Button variant="outline" size="sm" onClick={() => list.refetch()}>
                <RotateCcw className="size-4" />
                Retry
              </Button>
            }
          />
        ) : !list.data?.length ? (
          <EmptyState icon={icon} title={empty ?? `No ${noun} yet`} description={`Add the first ${noun}.`} />
        ) : (
          <ul className="divide-y divide-border">
            {list.data.map((row) => (
              <li key={row.id} className={cn(listRowClass, "group items-start")}>
                <div className="min-w-0 flex-1">{render(row)}</div>
                <div className="flex shrink-0 gap-1">
                  <Button variant="ghost" size="icon-sm" aria-label={`Edit ${noun}`} onClick={() => setEditing(row)}>
                    <Pencil className="size-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Delete ${noun}`}
                    className="text-muted-foreground hover:text-destructive"
                    disabled={remove.isPending}
                    onClick={() => void remove.run(row.id)}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <ResourceForm
        open={editing !== undefined}
        onOpenChange={(o) => !o && setEditing(undefined)}
        title={editing ? `Edit ${noun}` : `Add ${noun}`}
        fields={fields}
        row={(editing ?? undefined) as Record<string, unknown> | undefined}
        action={save}
      />
    </section>
  );
}
