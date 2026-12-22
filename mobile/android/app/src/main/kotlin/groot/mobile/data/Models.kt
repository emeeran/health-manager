package groot.mobile.data

/** What the app shows, parsed from the server's /api/v1 JSON (see Parsers.kt). */

data class Member(
    val id: Long,
    val name: String,
    val relationship: String,
    val birthDate: String?,
    val sex: String?,
    val bloodGroup: String?,
    val phone: String?,
    val emergencyContactName: String?,
    val emergencyContactPhone: String?,
)

data class MemberSummary(
    val member: Member,
    val activeConditions: Int,
    val activeMedications: Int,
    val allergies: Int,
    val lastVisit: String?,
    val abnormalLabs: Int,
)

/** One dose to take, from a member's medication schedule. PRN doses have no slot or time. */
data class Dose(
    val medicationId: Long,
    val memberId: Long,
    val medicine: String,
    val dosage: String?,
    val slot: String,
    val time: String,
    val count: Int,
    val note: String?,
)

data class Appointment(
    val id: Long,
    val memberId: Long,
    val title: String,
    val scheduledAt: String,
    val location: String?,
)

data class Reminder(
    val id: Long,
    val memberId: Long?,
    val title: String,
    val remindAt: String,
)

data class RecordSummary(
    val id: Long,
    val memberId: Long,
    val title: String,
    val recordType: String,
    val recordDate: String,
)

data class Dashboard(
    val members: List<MemberSummary>,
    val date: String,
    val doses: List<Dose>,
    val prn: List<Dose>,
    val appointments: List<Appointment>,
    val dueReminders: List<Reminder>,
    val recentRecords: List<RecordSummary>,
    val unreadNotifications: Int,
)

data class Allergy(val substance: String, val severity: String?, val reaction: String?)

data class Condition(val name: String, val status: String)

data class Medication(val medicine: String, val dosage: String?, val timing: String?)

data class CareTeamEntry(val name: String, val specialty: String?, val phone: String?, val uhid: String?)

/** What a first responder needs about a member. */
data class EmergencyCard(
    val member: Member,
    val allergies: List<Allergy>,
    val conditions: List<Condition>,
    val medications: List<Medication>,
    val careTeam: List<CareTeamEntry>,
)

data class TimelineItem(val kind: String, val date: String, val title: String)

data class Notice(
    val id: Long,
    val title: String,
    val body: String?,
    val createdAt: String,
    val read: Boolean,
)
