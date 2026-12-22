package groot.mobile

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.emptyPreferences
import groot.kit.buildinfo.BuildInfo
import groot.kit.theme.ThemeModeStore
import groot.mobile.data.Allergy
import groot.mobile.data.ApiException
import groot.mobile.data.Appointment
import groot.mobile.data.CareTeamEntry
import groot.mobile.data.Condition
import groot.mobile.data.Dashboard
import groot.mobile.data.Dose
import groot.mobile.data.EmergencyCard
import groot.mobile.data.HealthApi
import groot.mobile.data.Medication
import groot.mobile.data.Member
import groot.mobile.data.MemberSummary
import groot.mobile.data.Notice
import groot.mobile.data.RecordSummary
import groot.mobile.data.Reminder
import groot.mobile.data.Session
import groot.mobile.data.SessionStore
import groot.mobile.data.TimelineItem
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow

/** In-memory DataStore: unit tests never touch the disk. */
class FakePreferencesDataStore : DataStore<Preferences> {
    private val state = MutableStateFlow(emptyPreferences())
    override val data: Flow<Preferences> = state

    override suspend fun updateData(transform: suspend (t: Preferences) -> Preferences): Preferences =
        transform(state.value).also { state.value = it }
}

fun fakeThemeModeStore() = ThemeModeStore(FakePreferencesDataStore())

fun fakeSessionStore() = SessionStore(FakePreferencesDataStore())

val fakeBuildInfo = BuildInfo(versionName = "0.1.0", versionCode = 1, commit = "3a4fd6d", isDebug = true)

val testSession = Session(serverUrl = "https://health.example.com", token = "tok-1", email = "asha@example.com", name = "Asha")

val asha = Member(
    id = 1, name = "Asha Rao", relationship = "self", birthDate = "1980-04-02", sex = "female", bloodGroup = "O+",
    phone = "98450 12345", emergencyContactName = "Ravi Rao", emergencyContactPhone = "98450 54321",
)

val ravi = Member(
    id = 2, name = "Ravi Rao", relationship = "spouse", birthDate = null, sex = null, bloodGroup = null,
    phone = null, emergencyContactName = null, emergencyContactPhone = null,
)

val sampleDashboard = Dashboard(
    members = listOf(
        MemberSummary(asha, activeConditions = 1, activeMedications = 2, allergies = 1, lastVisit = "2026-12-01", abnormalLabs = 1),
        MemberSummary(ravi, activeConditions = 0, activeMedications = 0, allergies = 0, lastVisit = null, abnormalLabs = 0),
    ),
    date = "2026-12-22",
    doses = listOf(
        Dose(10, 1, "Metformin", "500 mg", "breakfast", "09:30", 1, null),
        Dose(11, 1, "Prednisolone", "5 mg", "morning", "08:30", 2, "taper: 2 now"),
    ),
    prn = listOf(Dose(12, 2, "Paracetamol", "650 mg", "", "", 1, null)),
    appointments = listOf(Appointment(5, 1, "Diabetes review", "2026-12-24T05:00:00.000Z", "City Clinic")),
    dueReminders = listOf(Reminder(7, 1, "Book HbA1c test", "2026-12-22T03:30:00.000Z")),
    recentRecords = listOf(RecordSummary(3, 1, "Quarterly check-up", "consultation", "2026-12-01")),
    unreadNotifications = 2,
)

val sampleCard = EmergencyCard(
    member = asha,
    allergies = listOf(Allergy("Penicillin", "severe", "Hives")),
    conditions = listOf(Condition("Type 2 diabetes", "active")),
    medications = listOf(Medication("Metformin", "500 mg", "After breakfast")),
    careTeam = listOf(CareTeamEntry("Dr. Menon", "Endocrinology", "080 2222 3333", "CC-1042")),
)

val sampleTimeline = listOf(TimelineItem("record", "2026-12-01", "Quarterly check-up"), TimelineItem("lab", "2026-11-28", "HbA1c 7.9 %"))

val sampleNotices = listOf(
    Notice(1, "Reminder: Book HbA1c test", "Asha Rao", "2026-12-22T03:30:00.000Z", read = false),
    Notice(2, "Appointment tomorrow", "Diabetes review at City Clinic", "2026-12-21T05:00:00.000Z", read = true),
)

/** A HealthApi that answers from memory. Set [failWith] to make every call fail. */
class FakeHealthApi(var failWith: ApiException? = null) : HealthApi {
    val calls = mutableListOf<String>()

    private fun record(call: String) {
        calls += call
        failWith?.let { throw it }
    }

    override suspend fun login(serverUrl: String, email: String, password: String): Session {
        record("login $serverUrl $email")
        if (password != "secret") throw ApiException(401, "Invalid email or password")
        return testSession.copy(serverUrl = serverUrl, email = email)
    }

    override suspend fun logout(session: Session) = record("logout")

    override suspend fun dashboard(session: Session): Dashboard {
        record("dashboard")
        return sampleDashboard
    }

    override suspend fun emergency(session: Session, memberId: Long): EmergencyCard {
        record("emergency $memberId")
        return sampleCard
    }

    override suspend fun timeline(session: Session, memberId: Long): List<TimelineItem> {
        record("timeline $memberId")
        return sampleTimeline
    }

    override suspend fun notifications(session: Session): List<Notice> {
        record("notifications")
        return sampleNotices
    }

    override suspend fun markRead(session: Session, id: Long) = record("read $id")

    override suspend fun markAllRead(session: Session) = record("read-all")
}
