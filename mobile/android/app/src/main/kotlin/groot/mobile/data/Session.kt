package groot.mobile.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

/** A signed-in account on a Health Manager server. */
data class Session(
    val serverUrl: String,
    val token: String,
    val email: String,
    val name: String?,
)

private val Context.sessionDataStore: DataStore<Preferences> by preferencesDataStore(name = "session")

/** Keeps the session token, so the app opens signed in. Cleared by sign-out and "Reset all data". */
class SessionStore(private val dataStore: DataStore<Preferences>) {
    val session: Flow<Session?> = dataStore.data
        .map { prefs ->
            val server = prefs[SERVER]
            val token = prefs[TOKEN]
            if (server == null || token == null) {
                null
            } else {
                Session(server, token, prefs[EMAIL].orEmpty(), prefs[NAME])
            }
        }
        .distinctUntilChanged()

    /** The server last signed in to, kept after sign-out to prefill the login form. */
    val lastServer: Flow<String?> = dataStore.data.map { it[SERVER] }.distinctUntilChanged()

    suspend fun current(): Session? = session.first()

    suspend fun save(session: Session) {
        dataStore.edit {
            it[SERVER] = session.serverUrl
            it[TOKEN] = session.token
            it[EMAIL] = session.email
            if (session.name == null) it.remove(NAME) else it[NAME] = session.name
        }
    }

    /** Signs out but remembers the server. */
    suspend fun signOut() {
        dataStore.edit {
            it.remove(TOKEN)
            it.remove(NAME)
        }
    }

    suspend fun clear() {
        dataStore.edit { it.clear() }
    }

    companion object {
        private val SERVER = stringPreferencesKey("server_url")
        private val TOKEN = stringPreferencesKey("token")
        private val EMAIL = stringPreferencesKey("email")
        private val NAME = stringPreferencesKey("name")

        fun create(context: Context) = SessionStore(context.applicationContext.sessionDataStore)
    }
}
