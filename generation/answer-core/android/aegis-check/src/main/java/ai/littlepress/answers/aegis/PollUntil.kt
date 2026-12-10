package ai.littlepress.answers.aegis

import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Asks [probe] every [everyMillis] until it says yes, for at most [limitMillis] in all. The limit
 * covers each probe too, so one that never answers (a WebView callback that never fires) gives up
 * on time as long as it can be cancelled.
 */
internal suspend fun pollUntil(limitMillis: Long, everyMillis: Long, probe: suspend () -> Boolean): Boolean =
    withTimeoutOrNull(limitMillis) {
        while (!probe()) delay(everyMillis)
        true
    } ?: false
