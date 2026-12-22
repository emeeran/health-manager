package groot.mobile.ui

import groot.mobile.data.ApiException
import groot.mobile.data.SessionStore

/** A screen's data: loading, loaded, or failed with a message to show. */
sealed interface Load<out T> {
    data object Loading : Load<Nothing>

    data class Ready<T>(val value: T) : Load<T>

    data class Failed(val message: String) : Load<Nothing>
}

/**
 * Runs [block] and turns its outcome into a [Load]. An expired or revoked session (401)
 * signs out, which sends the app back to the login screen.
 */
suspend fun <T> load(sessions: SessionStore, block: suspend () -> T): Load<T> = try {
    Load.Ready(block())
} catch (e: ApiException) {
    if (e.unauthorized) sessions.signOut()
    Load.Failed(e.message ?: "Something went wrong")
}
