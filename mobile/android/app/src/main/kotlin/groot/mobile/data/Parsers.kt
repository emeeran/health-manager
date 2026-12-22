package groot.mobile.data

import org.json.JSONArray
import org.json.JSONObject

/** org.json readers for the server's wire shapes. JSON null and missing keys read as null. */

internal fun JSONObject.str(key: String): String? = if (isNull(key)) null else optString(key)

internal fun JSONObject.text(key: String): String = str(key).orEmpty()

internal fun JSONObject.longOrNull(key: String): Long? = if (isNull(key)) null else optLong(key)

internal fun <T> JSONArray?.list(read: (JSONObject) -> T): List<T> {
    if (this == null) return emptyList()
    return (0 until length()).map { read(getJSONObject(it)) }
}

internal fun parseMember(o: JSONObject) = Member(
    id = o.getLong("id"),
    name = o.text("name"),
    relationship = o.str("relationship") ?: "self",
    birthDate = o.str("birthDate"),
    sex = o.str("sex"),
    bloodGroup = o.str("bloodGroup"),
    phone = o.str("phone"),
    emergencyContactName = o.str("emergencyContactName"),
    emergencyContactPhone = o.str("emergencyContactPhone"),
)

internal fun parseDose(o: JSONObject) = Dose(
    medicationId = o.getLong("medicationId"),
    memberId = o.getLong("memberId"),
    medicine = o.text("medicine"),
    dosage = o.str("dosage"),
    slot = o.text("slot"),
    time = o.text("time"),
    count = o.optInt("count", 1),
    note = o.str("note"),
)

internal fun parseDashboard(o: JSONObject): Dashboard {
    val today = o.getJSONObject("today")
    return Dashboard(
        members = o.optJSONArray("members").list {
            MemberSummary(
                member = parseMember(it.getJSONObject("member")),
                activeConditions = it.optInt("activeConditions"),
                activeMedications = it.optInt("activeMedications"),
                allergies = it.optInt("allergies"),
                lastVisit = it.str("lastVisit"),
                abnormalLabs = it.optInt("abnormalLabs"),
            )
        },
        date = today.text("date"),
        doses = today.optJSONArray("doses").list(::parseDose),
        prn = today.optJSONArray("prn").list(::parseDose),
        appointments = o.optJSONArray("upcomingAppointments").list {
            Appointment(it.getLong("id"), it.getLong("memberId"), it.text("title"), it.text("scheduledAt"), it.str("location"))
        },
        dueReminders = o.optJSONArray("dueReminders").list {
            Reminder(it.getLong("id"), it.longOrNull("memberId"), it.text("title"), it.text("remindAt"))
        },
        recentRecords = o.optJSONArray("recentRecords").list {
            RecordSummary(it.getLong("id"), it.getLong("memberId"), it.text("title"), it.text("recordType"), it.text("recordDate"))
        },
        unreadNotifications = o.optInt("unreadNotifications"),
    )
}

internal fun parseEmergency(o: JSONObject) = EmergencyCard(
    member = parseMember(o.getJSONObject("member")),
    allergies = o.optJSONArray("allergies").list { Allergy(it.text("substance"), it.str("severity"), it.str("reaction")) },
    conditions = o.optJSONArray("conditions").list { Condition(it.text("name"), it.text("status")) },
    medications = o.optJSONArray("medications").list { Medication(it.text("medicine"), it.str("dosage"), it.str("timing")) },
    careTeam = o.optJSONArray("careTeam").list {
        val p = it.getJSONObject("provider")
        CareTeamEntry(p.text("name"), p.str("specialty"), p.str("phone"), it.str("uhid"))
    },
)

internal fun parseTimeline(a: JSONArray) = a.list { TimelineItem(it.text("kind"), it.text("date"), it.text("title")) }

internal fun parseNotices(a: JSONArray) = a.list {
    Notice(it.getLong("id"), it.text("title"), it.str("body"), it.text("createdAt"), !it.isNull("readAt"))
}
