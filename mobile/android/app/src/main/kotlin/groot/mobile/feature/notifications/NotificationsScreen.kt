package groot.mobile.feature.notifications

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import groot.kit.theme.S
import groot.mobile.R
import groot.mobile.data.Notice
import groot.mobile.ui.Format
import groot.mobile.ui.Load
import groot.mobile.ui.components.EmptyLine
import groot.mobile.ui.components.ErrorPane
import groot.mobile.ui.components.GrootTopBar
import groot.mobile.ui.components.InfoLine
import groot.mobile.ui.components.LoadingPane
import groot.mobile.ui.components.SectionCard

@Composable
fun NotificationsRoute(viewModel: NotificationsViewModel, onNavigateUp: () -> Unit) {
    val notices by viewModel.notices.collectAsStateWithLifecycle()
    NotificationsScreen(
        notices = notices,
        onRetry = viewModel::refresh,
        onMarkRead = viewModel::markRead,
        onMarkAllRead = viewModel::markAllRead,
        onNavigateUp = onNavigateUp,
    )
}

@Composable
fun NotificationsScreen(
    notices: Load<List<Notice>>,
    onRetry: () -> Unit,
    onMarkRead: (Long) -> Unit,
    onMarkAllRead: () -> Unit,
    onNavigateUp: () -> Unit,
) {
    val anyUnread = (notices as? Load.Ready)?.value?.any { !it.read } == true
    Scaffold(
        topBar = {
            GrootTopBar(
                title = stringResource(R.string.notifications_title),
                onNavigateUp = onNavigateUp,
                actions = {
                    if (anyUnread) {
                        IconButton(onClick = onMarkAllRead) {
                            Icon(painterResource(R.drawable.ic_done_all), contentDescription = stringResource(R.string.notifications_mark_all))
                        }
                    }
                },
            )
        },
        containerColor = MaterialTheme.colorScheme.background,
    ) { innerPadding ->
        val modifier = Modifier
            .fillMaxSize()
            .padding(innerPadding)
        when (notices) {
            Load.Loading -> LoadingPane(modifier)
            is Load.Failed -> ErrorPane(notices.message, onRetry, modifier)
            is Load.Ready -> LazyColumn(
                modifier = modifier,
                contentPadding = PaddingValues(start = S.lg, end = S.lg, bottom = S.xl),
                verticalArrangement = Arrangement.spacedBy(S.md),
            ) {
                if (notices.value.isEmpty()) {
                    item { SectionCard(stringResource(R.string.notifications_title)) { EmptyLine(stringResource(R.string.notifications_empty)) } }
                }
                items(notices.value, key = { it.id }) { n -> NoticeCard(n, onMarkRead) }
            }
        }
    }
}

@Composable
private fun NoticeCard(n: Notice, onMarkRead: (Long) -> Unit) {
    val heading = if (n.read) Format.dateTime(n.createdAt) else "${stringResource(R.string.unread)} · ${Format.dateTime(n.createdAt)}"
    SectionCard(heading) {
        InfoLine(
            n.title,
            detail = n.body,
            titleColor = if (n.read) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.primary,
            onClick = if (n.read) null else ({ onMarkRead(n.id) }),
        )
    }
}
