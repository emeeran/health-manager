package groot.mobile

import androidx.compose.runtime.Composable
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.github.takahirom.roborazzi.captureRoboImage
import com.github.takahirom.roborazzi.captureScreenRoboImage
import groot.kit.theme.GrootTheme
import groot.kit.theme.ThemeMode
import groot.mobile.feature.about.AboutScreen
import groot.mobile.feature.home.HomeScreen
import groot.mobile.feature.login.LoginScreen
import groot.mobile.feature.login.LoginState
import groot.mobile.feature.member.MemberDetail
import groot.mobile.feature.member.MemberScreen
import groot.mobile.feature.notifications.NotificationsScreen
import groot.mobile.feature.settings.SettingsScreen
import groot.mobile.ui.Load
import groot.mobile.ui.brand.BrandPalette
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Renders the reference screens to PNGs for review: `pnpm screenshots`
 * (`./gradlew :app:recordRoborazziDebug`) writes them to app/build/outputs/roborazzi.
 * Not a golden-image gate (RFC 0001 Q9); a normal test run only checks they render.
 * Settings uses a taller window so the whole screen fits in one image.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w412dp-h915dp-xxhdpi")
class ScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    @Test fun loginLight() = capture("login_light", ThemeMode.Light) { Login() }

    @Test fun loginDark() = capture("login_dark", ThemeMode.Dark) { Login() }

    @Test
    @Config(qualifiers = "w412dp-h1240dp-xxhdpi")
    fun homeLight() = capture("home_light", ThemeMode.Light) { Home() }

    @Test
    @Config(qualifiers = "w412dp-h1240dp-xxhdpi")
    fun homeDark() = capture("home_dark", ThemeMode.Dark) { Home() }

    @Test
    @Config(qualifiers = "w412dp-h1240dp-xxhdpi")
    fun memberLight() = capture("member_light", ThemeMode.Light) { Member() }

    @Test fun notificationsLight() = capture("notifications_light", ThemeMode.Light) { Notifications() }

    @Test
    @Config(qualifiers = "w412dp-h1240dp-xxhdpi")
    fun settingsLight() = capture("settings_light", ThemeMode.Light) { Settings(ThemeMode.Light) }

    @Test
    @Config(qualifiers = "w412dp-h1240dp-xxhdpi")
    fun settingsDark() = capture("settings_dark", ThemeMode.Dark) { Settings(ThemeMode.Dark) }

    @Test
    fun settingsThemePickerLight() =
        captureScreen("settings_theme_picker_light", ThemeMode.Light, before = { compose.onNodeWithText("Theme").performClick() }) {
            Settings(ThemeMode.Light)
        }

    @Test fun aboutLight() = capture("about_light", ThemeMode.Light) { About() }

    private fun capture(name: String, mode: ThemeMode, before: () -> Unit = {}, content: @Composable () -> Unit) {
        compose.setContent { GrootTheme(mode = mode, palette = BrandPalette, content = content) }
        before()
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/$name.png")
    }

    /** Captures every window, so a bottom sheet (its own dialog window) is in the image. */
    @OptIn(com.github.takahirom.roborazzi.ExperimentalRoborazziApi::class)
    private fun captureScreen(name: String, mode: ThemeMode, before: () -> Unit = {}, content: @Composable () -> Unit) {
        compose.setContent { GrootTheme(mode = mode, palette = BrandPalette, content = content) }
        before()
        compose.mainClock.advanceTimeBy(SHEET_SETTLE_MS)
        compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/$name.png")
    }

    @Composable
    private fun Login() = LoginScreen(
        state = LoginState(server = "health.example.com", email = "asha@example.com"),
        onServerChange = {},
        onEmailChange = {},
        onPasswordChange = {},
        onSubmit = {},
    )

    @Composable
    private fun Home() = HomeScreen(
        dashboard = Load.Ready(sampleDashboard),
        refreshing = false,
        onRefresh = {},
        onOpenMember = {},
        onOpenNotifications = {},
        onOpenSettings = {},
    )

    @Composable
    private fun Member() = MemberScreen(detail = Load.Ready(MemberDetail(sampleCard, sampleTimeline)), onRetry = {}, onNavigateUp = {})

    @Composable
    private fun Notifications() =
        NotificationsScreen(notices = Load.Ready(sampleNotices), onRetry = {}, onMarkRead = {}, onMarkAllRead = {}, onNavigateUp = {})

    @Composable
    private fun Settings(mode: ThemeMode) = SettingsScreen(
        themeMode = mode,
        onThemeModeChange = {},
        session = testSession,
        onSignOut = {},
        onResetData = {},
        buildInfo = fakeBuildInfo,
        onNavigateUp = {},
        onOpenAbout = {},
    )

    @Composable
    private fun About() = AboutScreen(buildInfo = fakeBuildInfo, onNavigateUp = {})
}

private const val SHEET_SETTLE_MS = 1_000L
