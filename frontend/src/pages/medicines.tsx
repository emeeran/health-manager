import { Pill, Printer } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import useSWR from "swr";
import { ExportMedicinesButton } from "../components/medicines/export-medicines-button";
import { MedicationManager } from "../components/medicines/medication-manager";
import type { Medication } from "../lib/types/medication";
import type { Member } from "../lib/types/member";
import { useAddParam } from "../hooks/use-add-param";
import { useIsMobile } from "../hooks/use-is-mobile";
import { cn } from "../lib/utils";

export default function Medicines() {
  const { data: members, isLoading: membersLoading } =
    useSWR<Member[]>("/members");
  // ?member=<id> (from a member page's "Today's medicines" card) preselects.
  const [searchParams] = useSearchParams();
  const [selectedId, setSelectedId] = useState<string | null>(
    searchParams.get("member"),
  );
  // Default the picker to the first household member until a choice is made
  // (or when the preselected id is not a current member).
  const memberId =
    (selectedId && members?.some((m) => m.id === selectedId)
      ? selectedId
      : null) ??
    members?.[0]?.id ??
    "";

  const {
    data: medications,
    isLoading: medicationsLoading,
    mutate,
  } = useSWR<Medication[]>(
    memberId ? `/members/${memberId}/medications` : null,
  );
  const isMobile = useIsMobile();
  const [addOpen, closeAdd] = useAddParam();

  if (isMobile) {
    return (
      <div className="space-y-3">
        {membersLoading ? (
          <p className="p-4 text-sm text-muted-foreground">Loading members…</p>
        ) : !members || members.length === 0 ? (
          <p className="rounded-2xl bg-card p-6 text-center text-sm text-muted-foreground ring-1 ring-border/70">
            Add a family member first, then track their medicines here.
          </p>
        ) : (
          <>
            {/* Member switcher: wrapping chips, never a sideways scroll. */}
            {members.length > 1 && (
              <div
                role="radiogroup"
                aria-label="Member"
                className="flex flex-wrap gap-1.5"
              >
                {members.map((member) => (
                  <button
                    key={member.id}
                    type="button"
                    role="radio"
                    aria-checked={member.id === memberId}
                    onClick={() => setSelectedId(member.id)}
                    className={cn(
                      "flex h-9 max-w-full items-center gap-1.5 rounded-full border pl-1 pr-3 text-sm font-medium transition-colors",
                      member.id === memberId
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-card",
                    )}
                  >
                    <span
                      className={cn(
                        "flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                        member.id === memberId
                          ? "bg-primary-foreground/20"
                          : "bg-primary/15 text-primary",
                      )}
                    >
                      {member.name.charAt(0).toUpperCase()}
                    </span>
                    <span className="truncate">
                      {member.name.split(" ")[0]}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {memberId && (
              <MedicationManager
                memberId={memberId}
                medications={medications}
                isLoading={medicationsLoading}
                onChange={() => {
                  void mutate();
                }}
                mobile={{ addOpen, closeAdd }}
              />
            )}

            {memberId && (medications?.length ?? 0) > 0 && (
              <div className="flex justify-center gap-2 pt-1">
                <ExportMedicinesButton
                  memberId={memberId}
                  medications={medications}
                />
                <Link
                  to={`/members/${memberId}/medicine-schedule`}
                  className="flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-sm font-medium transition-colors hover:bg-muted"
                >
                  <Printer className="size-4" aria-hidden />
                  Print
                </Link>
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight sm:text-2xl">
            <Pill className="size-6 text-primary" aria-hidden />
            Medicines
          </h1>
          <p className="text-sm text-muted-foreground">
            The medicine schedule as one editable table, with export and print.
          </p>
        </div>
        {memberId && (
          <div className="flex items-center gap-2">
            <ExportMedicinesButton
              memberId={memberId}
              medications={medications}
            />
            <Link
              to={`/members/${memberId}/medicine-schedule`}
              className="flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-sm font-medium transition-colors hover:bg-muted"
            >
              <Printer className="size-4" aria-hidden />
              Print
            </Link>
          </div>
        )}
      </div>

      {membersLoading ? (
        <p className="p-4 text-sm text-muted-foreground">Loading members…</p>
      ) : !members || members.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border bg-card p-6 text-center text-sm text-muted-foreground">
          Add a family member first, then track their medicines here.
        </p>
      ) : (
        <>
          <label className="block max-w-xs space-y-1.5 text-sm font-medium">
            Member
            <select
              value={memberId}
              onChange={(e) => setSelectedId(e.target.value)}
              className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
            >
              {members.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name}
                </option>
              ))}
            </select>
          </label>

          {memberId && (
            <MedicationManager
              memberId={memberId}
              medications={medications}
              isLoading={medicationsLoading}
              onChange={() => {
                void mutate();
              }}
            />
          )}
        </>
      )}
    </div>
  );
}
