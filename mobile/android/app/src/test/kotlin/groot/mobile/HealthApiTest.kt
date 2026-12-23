package groot.mobile

import androidx.test.ext.junit.runners.AndroidJUnit4
import groot.mobile.data.Allergy
import groot.mobile.data.ApiException
import groot.mobile.data.CareTeamEntry
import groot.mobile.data.Condition
import groot.mobile.data.HttpHealthApi
import groot.mobile.data.HttpRequest
import groot.mobile.data.HttpResponse
import groot.mobile.data.HttpTransport
import groot.mobile.data.Medication
import groot.mobile.data.Member
import groot.mobile.data.Notice
import groot.mobile.data.TimelineItem
import groot.mobile.data.normalizeServerUrl
import java.io.File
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
        val transport = FakeTransport { HttpResponse(200, wire("dashboard")) }
        val d = HttpHealthApi(transport).dashboard(testSession)

        assertEquals("Bearer tok-1", transport.sent.single().headers["Authorization"])
        assertEquals("https://health.example.com/api/v1/dashboard", transport.sent.single().url)
        assertEquals("2026-03-01", d.date)
        assertEquals(listOf("Asha Rao"), d.members.map { it.member.name })
        assertEquals(1, d.members.single().abnormalLabs)
        assertEquals(null, d.members.single().member.bloodGroup)
        assertEquals("Metformin", d.doses.single().medicine)
        assertEquals("09:30", d.doses.single().time)
        assertEquals(emptyList<Any>(), d.prn)
        assertEquals("Diabetes review", d.appointments.single().title)
        assertEquals(null, d.dueReminders.single().memberId)
        assertEquals(1, d.unreadNotifications)
        assertEquals("Quarterly check-up", d.recentRecords.single().title)
    }

    @Test
    fun `the server's own responses parse`() = runTest {
        // app/testdata/wire is written by the server's TestWireGolden from its real handlers.
        val api = HttpHealthApi { req -> HttpResponse(200, wire(req.url.substringAfterLast('/'))) }

        val card = api.emergency(testSession, 1)
        assertEquals(
            Member(1, "Asha Rao", "self", "1980-04-02", "female", null, "98450 12345", "Ravi Rao", "98450 54321"),
            card.member,
        )
        assertEquals(listOf(Allergy("Penicillin", "severe", "Hives")), card.allergies)
        assertEquals(listOf(Condition("Type 2 diabetes", "active")), card.conditions)
        assertEquals(listOf(Medication("Metformin", "500 mg", "After breakfast")), card.medications)
        assertEquals(listOf(CareTeamEntry("Dr. Menon", "Endocrinology", "080 2222 3333", "CC-1042")), card.careTeam)
        assertEquals(
            listOf(TimelineItem("appointment", "2026-03-05", "Diabetes review"), TimelineItem("record", "2026-02-20", "Quarterly check-up")),
            api.timeline(testSession, 1),
        )
        assertEquals(
            listOf(Notice(1, "Asha Rao: Diabetes review", "Thu 5 Mar, 12:00 · City Clinic", "2026-03-01T12:00:00.000Z", read = false)),
            api.notifications(testSession),
        )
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
        /** A golden response the server's TestWireGolden writes (app/testdata/wire/<name>.json at the repo root). */
        fun wire(name: String): String {
            var dir: File? = File("").absoluteFile
            while (dir != null) {
                val f = File(dir, "app/testdata/wire/$name.json")
                if (f.isFile) return f.readText()
                dir = dir.parentFile
            }
            error("app/testdata/wire/$name.json not found above ${File("").absolutePath}")
        }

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
