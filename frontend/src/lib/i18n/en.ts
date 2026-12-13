/**
 * English dictionary — the source of truth for the i18n type.
 *
 * Every other language file must satisfy `Dictionary`, so a missing or
 * misspelled key is a compile error, not a runtime blank string.
 *
 * Pilot scope (Phase 12): nav labels, app-layout banners, and settings
 * headings only. The rest of the app is intentionally still hardcoded
 * English; new surfaces adopt the dictionary as they are touched.
 */
export const en = {
  nav: {
    home: "Home",
    members: "Members",
    providers: "Providers",
    medicines: "Medicines",
    dataHygiene: "Data hygiene",
    settings: "Settings",
  },
  header: {
    account: "Account",
    logout: "Logout",
  },
  offline: {
    banner: "Offline — showing cached data",
  },
  update: {
    available: "Update available — reload to get the new version.",
    reload: "Reload",
    dismiss: "Dismiss",
  },
  settings: {
    title: "Settings",
    subtitle:
      "Account security, household administration, and data management.",
    tabs: {
      general: "General",
      household: "Household",
      data: "Data",
      sync: "Sync",
    },
    general: {
      heading: "General",
      appearance: "Appearance",
      theme: "Theme",
      themeLight: "Light",
      themeSepia: "Sepia",
      themeGrey: "Grey",
      themeDark: "Dark",
      language: "Language",
      languageHint:
        "Languages marked partial translate navigation and settings only; the rest of the app stays in English.",
      languagePartial: "partial",
    },
    sync: {
      heading: "Sync between devices",
      description:
        "Keep this device and your phone or computer in step. Changes from either side are merged; if the same item was edited on both, the later edit wins.",
      deviceName: "This device's name",
      wifi: "Sync over Wi-Fi",
      wifiHint:
        "Paired devices on the same Wi-Fi network can sync with this one while the app is open.",
      reachableAt: "Reachable at",
      notReachable: "Not reachable from other devices",
      pairHeading: "Pair a device",
      showCode: "Show pairing code",
      hideCode: "Done",
      codeHelp:
        "On the other device open Settings → Sync, then scan this code — or copy it and paste it there.",
      copy: "Copy code",
      copied: "Copied",
      scan: "Scan code",
      pastePlaceholder: "Paste a pairing code (hmsync1:…)",
      pair: "Pair",
      devices: "Paired devices",
      noDevices: "No devices paired yet.",
      waiting: "Waiting for the other device",
      lastSync: "Last synced",
      never: "Never synced",
      syncNow: "Sync now",
      syncFile: "Save sync file",
      remove: "Remove",
      removeTitle: "Stop syncing with {name}?",
      removeMessage:
        "Data already synced stays on both devices. You can pair again at any time.",
      fileHeading: "No shared Wi-Fi?",
      fileHelp:
        "Save a sync file for the other device, move it there (USB, email, cloud drive) and import it — then do the same in the other direction.",
      importFile: "Import sync file",
      savedTo: "Sync file saved to {path}",
      synced:
        "Synced with {name}: received {received} changes and {files} files, sent {sent} changes.",
      imported: "Imported from {name}: {received} changes and {files} files.",
      paired: "Paired with {name}.",
      pairedOffline:
        "Paired with {name}, but it couldn't be reached over Wi-Fi. Sync once both devices are on the same network, or use a sync file.",
      failed: "Sync failed.",
    },
    data: {
      heading: "Data",
      integrity: "Database integrity",
      integrityOk: "Database is healthy",
      integrityProblems: "Integrity problems detected",
      engine: "Engine",
      orphanCount: "Orphaned rows",
      noOrphans: "No orphaned references found.",
      scanDuration: "Scan completed in",
      attachmentsChecked: "attachments checked",
      attachmentsMissing: "missing files",
      crawlerHeading: "Medicine catalog crawler",
      crawlerDescription:
        "Periodically crawls public pharmacy catalogs (1mg, Apollo Pharmacy) in small background batches to keep the medicine price table current.",
      crawlerOn: "On",
      crawlerOff: "Off",
      crawlerBatchHint: "pages per batch",
      crawlerScriptMissing: "Crawler script missing on this install",
      crawlerError: "Could not update the crawler toggle.",
    },
  },
};

export type Dictionary = typeof en;
