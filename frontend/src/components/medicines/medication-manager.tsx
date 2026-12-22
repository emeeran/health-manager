import { Check, Loader2, Pencil, Pill, Plus, Trash2, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import useSWR from "swr";
import {
  createMedication,
  deleteMedication,
  updateMedication,
} from "../../lib/api/medications";
import { RefillBadge } from "./refill-badge";
import { listProviders } from "../../lib/api/providers";
import {
  DEFAULT_SLOT_TIMES,
  DOSE_FORMS,
  MEDICATION_SLOTS,
  MEDICATION_STATUSES,
  SCHEDULE_TYPES,
  REFILL_WARN_DAYS,
  SCHEDULE_TYPE_LABELS,
  SLOT_LABELS,
  doseFormClass,
  extendedSupplyEnd,
  medicationDurationLabel,
  medicationSlotTime,
  usedMedicationSlots,
  type Medication,
  type MedicationSlot,
  type MedicationStatus,
  type ScheduleType,
} from "../../lib/types/medication";
import { INPUT_CLASS, cn, errorMessage, todayIso } from "../../lib/utils";
import { useConfirm } from "../shared/confirm-dialog";
import { Modal } from "../shared/modal";
import { BottomSheet } from "../mobile/bottom-sheet";

export function MedicationManager({
  memberId,
  medications,
  isLoading,
  onChange,
  mobile,
}: {
  memberId: string;
  medications?: Medication[];
  isLoading: boolean;
  onChange: () => void;
  /** Phones: a card per medicine (no wide table); the add form opens in a
   * bottom sheet driven by the page (`?add=1`). */
  mobile?: { addOpen: boolean; closeAdd: () => void };
}) {
  const active = (medications ?? []).filter((med) => med.status === "active");
  // Entry form stays collapsed so the page leads with the schedule table;
  // the same reveal pattern as vaccinations/conditions.
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Medication | null>(null);
  // One column per slot actually in use, canonical morning→bedtime order.
  const slots = usedMedicationSlots(active);

  if (mobile) {
    return (
      <section aria-label="Manage medicines" className="space-y-3">
        {mobile.addOpen && (
          <BottomSheet
            title="Add medicine"
            onClose={mobile.closeAdd}
            closeOnBackdrop={false}
          >
            <AddMedicationForm
              memberId={memberId}
              bare
              onCreated={() => {
                onChange();
                mobile.closeAdd();
              }}
            />
          </BottomSheet>
        )}
        {isLoading ? (
          <div className="flex items-center justify-center gap-2 p-10 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            Loading medicines…
          </div>
        ) : active.length === 0 ? (
          <p className="rounded-2xl bg-card p-6 text-center text-sm text-muted-foreground ring-1 ring-border/70">
            No active medicines. Tap + to add one.
          </p>
        ) : (
          <ul aria-label="Medicine schedule" className="space-y-2">
            {active.map((med) => (
              <MedicationCard
                key={med.id}
                memberId={memberId}
                medication={med}
                onChange={onChange}
                onEdit={() => setEditing(med)}
              />
            ))}
          </ul>
        )}
        {editing && (
          <EditMedicationDialog
            key={editing.id}
            memberId={memberId}
            medication={editing}
            onClose={() => setEditing(null)}
            onSaved={() => {
              setEditing(null);
              onChange();
            }}
          />
        )}
      </section>
    );
  }

  return (
    <section aria-label="Manage medicines" className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
          <Pill className="size-5 text-primary" aria-hidden />
          Medicine schedule
        </h2>
        <button
          type="button"
          aria-expanded={formOpen}
          onClick={() => setFormOpen((open) => !open)}
          className="flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-sm font-medium transition-colors hover:bg-muted"
        >
          {formOpen ? (
            <X className="size-4" aria-hidden />
          ) : (
            <Plus className="size-4 text-primary" aria-hidden />
          )}
          {formOpen ? "Cancel" : "Add medicine"}
        </button>
      </div>

      {formOpen && (
        <AddMedicationForm
          memberId={memberId}
          onCreated={() => {
            onChange();
            setFormOpen(false);
          }}
        />
      )}

      {isLoading ? (
        <div className="flex items-center justify-center gap-2 p-10 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          Loading medicines…
        </div>
      ) : active.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border bg-card p-6 text-center text-sm text-muted-foreground">
          No active medicines for this member.
        </p>
      ) : (
        // overflow-x-auto is only a fallback for very narrow windows: the
        // columns wrap so the table fits the page without scrolling.
        <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-sm">
          {/* The v1-style schedule table: one row per medicine, one column
              per dose time, editable in place. The dose form badge sits
              beside the name rather than in a column of its own. */}
          <table className="w-full text-xs" aria-label="Medicine schedule">
            <thead>
              <tr className="border-b border-border text-left align-bottom uppercase leading-tight tracking-wide text-muted-foreground">
                <th className="px-3 py-2 font-semibold">Medicine</th>
                {slots.map((slot) => (
                  <th
                    key={slot}
                    className="px-1.5 py-2 text-center font-semibold"
                  >
                    {SLOT_LABELS[slot]}
                  </th>
                ))}
                <th className="px-1.5 py-2 font-semibold">Food</th>
                <th className="px-1.5 py-2 font-semibold">Duration</th>
                <th className="hidden px-1.5 py-2 font-semibold xl:table-cell">
                  Rx by
                </th>
                <th className="px-1 py-2 font-semibold" aria-label="Actions" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {active.map((med) => (
                <MedicationRow
                  key={med.id}
                  memberId={memberId}
                  medication={med}
                  slots={slots}
                  onChange={onChange}
                  onEdit={() => setEditing(med)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing && (
        <EditMedicationDialog
          key={editing.id}
          memberId={memberId}
          medication={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            onChange();
          }}
        />
      )}
    </section>
  );
}

const SCHEDULE_BADGES: Record<ScheduleType, string> = {
  daily: "bg-primary/10 text-primary",
  prn: "bg-muted text-muted-foreground",
  taper: "bg-warning/15 text-warning-foreground",
  cycle: "bg-primary/10 text-primary",
};

/** Toggle one slot in a canonical morning→bedtime sorted copy. */
function toggleSlot(
  slots: MedicationSlot[],
  slot: MedicationSlot,
): MedicationSlot[] {
  return slots.includes(slot)
    ? slots.filter((value) => value !== slot)
    : [...slots, slot].sort(
        (a, b) => MEDICATION_SLOTS.indexOf(a) - MEDICATION_SLOTS.indexOf(b),
      );
}

/**
 * Every assigned slot carries its clock time so the dose rings at exactly
 * the time shown, not the household default.
 */
function assignedSlotTimes(
  slots: MedicationSlot[],
  slotTimes: Record<MedicationSlot, string>,
): Record<string, string> {
  return Object.fromEntries(
    MEDICATION_SLOTS.filter((slot) => slots.includes(slot)).map((slot) => [
      slot,
      slotTimes[slot],
    ]),
  );
}

/**
 * Shared submit mechanics for the add form and the edit dialog: clear the
 * error, flip the submitting flag, surface failures, reset on completion.
 */
async function submitForm(
  event: FormEvent<HTMLFormElement>,
  run: () => Promise<void>,
  setError: (error: string | null) => void,
  setSubmitting: (submitting: boolean) => void,
  fallback: string,
): Promise<void> {
  event.preventDefault();
  setError(null);
  setSubmitting(true);
  try {
    await run();
  } catch (err) {
    setError(errorMessage(err, fallback));
  } finally {
    setSubmitting(false);
  }
}

/** Refill and delete for one medicine, shared by the table row and card. */
function useMedicationActions(
  memberId: string,
  medication: Medication,
  onChange: () => void,
) {
  const [busy, setBusy] = useState<"delete" | "refill" | null>(null);
  const confirm = useConfirm();
  const [error, setError] = useState<string | null>(null);

  /** Push the supply end forward by one course (duration_days, else 30). */
  async function refilled() {
    setBusy("refill");
    setError(null);
    try {
      await updateMedication(memberId, medication.id, {
        end_date: extendedSupplyEnd(medication),
      });
      onChange();
    } catch {
      setError("Refill update failed");
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    const ok = await confirm({
      title: `Delete ${medication.medicine}?`,
      message: "This cannot be undone.",
      confirmLabel: "Delete",
    });
    if (!ok) return;
    setBusy("delete");
    setError(null);
    try {
      await deleteMedication(memberId, medication.id);
      onChange();
    } catch {
      setError("Delete failed");
    } finally {
      setBusy(null);
    }
  }

  return { busy, error, refilled, remove };
}

/** Phone card for one medicine: name, dose times, notes and actions. */
function MedicationCard({
  memberId,
  medication,
  onChange,
  onEdit,
}: {
  memberId: string;
  medication: Medication;
  onChange: () => void;
  onEdit: () => void;
}) {
  const { busy, error, refilled, remove } = useMedicationActions(
    memberId,
    medication,
    onChange,
  );
  const slots = MEDICATION_SLOTS.filter((slot) =>
    medication.schedule_json?.slots?.includes(slot),
  );
  const needsRefill =
    medication.days_remaining !== null &&
    medication.days_remaining <= REFILL_WARN_DAYS;
  const details = [
    medication.timing,
    medicationDurationLabel(medication),
    medication.provider_name,
  ].filter(Boolean);

  return (
    <li className="rounded-2xl bg-card shadow-sm ring-1 ring-border/70">
      <div className="flex items-start gap-3 p-3">
        <span
          className={cn(
            "mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl text-[11px] font-semibold",
            medication.dose_form
              ? doseFormClass(medication.dose_form)
              : "bg-primary/10 text-primary",
          )}
        >
          {medication.dose_form ?? <Pill className="size-4" aria-hidden />}
        </span>
        <button
          type="button"
          onClick={onEdit}
          aria-label={`Edit ${medication.medicine}`}
          className="min-w-0 flex-1 text-left"
        >
          <p className="truncate text-sm font-semibold uppercase">
            {medication.medicine}
            {medication.dosage && (
              <span className="ml-1.5 font-normal normal-case text-muted-foreground">
                {medication.dosage}
              </span>
            )}
          </p>
          {details.length > 0 && (
            <p className="truncate text-xs text-muted-foreground">
              {details.join(" · ")}
            </p>
          )}
        </button>
        <button
          type="button"
          onClick={() => void remove()}
          disabled={busy !== null}
          aria-label={`Delete ${medication.medicine}`}
          className="-mr-1 -mt-1 flex size-9 shrink-0 items-center justify-center rounded-full text-muted-foreground active:bg-danger/10 active:text-danger disabled:opacity-50"
        >
          {busy === "delete" ? (
            <Loader2 className="size-4 animate-spin" aria-hidden />
          ) : (
            <Trash2 className="size-4" aria-hidden />
          )}
        </button>
      </div>

      {(slots.length > 0 ||
        medication.schedule_type !== "daily" ||
        medication.days_remaining !== null) && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-border/70 px-3 py-2">
          {slots.map((slot) => (
            <span
              key={slot}
              className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium"
            >
              {SLOT_LABELS[slot]}{" "}
              <span className="font-mono tabular-nums text-muted-foreground">
                {medicationSlotTime(medication, slot)}
              </span>
            </span>
          ))}
          {medication.schedule_type !== "daily" && (
            <span
              className={cn(
                "rounded-full px-2 py-0.5 text-[11px] font-medium capitalize",
                SCHEDULE_BADGES[medication.schedule_type],
              )}
            >
              {SCHEDULE_TYPE_LABELS[medication.schedule_type]}
            </span>
          )}
          <span className="ml-auto flex items-center gap-1.5 text-[11px]">
            <RefillBadge daysRemaining={medication.days_remaining} />
            {needsRefill && (
              <button
                type="button"
                onClick={() => void refilled()}
                disabled={busy !== null}
                className="rounded-full border border-border px-2.5 py-1 font-medium active:bg-muted disabled:opacity-50"
              >
                {busy === "refill" ? "Saving…" : "Refilled"}
              </button>
            )}
          </span>
        </div>
      )}
      {error && (
        <p role="alert" className="px-3 pb-2 text-xs text-danger">
          {error}
        </p>
      )}
    </li>
  );
}

function MedicationRow({
  memberId,
  medication,
  slots,
  onChange,
  onEdit,
}: {
  memberId: string;
  medication: Medication;
  slots: MedicationSlot[];
  onChange: () => void;
  onEdit: () => void;
}) {
  const { busy, error, refilled, remove } = useMedicationActions(
    memberId,
    medication,
    onChange,
  );

  return (
    <tr>
      <td className="min-w-[10rem] px-3 py-2">
        <p className="flex items-start gap-1.5 text-sm font-semibold uppercase">
          {medication.dose_form && (
            <span
              className={cn(
                "mt-px shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium normal-case leading-none",
                doseFormClass(medication.dose_form),
              )}
            >
              {medication.dose_form}
            </span>
          )}
          <span className="break-words">{medication.medicine}</span>
        </p>
        <p className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
          {medication.dosage && <span>{medication.dosage}</span>}
          {/* Narrower screens drop the Rx by column: show it here. */}
          {medication.provider_name && (
            <span className="xl:hidden">· {medication.provider_name}</span>
          )}
          {medication.status === "active" && (
            <RefillBadge daysRemaining={medication.days_remaining} />
          )}
          {medication.status === "active" &&
            medication.days_remaining !== null &&
            medication.days_remaining <= REFILL_WARN_DAYS && (
              <button
                type="button"
                onClick={() => void refilled()}
                disabled={busy !== null}
                className="rounded-full border border-border px-2 py-0.5 font-medium hover:bg-muted disabled:opacity-50"
              >
                {busy === "refill" ? "Saving…" : "Refilled"}
              </button>
            )}
          {medication.schedule_type !== "daily" && (
            <span
              className={cn(
                "rounded-full px-2 py-0.5 font-medium capitalize",
                SCHEDULE_BADGES[medication.schedule_type],
              )}
            >
              {SCHEDULE_TYPE_LABELS[medication.schedule_type]}
            </span>
          )}
        </p>
      </td>
      {slots.map((slot) => (
        <td
          key={slot}
          className="whitespace-nowrap px-1.5 py-2 text-center font-mono font-medium tabular-nums"
        >
          {medication.schedule_json?.slots?.includes(slot) ? (
            medicationSlotTime(medication, slot)
          ) : (
            <span className="text-muted-foreground">—</span>
          )}
        </td>
      ))}
      <td className="max-w-[7rem] break-words px-1.5 py-2 text-muted-foreground">
        {medication.timing || "—"}
      </td>
      <td className="min-w-[4.5rem] px-1.5 py-2 text-muted-foreground">
        {medicationDurationLabel(medication)}
      </td>
      <td className="hidden max-w-[8rem] break-words px-1.5 py-2 text-muted-foreground xl:table-cell">
        {medication.provider_name || "—"}
      </td>
      <td className="px-1 py-2">
        <div className="flex items-center justify-end">
          {error && (
            <span role="alert" className="text-xs text-danger">
              {error}
            </span>
          )}
          <button
            type="button"
            onClick={onEdit}
            aria-label={`Edit ${medication.medicine}`}
            className="rounded-lg p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Pencil className="size-4" aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => void remove()}
            disabled={busy !== null}
            aria-label={`Delete ${medication.medicine}`}
            className="rounded-lg p-2 text-muted-foreground transition-colors hover:bg-danger/10 hover:text-danger disabled:opacity-50"
          >
            {busy === "delete" ? (
              <Loader2 className="size-4 animate-spin" aria-hidden />
            ) : (
              <Trash2 className="size-4" aria-hidden />
            )}
          </button>
        </div>
      </td>
    </tr>
  );
}

/**
 * Edit dialog for one row of the schedule table: prefilled from the current
 * medicine, PATCH on save. Slot edits rebuild the schedule server-side
 * (taper/cycle params are preserved there).
 */
function EditMedicationDialog({
  memberId,
  medication,
  onClose,
  onSaved,
}: {
  memberId: string;
  medication: Medication;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [medicine, setMedicine] = useState(medication.medicine);
  const [doseForm, setDoseForm] = useState(medication.dose_form ?? "");
  const [dosage, setDosage] = useState(medication.dosage ?? "");
  const [timing, setTiming] = useState(medication.timing ?? "");
  const [durationDays, setDurationDays] = useState(
    medication.duration_days?.toString() ?? "",
  );
  const [provider, setProvider] = useState(medication.provider_name ?? "");
  const [status, setStatus] = useState<MedicationStatus>(medication.status);
  const [slots, setSlots] = useState<MedicationSlot[]>(
    (medication.schedule_json?.slots ?? []) as MedicationSlot[],
  );
  const [slotTimes, setSlotTimes] = useState<Record<MedicationSlot, string>>({
    ...DEFAULT_SLOT_TIMES,
    ...medication.schedule_json?.slot_times,
  });
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    await submitForm(
      event,
      async () => {
        // Slot edits rebuild the schedule server-side (taper/cycle params
        // are preserved there).
        await updateMedication(memberId, medication.id, {
          medicine,
          dose_form: doseForm || null,
          dosage: dosage || null,
          timing: timing || null,
          duration_days: durationDays ? Number(durationDays) : null,
          provider_name: provider || null,
          status,
          ...(medication.schedule_type !== "prn"
            ? { slots, slot_times: assignedSlotTimes(slots, slotTimes) }
            : {}),
        });
        onSaved();
      },
      setError,
      setSubmitting,
      "Could not save changes.",
    );
  }

  return (
    <Modal
      label={`Edit ${medication.medicine}`}
      onClose={onClose}
      className="w-full max-w-lg"
    >
      <form
        onSubmit={handleSubmit}
        aria-label={`Edit ${medication.medicine}`}
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-border bg-card p-5 shadow-lg"
      >
        <h2 className="mb-4 flex items-center gap-2 text-sm font-semibold">
          <Pencil className="size-4" aria-hidden />
          Edit medicine
        </h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1.5 text-sm font-medium">
            Name
            <input
              required
              value={medicine}
              onChange={(e) => setMedicine(e.target.value)}
              className={INPUT_CLASS}
            />
          </label>
          <label className="space-y-1.5 text-sm font-medium">
            Type
            <select
              value={doseForm}
              onChange={(e) => setDoseForm(e.target.value)}
              className={INPUT_CLASS}
            >
              <option value="">Optional</option>
              {DOSE_FORMS.map((form) => (
                <option key={form} value={form}>
                  {form}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1.5 text-sm font-medium">
            Dosage
            <input
              placeholder="e.g. 500 mg"
              value={dosage}
              onChange={(e) => setDosage(e.target.value)}
              className={INPUT_CLASS}
            />
          </label>
          <label className="space-y-1.5 text-sm font-medium">
            Food
            <input
              placeholder="e.g. after food"
              value={timing}
              onChange={(e) => setTiming(e.target.value)}
              className={INPUT_CLASS}
            />
          </label>
          <label className="space-y-1.5 text-sm font-medium">
            Duration (days)
            <input
              type="number"
              min={1}
              placeholder="Until next review"
              value={durationDays}
              onChange={(e) => setDurationDays(e.target.value)}
              className={INPUT_CLASS}
            />
          </label>
          <label className="space-y-1.5 text-sm font-medium">
            Prescribed by
            <input
              placeholder="Optional"
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
              className={INPUT_CLASS}
            />
          </label>
          <label className="space-y-1.5 text-sm font-medium">
            Status
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as MedicationStatus)}
              className={INPUT_CLASS}
            >
              {MEDICATION_STATUSES.map((value) => (
                <option key={value} value={value} className="capitalize">
                  {value}
                </option>
              ))}
            </select>
          </label>
        </div>

        {medication.schedule_type !== "prn" && (
          <SlotPicker
            slots={slots}
            slotTimes={slotTimes}
            onToggle={(slot) =>
              setSlots((current) => toggleSlot(current, slot))
            }
            onSlotTimeChange={(slot, time) =>
              setSlotTimes((current) => ({ ...current, [slot]: time }))
            }
            legend="Dose times — pick the slots and set each clock time"
            gridClassName="grid gap-1.5 sm:grid-cols-2"
          />
        )}

        {error && (
          <p
            role="alert"
            className="mt-3 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger"
          >
            {error}
          </p>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-border px-4 py-2 text-sm font-medium transition-colors hover:bg-muted"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            {submitting && (
              <Loader2 className="size-4 animate-spin" aria-hidden />
            )}
            Save changes
          </button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Slot toggles plus each assigned slot's editable clock time, shared by the
 * add form and the edit dialog. The toggles are the source of truth for
 * which slots are submitted.
 */
function SlotPicker({
  slots,
  slotTimes,
  onToggle,
  onSlotTimeChange,
  legend,
  gridClassName,
}: {
  slots: MedicationSlot[];
  slotTimes: Record<MedicationSlot, string>;
  onToggle: (slot: MedicationSlot) => void;
  onSlotTimeChange: (slot: MedicationSlot, time: string) => void;
  legend: string;
  gridClassName: string;
}) {
  return (
    <fieldset className="mt-3">
      <legend className="mb-1.5 text-sm font-medium">{legend}</legend>
      <div className={gridClassName}>
        {MEDICATION_SLOTS.map((slot) => {
          const selected = slots.includes(slot);
          return (
            <div
              key={slot}
              className={cn(
                "flex items-center gap-2 rounded-lg border px-2.5 py-1.5 transition-colors",
                selected ? "border-primary bg-primary/5" : "border-border",
              )}
            >
              <button
                type="button"
                role="checkbox"
                aria-checked={selected}
                aria-label={SLOT_LABELS[slot]}
                onClick={() => onToggle(slot)}
                className={cn(
                  "flex size-4 shrink-0 items-center justify-center rounded border transition-colors",
                  selected
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-input bg-background",
                )}
              >
                {selected && <Check className="size-3" aria-hidden />}
              </button>
              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-xs font-medium",
                  !selected && "text-muted-foreground",
                )}
              >
                {SLOT_LABELS[slot]}
              </span>
              <input
                type="time"
                value={slotTimes[slot]}
                onChange={(e) => onSlotTimeChange(slot, e.target.value)}
                disabled={!selected}
                aria-label={`${SLOT_LABELS[slot]} dose time`}
                className={cn(
                  "w-24 rounded-md border border-input bg-background px-1.5 py-1 font-mono text-xs tabular-nums outline-none focus:ring-2 focus:ring-ring",
                  !selected && "opacity-40",
                )}
              />
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}

function AddMedicationForm({
  memberId,
  onCreated,
  bare = false,
}: {
  memberId: string;
  onCreated: () => void;
  /** Inside a sheet: no card chrome, full-width submit. */
  bare?: boolean;
}) {
  const [medicine, setMedicine] = useState("");
  const [doseForm, setDoseForm] = useState("");
  const [dosage, setDosage] = useState("");
  const [timing, setTiming] = useState("");
  const [durationDays, setDurationDays] = useState("");
  const [startDate, setStartDate] = useState(todayIso());
  const [scheduleType, setScheduleType] = useState<ScheduleType>("daily");
  const [slots, setSlots] = useState<MedicationSlot[]>(["morning"]);
  const [slotTimes, setSlotTimes] =
    useState<Record<MedicationSlot, string>>(DEFAULT_SLOT_TIMES);
  const [providerId, setProviderId] = useState("");
  const { data: providers } = useSWR("/providers", listProviders);
  const [taperStart, setTaperStart] = useState("");
  const [taperStep, setTaperStep] = useState("");
  const [taperEveryDays, setTaperEveryDays] = useState("");
  const [taperFloor, setTaperFloor] = useState("");
  const [cycleOn, setCycleOn] = useState("");
  const [cycleOff, setCycleOff] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // Rarely-used fields live behind a disclosure so the common path —
  // name, dose, schedule — stays one short grid.
  const [showMore, setShowMore] = useState(false);

  // Taper and cycle schedules carry extra parameters that must be complete
  // before anything is submitted.
  function validateSchedule(): string | null {
    if (scheduleType === "taper") {
      const required = [taperStart, taperStep, taperEveryDays, taperFloor];
      if (
        required.some(
          (value) => value === "" || !Number.isFinite(Number(value)),
        )
      ) {
        return "Fill in all taper parameters with numbers.";
      }
    }
    if (scheduleType === "cycle") {
      const onDays = Number(cycleOn);
      const offDays = Number(cycleOff);
      if (
        !Number.isFinite(onDays) ||
        !Number.isFinite(offDays) ||
        !Number.isInteger(onDays) ||
        !Number.isInteger(offDays) ||
        onDays < 1 ||
        offDays < 1
      ) {
        return "On/off days must be positive whole numbers.";
      }
    }
    return null;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    const validation = validateSchedule();
    if (validation) {
      event.preventDefault();
      setError(validation);
      return;
    }
    await submitForm(
      event,
      async () => {
        await createMedication(memberId, {
          medicine,
          ...(doseForm ? { dose_form: doseForm } : {}),
          ...(dosage ? { dosage } : {}),
          ...(timing ? { timing } : {}),
          ...(durationDays ? { duration_days: Number(durationDays) } : {}),
          ...(startDate ? { start_date: startDate } : {}),
          schedule_type: scheduleType,
          ...(scheduleType !== "prn" && slots.length > 0
            ? { slots, slot_times: assignedSlotTimes(slots, slotTimes) }
            : {}),
          ...(providerId
            ? {
                provider_name: providers?.find((p) => p.id === providerId)
                  ?.name,
              }
            : {}),
          ...(scheduleType === "taper"
            ? {
                taper: {
                  doses_start: Number(taperStart),
                  step: Number(taperStep),
                  step_every_days: Number(taperEveryDays),
                  floor: Number(taperFloor),
                },
              }
            : {}),
          ...(scheduleType === "cycle"
            ? {
                cycle: { on_days: Number(cycleOn), off_days: Number(cycleOff) },
              }
            : {}),
        });
        setMedicine("");
        setDoseForm("");
        setDosage("");
        setTiming("");
        setDurationDays("");
        setSlots(["morning"]);
        setSlotTimes(DEFAULT_SLOT_TIMES);
        setProviderId("");
        onCreated();
      },
      setError,
      setSubmitting,
      "Could not add medicine.",
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      className={
        bare ? "" : "rounded-xl border border-border bg-card p-4 shadow-sm"
      }
      aria-label="Add medicine"
    >
      <div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label className="space-y-1.5 text-sm font-medium">
          Name
          <input
            required
            placeholder="e.g. Metformin"
            value={medicine}
            onChange={(e) => setMedicine(e.target.value)}
            className={INPUT_CLASS}
          />
        </label>
        <label className="space-y-1.5 text-sm font-medium">
          Type
          <select
            value={doseForm}
            onChange={(e) => setDoseForm(e.target.value)}
            className={INPUT_CLASS}
          >
            <option value="">Optional</option>
            {DOSE_FORMS.map((form) => (
              <option key={form} value={form}>
                {form}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1.5 text-sm font-medium">
          Dosage
          <input
            placeholder="e.g. 500 mg"
            value={dosage}
            onChange={(e) => setDosage(e.target.value)}
            className={INPUT_CLASS}
          />
        </label>
        <label className="space-y-1.5 text-sm font-medium">
          Food
          <input
            placeholder="e.g. after food"
            value={timing}
            onChange={(e) => setTiming(e.target.value)}
            className={INPUT_CLASS}
          />
        </label>
        <label className="space-y-1.5 text-sm font-medium">
          Schedule
          <select
            value={scheduleType}
            onChange={(e) => setScheduleType(e.target.value as ScheduleType)}
            className={INPUT_CLASS}
          >
            {SCHEDULE_TYPES.map((type) => (
              <option key={type} value={type}>
                {SCHEDULE_TYPE_LABELS[type]}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="mt-3">
        <button
          type="button"
          aria-expanded={showMore}
          onClick={() => setShowMore((open) => !open)}
          className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          {showMore ? "− Fewer options" : "+ More options"}
        </button>
        {showMore && (
          <div className="mt-3 grid items-end gap-3 sm:grid-cols-3">
            <label className="space-y-1.5 text-sm font-medium">
              Prescribed by
              <select
                value={providerId}
                onChange={(e) => setProviderId(e.target.value)}
                className={INPUT_CLASS}
              >
                <option value="">Optional</option>
                {(providers ?? []).map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1.5 text-sm font-medium">
              Duration (days)
              <input
                type="number"
                min={1}
                placeholder="Optional"
                value={durationDays}
                onChange={(e) => setDurationDays(e.target.value)}
                className={INPUT_CLASS}
              />
            </label>
            <label className="space-y-1.5 text-sm font-medium">
              Start date
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className={INPUT_CLASS}
              />
            </label>
          </div>
        )}
      </div>

      {scheduleType !== "prn" && (
        <SlotPicker
          slots={slots}
          slotTimes={slotTimes}
          onToggle={(slot) => setSlots((current) => toggleSlot(current, slot))}
          onSlotTimeChange={(slot, time) =>
            setSlotTimes((current) => ({ ...current, [slot]: time }))
          }
          legend="Timing — pick the slots and set each dose time"
          gridClassName="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3"
        />
      )}

      {scheduleType === "taper" && (
        <div className="mt-3 grid items-end gap-3 sm:grid-cols-4">
          <label className="space-y-1.5 text-sm font-medium">
            Starting doses
            <input
              type="number"
              min={0}
              step="any"
              required
              value={taperStart}
              onChange={(e) => setTaperStart(e.target.value)}
              className={INPUT_CLASS}
            />
          </label>
          <label className="space-y-1.5 text-sm font-medium">
            Step (−doses)
            <input
              type="number"
              min={0}
              step="any"
              required
              value={taperStep}
              onChange={(e) => setTaperStep(e.target.value)}
              className={INPUT_CLASS}
            />
          </label>
          <label className="space-y-1.5 text-sm font-medium">
            Every (days)
            <input
              type="number"
              min={1}
              required
              value={taperEveryDays}
              onChange={(e) => setTaperEveryDays(e.target.value)}
              className={INPUT_CLASS}
            />
          </label>
          <label className="space-y-1.5 text-sm font-medium">
            Floor
            <input
              type="number"
              min={0}
              step="any"
              required
              value={taperFloor}
              onChange={(e) => setTaperFloor(e.target.value)}
              className={INPUT_CLASS}
            />
          </label>
        </div>
      )}

      {scheduleType === "cycle" && (
        <div className="mt-3 grid items-end gap-3 sm:grid-cols-2">
          <label className="space-y-1.5 text-sm font-medium">
            Days on
            <input
              type="number"
              min={1}
              required
              value={cycleOn}
              onChange={(e) => setCycleOn(e.target.value)}
              className={INPUT_CLASS}
            />
          </label>
          <label className="space-y-1.5 text-sm font-medium">
            Days off
            <input
              type="number"
              min={1}
              required
              value={cycleOff}
              onChange={(e) => setCycleOff(e.target.value)}
              className={INPUT_CLASS}
            />
          </label>
        </div>
      )}

      {error && (
        <p
          role="alert"
          className="mt-3 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger"
        >
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={submitting}
        className={cn(
          "mt-4 flex items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-60",
          bare && "min-h-12 w-full rounded-xl text-base",
        )}
      >
        {submitting && <Loader2 className="size-4 animate-spin" aria-hidden />}
        Add medicine
      </button>
    </form>
  );
}
