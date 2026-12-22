package groot.mobile

import groot.kit.theme.ThemeMode
import groot.mobile.data.ApiException
import groot.mobile.feature.home.HomeViewModel
import groot.mobile.feature.login.LoginState
import groot.mobile.feature.login.LoginViewModel
import groot.mobile.feature.member.MemberDetail
import groot.mobile.feature.member.MemberViewModel
import groot.mobile.feature.notifications.NotificationsViewModel
import groot.mobile.feature.settings.SettingsViewModel
import groot.mobile.ui.Load
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ViewModelTest {
    private val sessions = fakeSessionStore()
    private val api = FakeHealthApi()

    @Before
    fun setUp() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @After
    fun tearDown() = Dispatchers.resetMain()

    @Test
    fun `login asks for every field, then saves the session`() = runTest {
        val vm = LoginViewModel(api, sessions)
        vm.submit()
        assertEquals(LoginState.MISSING_FIELDS, vm.state.value.error)
        assertEquals(emptyList<String>(), api.calls)

        vm.setServer("health.example.com")
        vm.setEmail("asha@example.com")
        vm.setPassword("secret")
        vm.submit()

        assertEquals(listOf("login health.example.com asha@example.com"), api.calls)
        assertEquals(testSession.copy(serverUrl = "health.example.com"), sessions.current())
        assertEquals(LoginState(server = "health.example.com", email = "asha@example.com"), vm.state.value)
    }

    @Test
    fun `a failed login shows the server's message and saves nothing`() = runTest {
        val vm = LoginViewModel(api, sessions)
        vm.setServer("health.example.com")
        vm.setEmail("asha@example.com")
        vm.setPassword("wrong")
        vm.submit()

        assertEquals("Invalid email or password", vm.state.value.error)
        assertFalse(vm.state.value.busy)
        assertEquals(null, sessions.current())
    }

    @Test
    fun `login prefills the last server after sign-out`() = runTest {
        sessions.save(testSession)
        sessions.signOut()
        assertEquals("https://health.example.com", LoginViewModel(api, sessions).state.value.server)
    }

    @Test
    fun `home loads the dashboard`() = runTest {
        val vm = HomeViewModel(api, sessions, testSession)
        assertEquals(Load.Ready(sampleDashboard), vm.dashboard.value)
        assertFalse(vm.refreshing.value)
    }

    @Test
    fun `a 401 signs out, other failures keep the session`() = runTest {
        sessions.save(testSession)
        api.failWith = ApiException(0, "Can't reach the server: timeout")
        assertEquals(Load.Failed("Can't reach the server: timeout"), HomeViewModel(api, sessions, testSession).dashboard.value)
        assertEquals(testSession, sessions.current())

        api.failWith = ApiException(401, "Session expired")
        assertEquals(Load.Failed("Session expired"), HomeViewModel(api, sessions, testSession).dashboard.value)
        assertEquals(null, sessions.current())
    }

    @Test
    fun `a failed refresh keeps the dashboard on screen`() = runTest {
        val vm = HomeViewModel(api, sessions, testSession)
        api.failWith = ApiException(0, "offline")
        vm.refresh()
        assertEquals(Load.Ready(sampleDashboard), vm.dashboard.value)
    }

    @Test
    fun `member detail loads the card and timeline`() = runTest {
        val vm = MemberViewModel(api, sessions, testSession, memberId = 1)
        assertEquals(Load.Ready(MemberDetail(sampleCard, sampleTimeline)), vm.detail.value)
        assertEquals(setOf("emergency 1", "timeline 1"), api.calls.toSet())
    }

    @Test
    fun `notifications mark read one at a time or all at once`() = runTest {
        val vm = NotificationsViewModel(api, sessions, testSession)
        vm.markRead(1)
        assertEquals(listOf(true, true), (vm.notices.value as Load.Ready).value.map { it.read })

        val vm2 = NotificationsViewModel(api, sessions, testSession)
        vm2.markAllRead()
        assertEquals(listOf("notifications", "read 1", "notifications", "read-all"), api.calls)
    }

    @Test
    fun `sign out ends the server session and keeps the server address`() = runTest {
        sessions.save(testSession)
        val vm = SettingsViewModel(fakeThemeModeStore(), sessions, api)
        vm.signOut()
        assertEquals(listOf("logout"), api.calls)
        assertEquals(null, sessions.current())
        assertEquals("https://health.example.com", sessions.lastServer.first())
    }

    @Test
    fun `sign out works offline`() = runTest {
        sessions.save(testSession)
        api.failWith = ApiException(0, "offline")
        SettingsViewModel(fakeThemeModeStore(), sessions, api).signOut()
        assertEquals(null, sessions.current())
    }

    @Test
    fun `theme is saved, and reset forgets the server and the theme`() = runTest {
        val themes = fakeThemeModeStore()
        sessions.save(testSession)
        val vm = SettingsViewModel(themes, sessions, api)
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { vm.themeMode.collect {} }

        vm.setThemeMode(ThemeMode.Dark)
        assertEquals(ThemeMode.Dark, themes.themeMode.first())

        vm.resetAll()
        assertEquals(ThemeMode.System, themes.themeMode.first())
        assertEquals(null, sessions.lastServer.first())
    }
}
