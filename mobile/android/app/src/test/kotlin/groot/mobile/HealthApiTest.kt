package groot.mobile

import androidx.test.ext.junit.runners.AndroidJUnit4
import groot.mobile.data.ApiException
import groot.mobile.data.HttpHealthApi
import groot.mobile.data.HttpRequest
import groot.mobile.data.HttpResponse
import groot.mobile.data.HttpTransport
import groot.mobile.data.Notice
import groot.mobile.data.normalizeServerUrl
import java.io.IOException
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

/** The client against a fake transport: what it sends, and how it reads the server's envelope. Runs on Robolectric for org.json. */
@RunWith(AndroidJUnit4::class)
class HealthApiTest {
    private class FakeTransport(private val answer: (HttpRequest) -> HttpResponse) : HttpTransport {
        val sent = mutableListOf<HttpRequest>()

        override suspend fun send(request: HttpRequest): HttpResponse {
            sent += request
            return answer(request)
        }
    }

    @Test
    fun `login posts credentials and returns the session`() = runTest {
        val transport = FakeTransport {
            HttpResponse(200, """{"success":true,"data":{"token":"jwt-1","user":{"id":1,"email":"asha@example.com","name":"Asha","isAdmin":true}}}""")
        }
        val session = HttpHealthApi(transport).login("health.example.com/", " asha@example.com ", "pw")

        assertEquals(testSession.copy(token = "jwt-1"), session)
        val req = transport.sent.single()
        assertEquals("POST", req.method)
        assertEquals("https://health.example.com/api/v1/auth/login", req.url)
        assertEquals("""{"email":"asha@example.com","password":"pw"}""", req.body)
        assertEquals(null, req.headers["Authorization"])
    }

    @Test
    fun `calls carry the bearer token and parse the dashboard`() = runTest {
        val transport = FakeTransport { HttpResponse(200, DASHBOARD_JSON) }
        val d = HttpHealthApi(transport).dashboard(testSession)

        assertEquals("Bearer tok-1", transport.sent.single().headers["Authorization"])
        assertEquals("https://health.example.com/api/v1/dashboard", transport.sent.single().url)
        assertEquals("2026-12-22", d.date)
        assertEquals(listOf("Asha Rao"), d.members.map { it.member.name })
        assertEquals(1, d.members.single().abnormalLabs)
        assertEquals(null, d.members.single().member.bloodGroup)
        assertEquals("Metformin", d.doses.single().medicine)
        assertEquals("taper: 2 now", d.doses.single().note)
        assertEquals(emptyList<Any>(), d.prn)
        assertEquals("Diabetes review", d.appointments.single().title)
        assertEquals(null, d.dueReminders.single().memberId)
        assertEquals(3, d.unreadNotifications)
    }

    @Test
    fun `emergency card and timeline parse`() = runTest {
        val transport = FakeTransport { req ->
            if (req.url.endsWith("/emergency")) HttpResponse(200, EMERGENCY_JSON) else HttpResponse(200, TIMELINE_JSON)
        }
        val api = HttpHealthApi(transport)

        assertEquals(sampleCard, api.emergency(testSession, 1))
        assertEquals(sampleTimeline.take(1), api.timeline(testSession, 1))
        assertEquals(
            listOf("https://health.example.com/api/v1/members/1/emergency", "https://health.example.com/api/v1/members/1/timeline"),
            transport.sent.map { it.url },
        )
    }

