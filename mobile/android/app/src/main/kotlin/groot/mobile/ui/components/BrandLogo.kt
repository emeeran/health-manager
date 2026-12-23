package groot.mobile.ui.components

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.res.painterResource
import groot.kit.theme.S
import groot.mobile.R

/**
 * The app logo in its own colors (the artwork of web/public/favicon.svg). Decorative: it always sits next to
 * the app's name or a screen title. [size] defaults to the About-screen size.
 */
@Composable
fun BrandLogo(modifier: Modifier = Modifier, size: Dp = S.appIcon) {
    Image(painterResource(R.drawable.ic_logo), contentDescription = null, modifier = modifier.size(size))
}
