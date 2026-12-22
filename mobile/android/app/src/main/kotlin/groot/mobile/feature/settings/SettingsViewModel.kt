package groot.mobile.feature.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import groot.kit.theme.ThemeMode
import groot.kit.theme.ThemeModeStore
import groot.mobile.data.ApiException
import groot.mobile.data.HealthApi
import groot.mobile.data.Session
import groot.mobile.data.SessionStore
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

class SettingsViewModel(
    private val themeModeStore: ThemeModeStore,
    private val sessions: SessionStore,
    private val api: HealthApi,
) : ViewModel() {
    val themeMode: StateFlow<ThemeMode> = themeModeStore.themeMode
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), ThemeMode.System)

    val session: StateFlow<Session?> = sessions.session
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)

    fun setThemeMode(mode: ThemeMode) {
        viewModelScope.launch { themeModeStore.setThemeMode(mode) }
    }

    /** Ends the session on the server too; signs out here even when the server can't be reached. */
    fun signOut() {
        viewModelScope.launch {
            sessions.current()?.let { s ->
                try {
                    api.logout(s)
                } catch (_: ApiException) {
                    // Signed out locally either way; the token expires on its own.
                }
            }
            sessions.signOut()
        }
    }

    /** "Reset all data": forgets the server and session, theme back to System. */
    fun resetAll() {
        viewModelScope.launch {
            sessions.clear()
            themeModeStore.setThemeMode(ThemeMode.System)
        }
    }

    companion object {
        fun factory(themeModeStore: ThemeModeStore, sessions: SessionStore, api: HealthApi): ViewModelProvider.Factory =
            viewModelFactory { initializer { SettingsViewModel(themeModeStore, sessions, api) } }
    }
}
