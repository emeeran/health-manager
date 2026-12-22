package groot.mobile.feature.settings

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import groot.kit.buildinfo.BuildInfo
import groot.kit.settings.GrootSettingsScreen
import groot.kit.settings.SettingsAbout
import groot.kit.settings.SettingsSection
import groot.kit.settings.SettingsActionRow
import groot.kit.settings.SettingsInfoRow
import groot.kit.theme.ThemeMode
import groot.mobile.BuildConfig
import groot.mobile.R
import groot.mobile.data.Session
import groot.mobile.ui.makerUrl

@Composable
fun SettingsRoute(viewModel: SettingsViewModel, buildInfo: BuildInfo, onNavigateUp: () -> Unit, onOpenAbout: () -> Unit) {
    val themeMode by viewModel.themeMode.collectAsStateWithLifecycle()
    val session by viewModel.session.collectAsStateWithLifecycle()
    SettingsScreen(
        themeMode = themeMode,
        onThemeModeChange = viewModel::setThemeMode,
        session = session,
        onSignOut = viewModel::signOut,
        onResetData = viewModel::resetAll,
        buildInfo = buildInfo,
        onNavigateUp = onNavigateUp,
        onOpenAbout = onOpenAbout,
    )
}

/** The kit's GrootSettingsScreen with the account (server, user, sign out) on top. */
@Composable
fun SettingsScreen(
    themeMode: ThemeMode,
    onThemeModeChange: (ThemeMode) -> Unit,
    session: Session?,
    onSignOut: () -> Unit,
    onResetData: () -> Unit,
    buildInfo: BuildInfo,
    onNavigateUp: () -> Unit,
    onOpenAbout: () -> Unit,
) {
    GrootSettingsScreen(
        themeMode = themeMode,
        onThemeModeChange = onThemeModeChange,
        onNavigateUp = onNavigateUp,
        onOpenAbout = onOpenAbout,
        onResetData = onResetData,
        about = SettingsAbout(
            appName = stringResource(R.string.app_name),
            buildInfo = buildInfo,
            feedbackEmail = stringResource(R.string.config_feedback_email),
            rateUrl = "https://play.google.com/store/apps/details?id=${BuildConfig.APPLICATION_ID}",
            makerName = stringResource(R.string.config_maker_name),
            makerUrl = makerUrl(),
        ),
    ) {
        if (session != null) {
            SettingsSection(title = stringResource(R.string.settings_section_account)) {
                SettingsInfoRow(
                    title = stringResource(R.string.settings_signed_in_as),
                    summary = session.name?.let { "$it · ${session.email}" } ?: session.email,
                    icon = painterResource(R.drawable.ic_person),
                )
                SettingsInfoRow(
                    title = stringResource(R.string.settings_server),
                    summary = session.serverUrl,
                    icon = painterResource(R.drawable.ic_dns),
                )
                SettingsActionRow(
                    title = stringResource(R.string.settings_sign_out),
                    onClick = onSignOut,
                    icon = painterResource(R.drawable.ic_logout),
                    destructive = true,
                )
            }
        }
    }
}
