package groot.mobile.ui.components

import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.sp
import groot.kit.theme.S
import groot.mobile.R

/**
 * One-row title bar: back button (when [onNavigateUp] is set), title and [actions] share a single line, so no
 * screen opens with an empty band above its title. Top-level screens get a larger title; [showLogo] puts the
 * brand logo before it, as the web app's sidebar does.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun GrootTopBar(
    title: String,
    onNavigateUp: (() -> Unit)? = null,
    actions: @Composable () -> Unit = {},
    showLogo: Boolean = false,
) {
    TopAppBar(
        title = {
            Text(
                title,
                style = if (onNavigateUp == null) MaterialTheme.typography.headlineSmall else MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
                letterSpacing = (-0.5).sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        },
        navigationIcon = {
            if (showLogo && onNavigateUp == null) {
                BrandLogo(Modifier.padding(start = S.lg, end = S.xs), size = S.xxl)
            } else if (onNavigateUp != null) {
                IconButton(onClick = onNavigateUp) {
                    Icon(
                        painter = painterResource(R.drawable.ic_arrow_back),
                        contentDescription = stringResource(R.string.navigate_up),
                    )
                }
            }
        },
        actions = { actions() },
        colors = TopAppBarDefaults.topAppBarColors(
            containerColor = MaterialTheme.colorScheme.background,
            scrolledContainerColor = MaterialTheme.colorScheme.background,
        ),
    )
}
