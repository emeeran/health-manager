package groot.mobile.navigation

import androidx.compose.animation.AnimatedContentTransitionScope
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavHostController
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import groot.kit.buildinfo.BuildInfo
import groot.kit.theme.S
import groot.kit.theme.ThemeModeStore
import groot.mobile.data.HealthApi
import groot.mobile.data.Session
import groot.mobile.data.SessionStore
import groot.mobile.feature.about.AboutScreen
import groot.mobile.feature.home.HomeRoute
import groot.mobile.feature.home.HomeViewModel
import groot.mobile.feature.login.LoginRoute
import groot.mobile.feature.login.LoginViewModel
import groot.mobile.feature.member.MemberRoute
import groot.mobile.feature.member.MemberViewModel
import groot.mobile.feature.notifications.NotificationsRoute
import groot.mobile.feature.notifications.NotificationsViewModel
import groot.mobile.feature.settings.SettingsRoute
import groot.mobile.feature.settings.SettingsViewModel
import groot.mobile.ui.components.LoadingPane
import kotlinx.coroutines.flow.map

object Routes {
    const val HOME = "home"
    const val MEMBER = "members/{memberId}"
    const val NOTIFICATIONS = "notifications"
    const val SETTINGS = "settings"
    const val ABOUT = "about"

    fun member(id: Long) = "members/$id"
}

/*
 * One minimal transition for every screen: only the screen being opened or closed moves.
 * It slides in from the end over a still background, and slides back out on back.
 * No fades, no parallax, nothing moving behind it; a soft edge shadow (ScreenContainer) marks the sheet.
 */
private const val TRANSITION_MS = 250
private val easing = FastOutSlowInEasing

private fun AnimatedContentTransitionScope<NavBackStackEntry>.enter(): EnterTransition =
    slideInHorizontally(tween(TRANSITION_MS, easing = easing)) { it }

private fun AnimatedContentTransitionScope<NavBackStackEntry>.exit(): ExitTransition =
    ExitTransition.KeepUntilTransitionsFinished

private fun AnimatedContentTransitionScope<NavBackStackEntry>.popEnter(): EnterTransition =
    EnterTransition.None

private fun AnimatedContentTransitionScope<NavBackStackEntry>.popExit(): ExitTransition =
    slideOutHorizontally(tween(TRANSITION_MS, easing = easing)) { it }

/** Whether the saved session has been read yet; nothing renders until it has. */
private sealed interface SessionState {
    data object Reading : SessionState

    data class Read(val session: Session?) : SessionState
}

/** Signed out: the login screen. Signed in: the app, for that session. Signing out returns to login. */
@Composable
fun AppNavHost(
    themeModeStore: ThemeModeStore,
    sessionStore: SessionStore,
    api: HealthApi,
    buildInfo: () -> BuildInfo,
) {
    val sessionFlow = remember(sessionStore) { sessionStore.session.map { SessionState.Read(it) } }
    val state by sessionFlow.collectAsStateWithLifecycle(initialValue = SessionState.Reading)
    when (val s = state) {
        SessionState.Reading -> LoadingPane()
        is SessionState.Read -> {
            val session = s.session
            if (session == null) {
                val viewModel: LoginViewModel = viewModel(factory = LoginViewModel.factory(api, sessionStore))
                LoginRoute(viewModel)
            } else {
                // Keyed by the token, so a new sign-in starts from a fresh back stack and fresh ViewModels.
                key(session.token) {
                    SignedInNavHost(session, themeModeStore, sessionStore, api, buildInfo)
                }
            }
        }
    }
}

@Composable
private fun SignedInNavHost(
    session: Session,
    themeModeStore: ThemeModeStore,
    sessionStore: SessionStore,
    api: HealthApi,
    buildInfo: () -> BuildInfo,
    navController: NavHostController = rememberNavController(),
) {
    NavHost(
        navController = navController,
        startDestination = Routes.HOME,
        enterTransition = { enter() },
        exitTransition = { exit() },
        popEnterTransition = { popEnter() },
        popExitTransition = { popExit() },
        // Gesture back (predictive back, on by default when targeting Android 16) has its own
        // transitions in Navigation 2.10 and defaults to shrinking the screen into a card.
        // Use the same slide so swiping back looks like pressing back, following the finger.
        predictivePopEnterTransition = { popEnter() },
        predictivePopExitTransition = { popExit() },
    ) {
        composable(Routes.HOME) {
            ScreenContainer {
                val viewModel: HomeViewModel = viewModel(factory = HomeViewModel.factory(api, sessionStore, session))
                HomeRoute(
                    viewModel = viewModel,
                    onOpenMember = { navController.navigate(Routes.member(it)) },
                    onOpenNotifications = { navController.navigate(Routes.NOTIFICATIONS) },
                    onOpenSettings = { navController.navigate(Routes.SETTINGS) },
                )
            }
        }
        composable(Routes.MEMBER, arguments = listOf(navArgument("memberId") { type = NavType.LongType })) { entry ->
            ScreenContainer {
                val memberId = entry.arguments?.getLong("memberId") ?: 0L
                val viewModel: MemberViewModel = viewModel(factory = MemberViewModel.factory(api, sessionStore, session, memberId))
                MemberRoute(viewModel = viewModel, onNavigateUp = navController::navigateUp)
            }
        }
        composable(Routes.NOTIFICATIONS) {
            ScreenContainer {
                val viewModel: NotificationsViewModel = viewModel(factory = NotificationsViewModel.factory(api, sessionStore, session))
                NotificationsRoute(viewModel = viewModel, onNavigateUp = navController::navigateUp)
            }
        }
        composable(Routes.SETTINGS) {
            ScreenContainer {
                val viewModel: SettingsViewModel = viewModel(factory = SettingsViewModel.factory(themeModeStore, sessionStore, api))
                SettingsRoute(
                    viewModel = viewModel,
                    buildInfo = buildInfo(),
                    onNavigateUp = navController::navigateUp,
                    onOpenAbout = { navController.navigate(Routes.ABOUT) },
                )
            }
        }
        composable(Routes.ABOUT) {
            ScreenContainer { AboutScreen(buildInfo = buildInfo(), onNavigateUp = navController::navigateUp) }
        }
    }
}

/**
 * Gives each screen an opaque background and a soft shadow, so a sliding screen reads as a
 * sheet over the one behind. At rest the shadow sits outside the screen and isn't visible.
 */
@Composable
private fun ScreenContainer(content: @Composable () -> Unit) {
    Box(
        Modifier
            .fillMaxSize()
            .shadow(S.md)
            .background(MaterialTheme.colorScheme.background),
    ) {
        content()
    }
}
