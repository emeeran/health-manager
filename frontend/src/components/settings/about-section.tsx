import { Code2, HardDrive, Info } from "lucide-react";
import logoUrl from "../../assets/brand/logo.svg";
import { isAndroidApp, isDesktopApp } from "../../lib/desktop";

const VERSION = import.meta.env.VITE_APP_VERSION ?? "dev";
const COMMIT = import.meta.env.VITE_APP_COMMIT ?? "";
const SOURCE_URL = "https://github.com/emeeran/health-manager";

function platform(): { name: string; storage: string } {
  if (isAndroidApp()) {
    return {
      name: "Android app",
      storage: "Your records are stored on this phone.",
    };
  }
  if (isDesktopApp()) {
    return {
      name: "Desktop app",
      storage: "Your records are stored on this computer.",
    };
  }
  return {
    name: "Web app",
    storage: "Your records are stored on the server this app runs from.",
  };
}

/** Settings → About: what the app is, which build this is, where data lives. */
export function AboutSection() {
  const { name, storage } = platform();
  const rows: [string, string][] = [
    ["Version", COMMIT ? `${VERSION} (${COMMIT})` : VERSION],
    ["Platform", name],
  ];

  return (
    <section
      aria-labelledby="about-heading"
      className="space-y-5 rounded-xl border border-border bg-card p-5 shadow-sm"
    >
      <div className="flex items-center gap-4">
        <img src={logoUrl} alt="" aria-hidden className="size-16 shrink-0" />
        <div className="min-w-0">
          <h2 id="about-heading" className="text-lg font-semibold">
            Family Health Manager
          </h2>
          <p className="text-sm text-muted-foreground">
            Your family&apos;s conditions, visits, lab results, prescriptions,
            appointments and reminders in one place.
          </p>
        </div>
      </div>

      <dl className="divide-y divide-border rounded-lg border border-border text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-4 px-3 py-2">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>

      <div className="space-y-3 text-sm">
        <p className="flex gap-2">
          <HardDrive
            className="mt-0.5 size-4 shrink-0 text-primary"
            aria-hidden
          />
          <span>
            {storage} Nothing is sent elsewhere unless you turn on sync with
            another device or AI reading of scans in Settings.
          </span>
        </p>
        <p className="flex gap-2">
          <Info className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
          <span>
            This app keeps records; it does not give medical advice. Always
            check with your doctor.
          </span>
        </p>
        <p className="flex gap-2">
          <Code2 className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
          <span>
            Source code:{" "}
            <span className="select-all break-all font-mono text-xs">
              {SOURCE_URL.replace("https://", "")}
            </span>
          </span>
        </p>
      </div>
    </section>
  );
}
