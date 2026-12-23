package groot.mobile.feature.home

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import groot.kit.startup.ReportFullyDrawn
import groot.kit.theme.S
import groot.mobile.R
import groot.mobile.data.Dashboard
import groot.mobile.data.Dose
import groot.mobile.data.MemberSummary
import groot.mobile.ui.Format
import groot.mobile.ui.Load
import groot.mobile.ui.components.EmptyLine
import groot.mobile.ui.components.ErrorPane
import groot.mobile.ui.components.GrootTopBar
import groot.mobile.ui.components.InfoLine
import groot.mobile.ui.components.LoadingPane
import groot.mobile.ui.components.SectionCard

const val HOME_CONTENT_TAG = "home_content"

@Composable
fun HomeRoute(
    viewModel: HomeViewModel,
    onOpenMember: (Long) -> Unit,
    onOpenNotifications: () -> Unit,
    onOpenSettings: () -> Unit,
) {
    val dashboard by viewModel.dashboard.collectAsStateWithLifecycle()
    val refreshing by viewModel.refreshing.collectAsStateWithLifecycle()
    HomeScreen(
        dashboard = dashboard,
        refreshing = refreshing,
        onRefresh = viewModel::refresh,
        onOpenMember = onOpenMember,
        onOpenNotifications = onOpenNotifications,
        onOpenSettings = onOpenSettings,
    )
}

/** Today across the family: medicines to take, reminders, appointments, and everyone's summary. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(
    dashboard: Load<Dashboard>,
    refreshing: Boolean,
    onRefresh: () -> Unit,
    onOpenMember: (Long) -> Unit,
    onOpenNotifications: () -> Unit,
    onOpenSettings: () -> Unit,
) {
    val unread = (dashboard as? Load.Ready)?.value?.unreadNotifications ?: 0
    Scaffold(
        topBar = {
            GrootTopBar(
                title = stringResource(R.string.home_title),
                showLogo = true,
                actions = {
                    IconButton(onClick = onOpenNotifications) {
                        BadgedBox(badge = { if (unread > 0) Badge { Text(unread.toString()) } }) {
                            Icon(painterResource(R.drawable.ic_notifications), contentDescription = stringResource(R.string.home_notifications))
                        }
                    }
                    IconButton(onClick = onOpenSettings) {
                        Icon(painterResource(R.drawable.ic_settings), contentDescription = stringResource(R.string.settings_title))
                    }
                },
            )
        },
        containerColor = MaterialTheme.colorScheme.background,
    ) { innerPadding ->
        val modifier = Modifier
            .fillMaxSize()
            .padding(innerPadding)
        when (dashboard) {
            Load.Loading -> LoadingPane(modifier)
            is Load.Failed -> ErrorPane(dashboard.message, onRefresh, modifier)
            is Load.Ready -> PullToRefreshBox(isRefreshing = refreshing, onRefresh = onRefresh, modifier = modifier) {
                DashboardList(dashboard.value, onOpenMember)
            }
        }
    }
    ReportFullyDrawn()
}

@Composable
private fun DashboardList(d: Dashboard, onOpenMember: (Long) -> Unit) {
    val names = d.members.associate { it.member.id to it.member.name }
    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .testTag(HOME_CONTENT_TAG),
        contentPadding = PaddingValues(start = S.lg, end = S.lg, bottom = S.xl),
        verticalArrangement = Arrangement.spacedBy(S.xl),
    ) {
        item {
            Text(Format.longDate(d.date), style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        item {
            SectionCard(stringResource(R.string.home_doses)) {
                if (d.doses.isEmpty()) EmptyLine(stringResource(R.string.home_no_doses))
                d.doses.forEach { DoseLine(it, names[it.memberId], showTime = true) }
            }
        }
        if (d.prn.isNotEmpty()) {
            item {
                SectionCard(stringResource(R.string.home_prn)) { d.prn.forEach { DoseLine(it, names[it.memberId], showTime = false) } }
            }
        }
        if (d.dueReminders.isNotEmpty()) {
            item {
                SectionCard(stringResource(R.string.home_reminders)) {
                    d.dueReminders.forEach { r ->
                        InfoLine(r.title, detail = r.memberId?.let(names::get), value = Format.dateTime(r.remindAt))
                    }
                }
            }
        }
        if (d.appointments.isNotEmpty()) {
            item {
                SectionCard(stringResource(R.string.home_appointments)) {
                    d.appointments.forEach { a ->
                        InfoLine(
                            a.title,
                            detail = listOfNotNull(names[a.memberId], a.location).joinToString(" · "),
                            value = Format.dateTime(a.scheduledAt),
                            onClick = { onOpenMember(a.memberId) },
                        )
                    }
                }
            }
        }
        item {
            SectionCard(stringResource(R.string.home_family)) {
                if (d.members.isEmpty()) EmptyLine(stringResource(R.string.home_no_members))
                d.members.forEach { MemberLine(it, onOpenMember) }
            }
        }
        if (d.recentRecords.isNotEmpty()) {
            item {
                SectionCard(stringResource(R.string.home_recent_records)) {
                    d.recentRecords.forEach { r ->
                        InfoLine(
                            // The server's recordTitle rule: title, else diagnosis, else type.
                            r.title.ifBlank { r.diagnosis.ifBlank { Format.humanize(r.recordType) } },
                            detail = listOfNotNull(names[r.memberId], Format.humanize(r.recordType)).joinToString(" · "),
                            value = Format.date(r.recordDate),
                            onClick = { onOpenMember(r.memberId) },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun DoseLine(dose: Dose, memberName: String?, showTime: Boolean) {
    val title = listOfNotNull(dose.medicine, dose.dosage).joinToString(" ")
    val detail = listOfNotNull(memberName, if (showTime) Format.humanize(dose.slot) else null).joinToString(" · ")
    InfoLine(title, detail = detail, value = if (showTime) dose.time else null)
}

@Composable
private fun MemberLine(s: MemberSummary, onOpenMember: (Long) -> Unit) {
    val counts = listOf(
        pluralStringResource(R.plurals.home_conditions, s.activeConditions, s.activeConditions),
        pluralStringResource(R.plurals.home_medicines, s.activeMedications, s.activeMedications),
        pluralStringResource(R.plurals.home_allergies, s.allergies, s.allergies),
    ).joinToString(" · ")
    val abnormal = if (s.abnormalLabs > 0) pluralStringResource(R.plurals.home_abnormal_labs, s.abnormalLabs, s.abnormalLabs) else null
    InfoLine(
        s.member.name,
        detail = listOfNotNull(counts, abnormal).joinToString("\n"),
        value = Format.humanize(s.member.relationship),
        onClick = { onOpenMember(s.member.id) },
    )
}
