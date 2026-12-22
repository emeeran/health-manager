package groot.mobile.feature.member

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import groot.kit.theme.S
import groot.mobile.R
import groot.mobile.ui.Format
import groot.mobile.ui.Load
import groot.mobile.ui.components.EmptyLine
import groot.mobile.ui.components.ErrorPane
import groot.mobile.ui.components.GrootTopBar
import groot.mobile.ui.components.InfoLine
import groot.mobile.ui.components.LoadingPane
import groot.mobile.ui.components.SectionCard

const val MEMBER_CONTENT_TAG = "member_content"

/** How many history entries the phone shows; the web app has the rest. */
private const val TIMELINE_LIMIT = 30

@Composable
fun MemberRoute(viewModel: MemberViewModel, onNavigateUp: () -> Unit) {
    val detail by viewModel.detail.collectAsStateWithLifecycle()
    MemberScreen(detail = detail, onRetry = viewModel::refresh, onNavigateUp = onNavigateUp)
}

/** A member's emergency card (allergies, conditions, medicines, care team) and recent history. */
@Composable
fun MemberScreen(detail: Load<MemberDetail>, onRetry: () -> Unit, onNavigateUp: () -> Unit) {
    val title = (detail as? Load.Ready)?.value?.card?.member?.name.orEmpty()
    Scaffold(
        topBar = { GrootTopBar(title = title, onNavigateUp = onNavigateUp) },
        containerColor = MaterialTheme.colorScheme.background,
    ) { innerPadding ->
        val modifier = Modifier
            .fillMaxSize()
            .padding(innerPadding)
        when (detail) {
            Load.Loading -> LoadingPane(modifier)
            is Load.Failed -> ErrorPane(detail.message, onRetry, modifier)
            is Load.Ready -> MemberList(detail.value, modifier)
        }
    }
}

@Composable
private fun MemberList(detail: MemberDetail, modifier: Modifier) {
    val card = detail.card
    val m = card.member
    val age = Format.age(m.birthDate)?.let { stringResource(R.string.member_age, it) }
    val blood = m.bloodGroup?.let { stringResource(R.string.member_blood_group, it) }
    val none = stringResource(R.string.none)
    LazyColumn(
        modifier = modifier.testTag(MEMBER_CONTENT_TAG),
        contentPadding = PaddingValues(start = S.lg, end = S.lg, bottom = S.xl),
        verticalArrangement = Arrangement.spacedBy(S.xl),
    ) {
        item {
            Text(
                listOfNotNull(Format.humanize(m.relationship), age, m.sex?.let(Format::humanize), blood, m.phone).joinToString(" · "),
                style = MaterialTheme.typography.titleMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (m.emergencyContactName != null || m.emergencyContactPhone != null) {
            item {
                SectionCard(stringResource(R.string.member_emergency_contact)) {
                    InfoLine(m.emergencyContactName ?: m.emergencyContactPhone.orEmpty(), value = m.emergencyContactPhone.takeIf { m.emergencyContactName != null })
                }
            }
        }
        item {
            SectionCard(stringResource(R.string.member_allergies)) {
                if (card.allergies.isEmpty()) EmptyLine(stringResource(R.string.member_no_allergies))
                card.allergies.forEach {
                    InfoLine(
                        it.substance,
                        detail = it.reaction,
                        value = it.severity?.let(Format::humanize),
                        titleColor = MaterialTheme.colorScheme.error,
                    )
                }
            }
        }
        item {
            SectionCard(stringResource(R.string.member_conditions)) {
                if (card.conditions.isEmpty()) EmptyLine(none)
                card.conditions.forEach { InfoLine(it.name, value = Format.humanize(it.status)) }
            }
        }
        item {
            SectionCard(stringResource(R.string.member_medications)) {
                if (card.medications.isEmpty()) EmptyLine(none)
                card.medications.forEach { InfoLine(listOfNotNull(it.medicine, it.dosage).joinToString(" "), detail = it.timing) }
            }
        }
        if (card.careTeam.isNotEmpty()) {
            item {
                SectionCard(stringResource(R.string.member_care_team)) {
                    card.careTeam.forEach {
                        InfoLine(
                            it.name,
                            detail = listOfNotNull(it.specialty, it.uhid?.let { u -> stringResource(R.string.member_uhid, u) }).joinToString(" · "),
                            value = it.phone,
                        )
                    }
                }
            }
        }
        item {
            SectionCard(stringResource(R.string.member_timeline)) {
                if (detail.timeline.isEmpty()) EmptyLine(none)
                detail.timeline.take(TIMELINE_LIMIT).forEach {
                    InfoLine(it.title, detail = Format.humanize(it.kind), value = Format.date(it.date))
                }
            }
        }
    }
}
