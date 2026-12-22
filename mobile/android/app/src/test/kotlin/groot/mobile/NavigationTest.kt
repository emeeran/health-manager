package groot.mobile

import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import groot.kit.theme.GrootTheme
import groot.mobile.data.SessionStore
import groot.mobile.feature.home.HOME_CONTENT_TAG
import groot.mobile.feature.member.MEMBER_CONTENT_TAG
import groot.mobile.navigation.AppNavHost
import kotlinx.coroutines.runBlocking
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class NavigationTest {
    @get:Rule
    val compose = createComposeRule()

    private val api = FakeHealthApi()

    private fun setApp(sessions: SessionStore) = compose.setContent {
        GrootTheme {
            AppNavHost(
                themeModeStore = fakeThemeModeStore(),
                sessionStore = sessions,
                api = api,
                buildInfo = { fakeBuildInfo },
            )
        }
    }

    @Test
    fun `signing in opens today, and signing out returns to login`() {
        setApp(fakeSessionStore())
        compose.onNodeWithText("Sign in to your server").assertExists()

        compose.onNodeWithText("Server address").performTextInput("health.example.com")
        compose.onNodeWithText("Email").performTextInput("asha@example.com")
        compose.onNodeWithText("Password").performTextInput("secret")
        compose.onNode(hasText("Sign in") and hasClickAction()).performScrollTo().performClick()
        compose.waitForIdle()

        compose.onNodeWithText("MEDICINES TODAY").assertExists()
        compose.onNodeWithText("Metformin 500 mg").assertExists()

        compose.onNodeWithContentDescription("Settings").performClick()
        compose.onNodeWithText("asha@example.com", substring = true).assertExists()
        compose.onNode(hasText("Sign out") and hasClickAction()).performScrollTo().performClick()
        compose.waitForIdle()

        compose.onNodeWithText("Sign in to your server").assertExists()
        compose.onNodeWithText("health.example.com").assertExists()
    }

    @Test
    fun `today opens a member, notifications and settings, and back returns`() {
        val sessions = fakeSessionStore()
        runBlocking { sessions.save(testSession) }
        setApp(sessions)

        compose.onNodeWithTag(HOME_CONTENT_TAG).performScrollToNode(hasText("Ravi Rao") and hasClickAction())
        compose.onNode(hasText("Ravi Rao") and hasClickAction()).performClick()
        compose.onNodeWithText("Penicillin").assertExists()
        compose.onNodeWithTag(MEMBER_CONTENT_TAG).performScrollToNode(hasText("Dr. Menon"))
        compose.onNodeWithText("Dr. Menon").assertExists()
        compose.onNodeWithContentDescription("Navigate up").performClick()

        compose.onNodeWithContentDescription("Notifications").performClick()
        compose.onNodeWithText("Reminder: Book HbA1c test").assertExists()
        compose.onNodeWithContentDescription("Navigate up").performClick()

        compose.onNodeWithContentDescription("Settings").performClick()
        compose.onNode(hasText("About") and hasClickAction()).performScrollTo().performClick()
        compose.onNodeWithText("3a4fd6d").assertExists()
        compose.onNodeWithContentDescription("Navigate up").performClick()
        compose.onNodeWithText("System default").assertExists()
    }
}
