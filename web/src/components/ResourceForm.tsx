import { useState, type FormEvent, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@groot/ui/button";
import { Input } from "@groot/ui/input";
import { Textarea } from "@groot/ui/textarea";
import { Label } from "@groot/ui/label";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@groot/ui/dialog";
import { ApiError } from "@groot/shell/lib/api";
import { cn } from "@groot/ui/lib/utils";
import { fromLocalInput, humanize, toLocalInput } from "../lib/format";

/**
 * One form field. `name` is the wire field (app/resources.go). Values are
 * edited as strings and converted on submit: empty -> null, numbers parsed,
 * datetimes to ISO, lists split on commas.
 */
export interface FieldSpec {
  name: string;
  label: string;
  type?: "text" | "textarea" | "date" | "time" | "datetime" | "number" | "select" | "checkbox" | "list" | "slots";
  required?: boolean;
  /** select: values (labels humanized) or [value, label] pairs. */
  options?: Array<string | [string, string]>;
  placeholder?: string;
  hint?: string;
  /** Spans both columns on wide screens. */
  wide?: boolean;
  /** Only shown when this returns true for the current values. */
  when?: (values: Record<string, string>) => boolean;
}

export const SLOTS = ["morning", "breakfast", "noon", "evening", "dinner", "bedtime"];

type Values = Record<string, string>;

function toForm(fields: FieldSpec[], row?: Record<string, unknown>): Values {
  const v: Values = {};
  for (const f of fields) {
    const raw = row?.[f.name];
    if (f.type === "checkbox") v[f.name] = raw ? "true" : "";
    else if (f.type === "datetime") v[f.name] = toLocalInput(raw as string | null);
    else if (f.type === "list") v[f.name] = Array.isArray(raw) ? raw.join(", ") : "";
    else if (f.type === "slots") {
      const slots = (raw as { slots?: string[] } | null)?.slots;
      v[f.name] = (slots ?? (row ? [] : ["morning", "evening"])).join(",");
    } else v[f.name] = raw == null ? "" : String(raw);
  }
  return v;
}

function toPayload(fields: FieldSpec[], values: Values, row?: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    if (f.when && !f.when(values)) continue;
    const s = values[f.name]?.trim() ?? "";
    switch (f.type) {
      case "checkbox":
        out[f.name] = s === "true";
        break;
      case "number":
        out[f.name] = s === "" ? null : Number(s);
        break;
      case "datetime":
        out[f.name] = fromLocalInput(s);
        break;
      case "list":
        out[f.name] = s ? s.split(",").map((x) => x.trim()).filter(Boolean) : [];
        break;
      case "slots": {
        const prev = (row?.[f.name] as Record<string, unknown> | null) ?? {};
        out[f.name] = { ...prev, slots: s ? s.split(",") : [] };
        break;
      }
      default:
        out[f.name] = s === "" ? null : s;
    }
    // A new row leaves unset fields to the server's defaults.
    if (!row && out[f.name] === null) delete out[f.name];
  }
  return out;
}

const selectClass =
  "h-9 w-full rounded-xl border border-input bg-transparent px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring md:text-sm dark:bg-input/30";

