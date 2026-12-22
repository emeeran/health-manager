# Android

## Layout

- `android/kit/` — the kit library (`groot.kit`): tokens, `GrootTheme`, `ThemeModeStore`, `GrootSettingsScreen` and settings rows,
  `BuildInfo`, `Log`, `ReportFullyDrawn`. Explicit API mode is on.
- `android/app/` — the reference app (`groot.mobile`): Home, Settings, About. Yours to change.
- `android/build-logic/` — convention plugins: `groot.android.application`, `groot.android.library`,
  `groot.compose`, `groot.test`. Module build files stay a few lines long.
- `android/gradle/libs.versions.toml` — every dependency and version.

## SDK levels

minSdk 29, targetSdk 36, compileSdk 37 (current AndroidX releases require it). Set in
`android/build-logic/convention/src/main/kotlin/GrootAndroid.kt`.

## Edge-to-edge and the first frame

`MainActivity` calls `enableEdgeToEdge()`; screens use Material 3 `Scaffold`, which applies insets, and
`GrootTheme` sets the system-bar icon contrast for the current mode.

The saved theme mode must be right on the first frame. On API 31+ `ThemeModeStore` mirrors the choice to
`UiModeManager.setApplicationNightMode`, which the system applies from the splash screen on. On API 29–30
`MainActivity` reads the one DataStore key before `setContent`.

## Navigation and theme changes

Every screen uses one transition, defined in `android/app/src/main/kotlin/groot/mobile/navigation/AppNavHost.kt`:
only the screen being opened or closed moves: it slides in from the end over a still background
(250 ms), and slides back out on back. No fades, no parallax.
Gesture back (predictive back, on by default when targeting Android 16) has separate transitions in Navigation
2.10 — `predictivePopEnterTransition` / `predictivePopExitTransition` — that default to shrinking the screen into a
card. Set them to the same slide whenever you change the transitions. `MainActivity` handles
`uiMode` changes itself (`android:configChanges="uiMode"`), so switching the theme recolors the app in place
instead of recreating the screen.

## Size

`pnpm size:android` builds the release AAB (R8 full mode + resource shrinking) and measures the download size
for arm64-v8a / xxhdpi / en with bundletool. Budget: 3 MB. Icons are vector drawables in the app, not an
icon library.

## Background work and battery

The kit does no background work. If your app adds some, Play's **excessive partial wake locks** vital applies:
a session is excessive above 2 cumulative hours of non-exempt wake locks in 24 hours, and an app is flagged when
more than 5% of sessions over 28 days are excessive (Play may lower its visibility). Use WorkManager with
constraints, exit workers early when preconditions fail, and log `WorkInfo.getStopReason()`.

## Reaching the user from the background

The kit posts no notifications and starts no services. If your app must get the user's attention while it is in
the background (an incoming request, a call, an alarm), know what Android allows. These rules were learned the
hard way in Saavi, where requests from a computer silently expired while the phone was in use:

- **A background app cannot open a screen** (Android 10+). `startActivity` from a service or receiver is dropped
  unless an exemption applies. The one a user can grant is **Display over other apps** (`SYSTEM_ALERT_WINDOW`,
  checked with `Settings.canDrawOverlays`, asked for with `Settings.ACTION_MANAGE_OVERLAY_PERMISSION`). Play
  reviews apps that declare it, so only ask when opening a screen is the point of the feature.
- **Sideloaded apps hit "restricted settings"** (Android 13+). An app installed by tapping a downloaded APK is
  blocked from sensitive special access, "Display over other apps" included: the toggle shows "App was denied
  access". The user unlocks it once per install in the app's App info → ⋮ → **Allow restricted settings**,
  an option that appears only after Android has blocked the setting once. Play installs and `adb install` are
  not affected. Explain those steps in the app before sending a sideloaded build's user to the setting, with
  one button for App info (`Settings.ACTION_APPLICATION_DETAILS_SETTINGS`) and one for the setting.
- **A full-screen intent is not a screen launch.** `setFullScreenIntent` opens the activity only when the device
  is locked or the screen is off. On a phone in use it is a heads-up banner that slides away after a few seconds.
  From Android 14, `USE_FULL_SCREEN_INTENT` is granted by default only to calling and alarm apps; others check
  `NotificationManager.canUseFullScreenIntent()` and send the user to
  `Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT`.
- **Notifications start off** (Android 13+, `POST_NOTIFICATIONS`). A permission screen the user can skip is not
  enough: re-check on resume (`NotificationManager.areNotificationsEnabled()` and the channel's importance), ask
  again from the screen they use most, and fall back to `Settings.ACTION_APP_NOTIFICATION_SETTINGS` once Android
  stops showing the prompt (after two refusals). Always post the notification; don't skip it when you think a
  screen will open.
- **A foreground service must call `startForeground` within seconds** of `startForegroundService`. Call it first
  in `onStartCommand` and move slow setup (Bluetooth, files) to a background coroutine, or the system raises an
  ANR. From Android 14 each service declares a `foregroundServiceType`, and some types need a runtime permission
  before they start: `connectedDevice` needs a Bluetooth permission, for example.
