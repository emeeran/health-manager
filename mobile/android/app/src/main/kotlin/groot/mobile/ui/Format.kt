package groot.mobile.ui

import java.time.Instant
import java.time.LocalDate
import java.time.Period
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** Display formatting for the server's values: dates are YYYY-MM-DD, instants are ISO strings. */
object Format {
    private val day = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.getDefault())
    private val dayTime = DateTimeFormatter.ofPattern("EEE d MMM, HH:mm", Locale.getDefault())
    private val weekday = DateTimeFormatter.ofPattern("EEEE, d MMMM", Locale.getDefault())

    fun date(value: String?): String = value?.let { runCatching { LocalDate.parse(it).format(day) }.getOrNull() ?: it }.orEmpty()

    fun longDate(value: String): String = runCatching { LocalDate.parse(value).format(weekday) }.getOrDefault(value)

    fun dateTime(value: String, zone: ZoneId = ZoneId.systemDefault()): String =
        runCatching { Instant.parse(value).atZone(zone).format(dayTime) }.getOrDefault(value)

    /** "lab_report" → "Lab report". */
    fun humanize(value: String): String = value.replace('_', ' ').replaceFirstChar { it.uppercase() }

    fun age(birthDate: String?, today: LocalDate = LocalDate.now()): Int? =
        birthDate?.let { runCatching { Period.between(LocalDate.parse(it), today).years }.getOrNull() }
}
