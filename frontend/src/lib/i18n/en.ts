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
      about: "About",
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
        "Pair your phone and computer once. After that they keep each other up to date whenever both apps are open on the same Wi-Fi.",
      deviceName: "This device's name",
      autoSync: "Sync automatically over Wi-Fi",
      autoSyncHint:
        "Paired devices on the same Wi-Fi sync every few minutes while the app is open.",
      devices: "Paired devices",
      noDevices: "No devices paired yet. Tap Add a device to start.",
      lastSync: "Last synced",
      never: "Not synced yet",
      syncNow: "Sync now",
      synced:
        "Synced: received {received} changes and {files} files, sent {sent} changes.",
      addDevice: "Add a device",
      addHelp:
        "On the other device, open Settings → Sync and tap Add a device too. Both must be on the same Wi-Fi.",
      searching: "Looking for devices…",
      thisAddress: "This device's address: {address}",
      notListed: "Not listed? Enter the other device's address:",
      addressPlaceholder: "e.g. 192.168.1.20",
      connect: "Connect",
      cancel: "Cancel",
      compareTitle: "Pairing number",
      compare:
        "Check that {name} shows the same number, then confirm on both devices.",
      match: "Numbers match",
      paired: "Paired with {name} and synced.",
      pairedWaiting:
        "Paired. Now tap Numbers match on {name} — the first sync starts then.",
      remove: "Remove",
      removeTitle: "Stop syncing with {name}?",
      removeMessage:
        "Data already synced stays on both devices. You can pair again at any time.",
      offlineHeading: "No shared Wi-Fi?",
      fileHelp:
        "Save a sync file for the other device, move it there (USB, email, cloud drive) and import it — then do the same in the other direction.",
      saveFileFor: "Save sync file for {name}",
      importFile: "Import sync file",
      savedTo: "Sync file saved to {path}",
      imported: "Imported from {name}: {received} changes and {files} files.",
      codeHelp:
        "Not paired yet? Copy this device's pairing code, send it to the other device and paste it there.",
      copyCode: "Copy pairing code",
      copied: "Pairing code copied",
      pastePlaceholder: "Paste a pairing code (hmsync1:…)",
      pair: "Pair",
      pairedByCode:
        "Paired with {name}. Exchange sync files to bring both up to date.",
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