function FieldInput({
  field,
  value,
  onChange,
  invalid,
}: {
  field: FieldSpec;
  value: string;
  onChange: (v: string) => void;
  invalid: boolean;
}) {
  const common = { id: field.name, name: field.name, "aria-invalid": invalid || undefined };
  switch (field.type) {
    case "textarea":
      return <Textarea {...common} rows={3} value={value} placeholder={field.placeholder} onChange={(e) => onChange(e.target.value)} />;
    case "select":
      return (
        <select {...common} className={selectClass} value={value} onChange={(e) => onChange(e.target.value)}>
          {!field.required && <option value="">—</option>}
          {field.options?.map((o) => {
            const [v, l] = Array.isArray(o) ? o : [o, humanize(o)];
            return (
              <option key={v} value={v}>
                {l}
              </option>
            );
          })}
        </select>
      );
    case "checkbox":
      return (
        <label className="flex h-9 items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={value === "true"}
            onChange={(e) => onChange(e.target.checked ? "true" : "")}
          />
          {field.placeholder ?? "Yes"}
        </label>
      );
    case "slots": {
      const chosen = value ? value.split(",") : [];
      return (
        <div className="flex flex-wrap gap-1.5">
          {SLOTS.map((s) => {
            const on = chosen.includes(s);
            return (
              <button
                key={s}
                type="button"
                onClick={() => onChange((on ? chosen.filter((x) => x !== s) : [...chosen, s]).join(","))}
                className={cn(
                  "rounded-full border px-3 py-1 text-xs",
                  on ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground",
                )}
              >
                {humanize(s)}
              </button>
            );
          })}
        </div>
      );
    }
    default: {
      const types: Record<string, string> = { date: "date", time: "time", datetime: "datetime-local", number: "number" };
      const type = types[field.type ?? ""] ?? "text";
      return (
        <Input
          {...common}
          type={type}
          step={field.type === "number" ? "any" : undefined}
          value={value}
          placeholder={field.placeholder}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    }
  }
}

/** A create/edit dialog for one resource row. */
export function ResourceForm({
  open,
  onOpenChange,
  title,
  description,
  fields,
  row,
  onSubmit,
  extra,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  fields: FieldSpec[];
  /** The row being edited; undefined to create. */
  row?: Record<string, unknown>;
  /** Resolves when saved; rejects with the ApiError to show field messages. */
  onSubmit: (payload: Record<string, unknown>) => Promise<unknown>;
  extra?: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {open && <FormBody fields={fields} row={row} onSubmit={onSubmit} onDone={() => onOpenChange(false)} extra={extra} />}
      </DialogContent>
    </Dialog>
  );
}

function FormBody({
  fields,
  row,
  onSubmit,
  onDone,
  extra,
}: {
  fields: FieldSpec[];
  row?: Record<string, unknown>;
  onSubmit: (payload: Record<string, unknown>) => Promise<unknown>;
  onDone: () => void;
  extra?: ReactNode;
}) {
  const [values, setValues] = useState(() => toForm(fields, row));
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const missing: Record<string, string[]> = {};
    for (const f of fields) {
      if (f.required && f.type !== "checkbox" && !(values[f.name] ?? "").trim() && (!f.when || f.when(values))) {
        missing[f.name] = [`${f.label} is required`];
      }
    }
    if (Object.keys(missing).length) {
      setErrors(missing);
      return;
    }
    setBusy(true);
    setErrors({});
    setFormError("");
    try {
      await onSubmit(toPayload(fields, values, row));
      onDone();
    } catch (err) {
      if (err instanceof ApiError && err.details && typeof err.details === "object") {
        setErrors(err.details as Record<string, string[]>);
      }
      setFormError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col gap-4">
      <DialogBody className="grid content-start gap-4 sm:grid-cols-2">
        {fields
          .filter((f) => !f.when || f.when(values))
          .map((f) => (
            <div key={f.name} className={cn("space-y-1.5", (f.wide || f.type === "textarea" || f.type === "slots") && "sm:col-span-2")}>
              <Label htmlFor={f.name} className="text-sm font-medium">
                {f.label}
                {f.required && <span className="text-destructive"> *</span>}
              </Label>
              <FieldInput
                field={f}
                value={values[f.name] ?? ""}
                invalid={!!errors[f.name]}
                onChange={(v) => setValues((prev) => ({ ...prev, [f.name]: v }))}
              />
              {errors[f.name] ? (
                <p className="text-xs text-destructive">{errors[f.name].join(", ")}</p>
              ) : (
                f.hint && <p className="text-xs text-muted-foreground">{f.hint}</p>
              )}
            </div>
          ))}
      </DialogBody>
      {extra}
      {formError && !Object.keys(errors).length && <p className="text-sm text-destructive">{formError}</p>}
      <Button className="w-full" type="submit" size="lg" disabled={busy}>
        {busy && <Loader2 className="size-4 animate-spin" />}
        {row ? "Save changes" : "Create"}
      </Button>
    </form>
  );
}
