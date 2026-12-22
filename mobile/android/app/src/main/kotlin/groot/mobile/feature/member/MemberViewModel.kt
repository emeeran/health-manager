package groot.mobile.feature.member

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import groot.mobile.data.EmergencyCard
import groot.mobile.data.HealthApi
import groot.mobile.data.Session
import groot.mobile.data.SessionStore
import groot.mobile.data.TimelineItem
import groot.mobile.ui.Load
import groot.mobile.ui.load
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

data class MemberDetail(val card: EmergencyCard, val timeline: List<TimelineItem>)

class MemberViewModel(
    private val api: HealthApi,
    private val sessions: SessionStore,
    private val session: Session,
    private val memberId: Long,
) : ViewModel() {
    private val _detail = MutableStateFlow<Load<MemberDetail>>(Load.Loading)
    val detail: StateFlow<Load<MemberDetail>> = _detail.asStateFlow()

    init {
        refresh()
    }

    fun refresh() {
        _detail.value = Load.Loading
        viewModelScope.launch {
            _detail.value = load(sessions) {
                val card = async { api.emergency(session, memberId) }
                val timeline = async { api.timeline(session, memberId) }
                MemberDetail(card.await(), timeline.await())
            }
        }
    }

    companion object {
        fun factory(api: HealthApi, sessions: SessionStore, session: Session, memberId: Long): ViewModelProvider.Factory =
            viewModelFactory { initializer { MemberViewModel(api, sessions, session, memberId) } }
    }
}