    @Test
    fun `notifications parse and mark-read posts`() = runTest {
        val transport = FakeTransport { req ->
            if (req.method == "GET") {
                HttpResponse(200, """{"success":true,"data":[{"id":4,"title":"Hi","body":null,"link":null,"readAt":null,"createdAt":"2026-12-22T03:30:00.000Z"}]}""")
            } else {
                HttpResponse(204, "")
            }
        }
        val api = HttpHealthApi(transport)

        val notices = api.notifications(testSession)
        api.markRead(testSession, 4)
        api.markAllRead(testSession)

        assertEquals(listOf(Notice(4, "Hi", null, "2026-12-22T03:30:00.000Z", read = false)), notices)
        assertEquals(
            listOf("POST /notifications/4/read", "POST /notifications/read-all"),
            transport.sent.drop(1).map { "${it.method} ${it.url.removePrefix("https://health.example.com/api/v1")}" },
        )
    }

    @Test
    fun `an error envelope becomes an ApiException with the server's message`() = runTest {
        val api = HttpHealthApi {
            HttpResponse(401, """{"success":false,"error":{"code":"UNAUTHORIZED","message":"Invalid email or password"}}""")
        }
        val e = failure { api.login("https://h.example.com", "a@b.c", "x") }
        assertEquals(401, e.status)
        assertEquals("Invalid email or password", e.message)
        assertTrue(e.unauthorized)
    }

    @Test
    fun `a page that is not the API and an unreachable host are reported plainly`() = runTest {
        val html = HttpHealthApi { HttpResponse(200, "<html>router login</html>") }
        val e1 = failure { html.dashboard(testSession) }
        assertEquals("Not a Health Manager server (answered 200)", e1.message)

        val down = HttpHealthApi { throw IOException("connect timed out") }
        val e2 = failure { down.dashboard(testSession) }
        assertEquals(0, e2.status)
        assertEquals("Can't reach the server: connect timed out", e2.message)
    }

    @Test
    fun `server addresses are normalized`() {
        assertEquals("https://health.example.com", normalizeServerUrl(" health.example.com/ "))
        assertEquals("http://192.168.1.5:3000", normalizeServerUrl("http://192.168.1.5:3000/"))
        assertEquals("https://h.example.com/base", normalizeServerUrl("https://h.example.com/base"))
    }

    private suspend fun failure(block: suspend () -> Unit): ApiException {
        try {
            block()
        } catch (e: ApiException) {
            return e
        }
        fail("expected an ApiException")
        error("unreachable")
    }

    private companion object {
        const val DASHBOARD_JSON = """{"success":true,"data":{
            "members":[{"member":{"id":1,"name":"Asha Rao","relationship":"self","birthDate":"1980-04-02","sex":"female","bloodGroup":null,
              "phone":null,"emergencyContactName":null,"emergencyContactPhone":null,"createdAt":"2026-01-01T00:00:00.000Z"},
              "activeConditions":1,"activeMedications":2,"allergies":1,"lastVisit":"2026-12-01","abnormalLabs":1}],
            "today":{"date":"2026-12-22","doses":[{"medicationId":10,"memberId":1,"medicine":"Metformin","dosage":"500 mg","slot":"breakfast",
              "time":"09:30","count":1,"note":"taper: 2 now"}],"prn":[]},
            "upcomingAppointments":[{"id":5,"memberId":1,"title":"Diabetes review","scheduledAt":"2026-12-24T05:00:00.000Z","location":null}],
            "dueReminders":[{"id":7,"memberId":null,"title":"Book HbA1c test","remindAt":"2026-12-22T03:30:00.000Z","repeat":"none","done":false}],
            "recentRecords":[],"unreadNotifications":3}}"""

        const val EMERGENCY_JSON = """{"success":true,"data":{
            "member":{"id":1,"name":"Asha Rao","relationship":"self","birthDate":"1980-04-02","sex":"female","bloodGroup":"O+",
              "phone":"98450 12345","emergencyContactName":"Ravi Rao","emergencyContactPhone":"98450 54321"},
            "allergies":[{"id":1,"substance":"Penicillin","severity":"severe","reaction":"Hives"}],
            "conditions":[{"id":2,"name":"Type 2 diabetes","status":"active"}],
            "medications":[{"id":3,"medicine":"Metformin","dosage":"500 mg","timing":"After breakfast"}],
            "careTeam":[{"provider":{"id":4,"name":"Dr. Menon","specialty":"Endocrinology","phone":"080 2222 3333"},"uhid":"CC-1042"}]}}"""

        const val TIMELINE_JSON = """{"success":true,"data":[{"kind":"record","date":"2026-12-01","title":"Quarterly check-up","item":{}}]}"""
    }
}
