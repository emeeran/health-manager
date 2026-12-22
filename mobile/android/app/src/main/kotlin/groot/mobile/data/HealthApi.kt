package groot.mobile.data

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** A failed call: [status] is the HTTP status (0 when the server could not be reached). */
class ApiException(val status: Int, message: String) : Exception(message) {
    val unauthorized: Boolean get() = status == 401
}

/** The Health Manager server's /api/v1, as the app uses it. */
interface HealthApi {
    suspend fun login(serverUrl: String, email: String, password: String): Session
    suspend fun logout(session: Session)
    suspend fun dashboard(session: Session): Dashboard
    suspend fun emergency(session: Session, memberId: Long): EmergencyCard
    suspend fun timeline(session: Session, memberId: Long): List<TimelineItem>
    suspend fun notifications(session: Session): List<Notice>
    suspend fun markRead(session: Session, id: Long)
    suspend fun markAllRead(session: Session)
}

data class HttpRequest(val method: String, val url: String, val headers: Map<String, String>, val body: String?)

data class HttpResponse(val status: Int, val body: String)

/** Sends one request. Swapped for a fake in tests, so they never touch the network. */
fun interface HttpTransport {
    suspend fun send(request: HttpRequest): HttpResponse
}

/** Accepts "health.example.com", "http://10.0.0.5:3000/" and the like; https is assumed. */
fun normalizeServerUrl(input: String): String {
    val trimmed = input.trim().trimEnd('/')
    return if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) trimmed else "https://$trimmed"
}

class HttpHealthApi(private val transport: HttpTransport = UrlConnectionTransport) : HealthApi {
    override suspend fun login(serverUrl: String, email: String, password: String): Session {
        val server = normalizeServerUrl(serverUrl)
        val body = JSONObject().put("email", email.trim()).put("password", password).toString()
        val data = call("POST", server, "/auth/login", null, body) as JSONObject
        val user = data.getJSONObject("user")
        return Session(server, data.getString("token"), user.text("email"), user.str("name"))
    }

    override suspend fun logout(session: Session) {
        call("POST", session.serverUrl, "/auth/logout", session.token, null)
    }

    override suspend fun dashboard(session: Session) = parseDashboard(get(session, "/dashboard") as JSONObject)

    override suspend fun emergency(session: Session, memberId: Long) =
        parseEmergency(get(session, "/members/$memberId/emergency") as JSONObject)

    override suspend fun timeline(session: Session, memberId: Long) =
        parseTimeline(get(session, "/members/$memberId/timeline") as JSONArray)

    override suspend fun notifications(session: Session) = parseNotices(get(session, "/notifications") as JSONArray)

    override suspend fun markRead(session: Session, id: Long) {
        call("POST", session.serverUrl, "/notifications/$id/read", session.token, null)
    }

    override suspend fun markAllRead(session: Session) {
        call("POST", session.serverUrl, "/notifications/read-all", session.token, null)
    }

    private suspend fun get(session: Session, path: String): Any? = call("GET", session.serverUrl, path, session.token, null)

    /** Unwraps groot's envelope: `{success, data}` or `{success: false, error: {code, message}}`. */
    private suspend fun call(method: String, server: String, path: String, token: String?, body: String?): Any? {
        val headers = buildMap {
            put("Accept", "application/json")
            if (body != null) put("Content-Type", "application/json")
            if (token != null) put("Authorization", "Bearer $token")
        }
        val response = try {
            transport.send(HttpRequest(method, "$server/api/v1$path", headers, body))
        } catch (e: IOException) {
            throw ApiException(0, "Can't reach the server: ${e.message ?: e.javaClass.simpleName}")
        }
        if (response.status == 204 || response.body.isBlank()) {
            if (response.status in 200..299) return null
            throw ApiException(response.status, "The server answered ${response.status}")
        }
        val json = try {
            JSONObject(response.body)
        } catch (e: JSONException) {
            throw ApiException(response.status, "Not a Health Manager server (answered ${response.status})")
        }
        if (response.status !in 200..299 || !json.optBoolean("success", false)) {
            val message = json.optJSONObject("error")?.str("message") ?: "The server answered ${response.status}"
            throw ApiException(response.status, message)
        }
        return json.opt("data").takeUnless { it == JSONObject.NULL }
    }
}

/** java.net, so the app ships no HTTP library (RFC 0001 §6 size budget). */
object UrlConnectionTransport : HttpTransport {
    override suspend fun send(request: HttpRequest): HttpResponse = withContext(Dispatchers.IO) {
        val conn = URL(request.url).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = request.method
            conn.connectTimeout = TIMEOUT_MS
            conn.readTimeout = TIMEOUT_MS
            request.headers.forEach { (k, v) -> conn.setRequestProperty(k, v) }
            if (request.body != null) {
                conn.doOutput = true
                conn.outputStream.use { it.write(request.body.toByteArray()) }
            }
            val status = conn.responseCode
            val stream = if (status >= 400) conn.errorStream else conn.inputStream
            HttpResponse(status, stream?.bufferedReader()?.use { it.readText() }.orEmpty())
        } finally {
            conn.disconnect()
        }
    }

    private const val TIMEOUT_MS = 15_000
}
