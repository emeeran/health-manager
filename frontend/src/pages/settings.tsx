import { Settings as SettingsIcon } from "lucide-react";
import { useState } from "react";
import { AboutSection } from "../components/settings/about-section";
import { DataSection } from "../components/settings/data-section";
import { GeneralSection } from "../components/settings/general-section";
import { HouseholdSection } from "../components/settings/household-section";
import { ScanAiSection } from "../components/settings/scan-ai-section";
import { SyncSection } from "../components/settings/sync-section";
import { useI18n } from "../lib/i18n";
import { cn } from "../lib/utils";

const TABS = ["general", "household", "sync", "data", "about"] as const;

type Tab = (typeof TABS)[number];

export default function Settings() {
  const { t } = useI18n();
  const [tab, setTab] = useState<Tab>("general");

  return (
    <div className="mx-auto max-w-3xl space-y-4 md:space-y-6">
      {/* Phones: the top bar carries the title. */}
      <div className="max-md:hidden">
        <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
          <SettingsIcon className="size-6 text-primary" aria-hidden />
          {t.settings.title}
        </h1>
        <p className="text-sm text-muted-foreground">{t.settings.subtitle}</p>
      </div>

      <div
        role="tablist"
        aria-label={t.settings.title}
        className="flex flex-wrap gap-1 border-b border-border"
      >
        {TABS.map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            onClick={() => setTab(value)}
            className={cn(
              "-mb-px rounded-t-lg border-b-2 px-3 py-2 text-sm font-medium transition-colors",
              tab === value
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {t.settings.tabs[value]}
          </button>
        ))}
      </div>

      <div role="tabpanel">
        {tab === "general" && <GeneralSection />}
        {tab === "household" && (
          <div className="space-y-6">
            <HouseholdSection />
            <ScanAiSection />
          </div>
        )}
        {tab === "sync" && <SyncSection />}
        {tab === "data" && <DataSection />}
        {tab === "about" && <AboutSection />}
      </div>
    </div>
  );
}
