package ai.littlepress.sdk.aegis

import org.junit.Assert.assertEquals
import org.junit.Test

class AegisRequestHistoryTest {
    @Test fun moreThan4096ControlNotificationsDoNotExhaustExecutableHistory() {
        val history = AegisRequestHistory()
        repeat(5000) { index ->
            assertEquals(AegisRequestHistory.Decision.CONTROL, history.accept("first_frame", "frame-$index", false))
        }
        assertEquals(AegisRequestHistory.Decision.CONTROL, history.accept("ready", "ready", false))
        assertEquals(AegisRequestHistory.Decision.EXECUTE, history.accept("invoke", "action", false))
    }

    @Test fun executableIdsShareOneBoundAcrossKinds() {
        val history = AegisRequestHistory()
        assertEquals(AegisRequestHistory.Decision.EXECUTE, history.accept("set_output", "shared", false))
        assertEquals(AegisRequestHistory.Decision.CONFLICT, history.accept("invoke", "shared", false))
        history.clear()
        repeat(4096) { index ->
            assertEquals(AegisRequestHistory.Decision.EXECUTE, history.accept("set_output", "request-$index", false))
        }
        assertEquals(AegisRequestHistory.Decision.CONFLICT, history.accept("client_effect", "request-0", false))
        assertEquals(AegisRequestHistory.Decision.CONFLICT, history.accept("invoke", "next", false))
        history.clear()
        assertEquals(AegisRequestHistory.Decision.EXECUTE, history.accept("invoke", "next", false))
    }

    @Test fun pausedNewRequestIsRejectedAndCannotExecuteAfterResume() {
        val history = AegisRequestHistory()
        assertEquals(AegisRequestHistory.Decision.SUSPENDED, history.accept("invoke", "new", true))
        assertEquals(AegisRequestHistory.Decision.CONFLICT, history.accept("set_output", "new", false))
        assertEquals(AegisRequestHistory.Decision.EXECUTE, history.accept("invoke", "submitted", false))
    }
}
