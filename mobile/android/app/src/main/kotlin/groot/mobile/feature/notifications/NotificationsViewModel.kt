package groot.mobile.feature.notifications

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import groot.mobile.data.HealthApi
import groot.mobile.data.Notice
import groot.mobile.data.Session
import groot.mobile.data.SessionStore
import groot.mobile.ui.Load
import groot.mobile.ui.load
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

class NotificationsViewModel(
    private val api: HealthApi,
    private val sessions: SessionStore,
    private val session: Session,
) : ViewModel() {
    private val _notices = MutableStateFlow<Load<List<Notice>>>(Load.Loading)
    val notices: StateFlow<Load<List<Notice>>> = _notices.asStateFlow()

    init {
        refresh()
    }

    fun refresh() {
        viewModelScope.launch { _notices.value = load(sessions) { api.notifications(session) } }
    }

    fun markRead(id: Long) = update({ api.markRead(session, id) }) { if (it.id == id) it.copy(read = true) else it }

    fun markAllRead() = update({ api.markAllRead(session) }) { it.copy(read = true) }

    /** Calls the server, then applies [change] to the list on screen; a failure shows on the screen. */
    private fun update(call: suspend () -> Unit, change: (Notice) -> Notice) {
        viewModelScope.launch {
            when (val result = load(sessions) { call() }) {
                is Load.Ready -> (_notices.value as? Load.Ready)?.let { _notices.value = Load.Ready(it.value.map(change)) }
                is Load.Failed -> _notices.value = result
                Load.Loading -> Unit
            }
        }
    }

    companion object {
        fun factory(api: HealthApi, sessions: SessionStore, session: Session): ViewModelProvider.Factory =
            viewModelFactory { initializer { NotificationsViewModel(api, sessions, session) } }
    }
}
