package groot.mobile.feature.login

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import groot.mobile.data.ApiException
import groot.mobile.data.HealthApi
import groot.mobile.data.SessionStore
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class LoginState(
    val server: String = "",
    val email: String = "",
    val password: String = "",
    val busy: Boolean = false,
    /** Submitted with an empty field. */
    val missingFields: Boolean = false,
    /** The server's message. */
    val error: String? = null,
)

class LoginViewModel(private val api: HealthApi, private val sessions: SessionStore) : ViewModel() {
    private val _state = MutableStateFlow(LoginState())
    val state: StateFlow<LoginState> = _state.asStateFlow()

    init {
        viewModelScope.launch {
            val last = sessions.lastServer.first()
            if (last != null) _state.update { if (it.server.isEmpty()) it.copy(server = last) else it }
        }
    }

    fun setServer(value: String) = _state.update { it.copy(server = value, missingFields = false, error = null) }

    fun setEmail(value: String) = _state.update { it.copy(email = value, missingFields = false, error = null) }

    fun setPassword(value: String) = _state.update { it.copy(password = value, missingFields = false, error = null) }

    fun submit() {
        val s = _state.value
        if (s.busy) return
        if (s.server.isBlank() || s.email.isBlank() || s.password.isEmpty()) {
            _state.update { it.copy(missingFields = true, error = null) }
            return
        }
        _state.update { it.copy(busy = true, missingFields = false, error = null) }
        viewModelScope.launch {
            try {
                sessions.save(api.login(s.server, s.email, s.password))
                _state.update { it.copy(busy = false, password = "") }
            } catch (e: ApiException) {
                _state.update { it.copy(busy = false, error = e.message) }
            }
        }
    }

    companion object {
        fun factory(api: HealthApi, sessions: SessionStore): ViewModelProvider.Factory =
            viewModelFactory { initializer { LoginViewModel(api, sessions) } }
    }
}
