import { useRef, useState, type FormEvent } from "react";
import { Loader2, Paperclip, Upload, X } from "lucide-react";
import { Button } from "@groot/ui/button";
import { Input } from "@groot/ui/input";
import { Textarea } from "@groot/ui/textarea";
import { Label } from "@groot/ui/label";
import { Checkbox } from "@groot/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@groot/ui/dialog";
import { ApiError } from "@groot/shell/lib/api";
import type { Action } from "@groot/shell/lib/feedback";
import { cn } from "@groot/ui/lib/utils";
import { fromLocalInput, humanize, toLocalInput } from "../lib/format";

/**
 * One form field. `name` is the wire field (app/resources.go). Values are
 * edited as strings and converted on submit: empty -> null, numbers parsed,
 * datetimes to ISO, lists split on commas, numeric selects (ids) to numbers.
 */
export interface FieldSpec {
  name: string;
  label: string;
  /** A label that depends on the other values (falls back to `label`). */
  labelFor?: (values: Record<string, string>) => string;
  type?: "text" | "textarea" | "date" | "time" | "datetime" | "number" | "select" | "checkbox" | "list" | "slots" | "files";
  required?: boolean;
  /** select: values (labels humanized) or [value, label] pairs. */
  options?: Array<string | [string, string]>;
  /** select: send the value as a number (row ids). */
  numeric?: boolean;
  placeholder?: string;
  hint?: string;
  /** Spans both columns on wide screens (textareas do unless `half`). */
  wide?: boolean;
  /** A textarea that keeps to one column. */
  half?: boolean;
  /** Starts a new row, in the left column. */
  newRow?: boolean;
  /** files: sends the chosen files once the row is saved (the saved row is passed). Not part of the payload. */
  upload?: (saved: unknown, files: File[]) => Promise<unknown>;
  /** Only shown when this returns true for the current values. */
  when?: (values: Record<string, string>) => boolean;
}

export const SLOTS = ["morning", "breakfast", "noon", "evening", "dinner", "bedtime"];

type Values = Record<string, string>;

function toForm(fields: FieldSpec[], row?: Record<string, unknown>): Values {
  const v: Values = {};
  for (const f of fields) {
    if (f.type === "files") continue;
    const raw = row?.[f.name];
    if (f.type === "checkbox") v[f.name] = raw ? "true" : "";
    else if (f.type === "datetime") v[f.name] = toLocalInput(raw as string | null);
    else if (f.type === "list") v[f.name] = Array.isArray(raw) ? raw.join(", ") : "";
    else if (f.type === "slots") {
      const slots = (raw as { slots?: string[] } | null)?.slots;
      v[f.name] = (slots ?? (row ? [] : ["morning", "evening"])).join(",");
    } else if (raw == null && !row && f.type === "select" && f.required && f.options?.length) {
      // A required select shows its first option, so a new row starts on it.
      const first = f.options[0];
      v[f.name] = Array.isArray(first) ? first[0] : first;
    } else v[f.name] = raw == null ? "" : String(raw);
  }
  return v;
}

function toPayload(fields: FieldSpec[], values: Values, row?: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    if (f.type === "files" || (f.when && !f.when(values))) continue;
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
        out[f.name] = s === "" ? null : f.numeric ? Number(s) : s;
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
          <Checkbox checked={value === "true"} onCheckedChange={(on) => onChange(on ? "true" : "")} />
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

/** A centred Upload button and the chosen files, each removable. */
function FilePicker({ files, onChange }: { files: File[]; onChange: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-col items-center gap-2">
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files?.length) onChange([...files, ...Array.from(e.target.files)]);
          e.target.value = "";
        }}
      />
      <Button type="button" variant="outline" onClick={() => input.current?.click()}>
        <Upload className="size-4" />
        Upload
      </Button>
      {files.length > 0 && (
        <ul className="w-full space-y-1 text-sm">
          {files.map((file, i) => (
            <li key={`${file.name}-${i}`} className="flex items-center gap-2">
              <Paperclip className="size-4 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{file.name}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Remove ${file.name}`}
                onClick={() => onChange(files.filter((_, j) => j !== i))}
              >
                <X className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A create/edit dialog for one resource row. */
export function ResourceForm({
  open,
  onOpenChange,
  title,
  fields,
  row,
  action,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  fields: FieldSpec[];
  /** The row being edited; undefined to create. */
  row?: Record<string, unknown>;
  /** Saves the payload; a failed run's ApiError shows its field messages. */
  action: Action<Record<string, unknown>, unknown>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {open && <FormBody fields={fields} row={row} action={action} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function FormBody({
  fields,
  row,
  action,
  onDone,
}: {
  fields: FieldSpec[];
  row?: Record<string, unknown>;
  action: Action<Record<string, unknown>, unknown>;
  onDone: () => void;
}) {
  const [values, setValues] = useState(() => toForm(fields, row));
  const [files, setFiles] = useState<Record<string, File[]>>({});
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const missing: Record<string, string[]> = {};
    for (const f of fields) {
      if (f.required && f.type !== "checkbox" && !(values[f.name] ?? "").trim() && (!f.when || f.when(values))) {
        missing[f.name] = [`${f.labelFor?.(values) ?? f.label} is required`];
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
      const r = await action.run(toPayload(fields, values, row));
      if (!r.ok) throw r.reason === "failed" ? r.error : new Error("Not saved");
      // The row is saved: send chosen files to it (the upload reports its own failure).
      for (const f of fields) {
        const chosen = files[f.name] ?? [];
        if (f.type === "files" && f.upload && chosen.length) await f.upload(r.data, chosen).catch(() => undefined);
      }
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
            <div
              key={f.name}
              className={cn(
                "space-y-1.5",
                (f.wide || (f.type === "textarea" && !f.half) || f.type === "slots" || f.type === "files") && "sm:col-span-2",
                f.newRow && "sm:col-start-1",
              )}
            >
              {f.type === "files" ? (
                <FilePicker files={files[f.name] ?? []} onChange={(chosen) => setFiles((prev) => ({ ...prev, [f.name]: chosen }))} />
              ) : (
                <>
                  <Label htmlFor={f.name} className="text-sm font-medium">
                    {f.labelFor?.(values) ?? f.label}
                    {f.required && <span className="text-destructive"> *</span>}
                  </Label>
                  <FieldInput
                    field={f}
                    value={values[f.name] ?? ""}
                    invalid={!!errors[f.name]}
                    onChange={(v) => setValues((prev) => ({ ...prev, [f.name]: v }))}
                  />
                </>
              )}
              {errors[f.name] ? (
                <p className="text-xs text-destructive">{errors[f.name].join(", ")}</p>
              ) : (
                f.hint && <p className="text-xs text-muted-foreground">{f.hint}</p>
              )}
            </div>
          ))}
      </DialogBody>
      {formError && !Object.keys(errors).length && <p className="text-sm text-destructive">{formError}</p>}
      <Button className="w-full" type="submit" size="lg" disabled={busy}>
        {busy && <Loader2 className="size-4 animate-spin" />}
        {row ? "Save changes" : "Create"}
      </Button>
    </form>
  );
}
