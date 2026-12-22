package groot.mobile.feature.home

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import groot.mobile.data.Dashboard
import groot.mobile.data.HealthApi
import groot.mobile.data.Session
import groot.mobile.data.SessionStore
import groot.mobile.ui.Load
import groot.mobile.ui.load
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

class HomeViewModel(
    private val api: HealthApi,
    private val sessions: SessionStore,
    private val session: Session,
) : ViewModel() {
    private val _dashboard = MutableStateFlow<Load<Dashboard>>(Load.Loading)
    val dashboard: StateFlow<Load<Dashboard>> = _dashboard.asStateFlow()

    private val _refreshing = MutableStateFlow(false)
    val refreshing: StateFlow<Boolean> = _refreshing.asStateFlow()

    init {
        refresh()
    }

    /** Reloads; keeps what's on screen until the new data arrives. */
    fun refresh() {
        if (_refreshing.value) return
        _refreshing.value = true
        viewModelScope.launch {
            val result = load(sessions) { api.dashboard(session) }
            if (result is Load.Ready || _dashboard.value !is Load.Ready) _dashboard.value = result
            _refreshing.value = false
        }
    }

    companion object {
        fun factory(api: HealthApi, sessions: SessionStore, session: Session): ViewModelProvider.Factory =
            viewModelFactory { initializer { HomeViewModel(api, sessions, session) } }
    }
}
