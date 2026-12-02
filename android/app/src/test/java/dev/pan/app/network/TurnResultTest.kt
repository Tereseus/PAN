package dev.pan.app.network

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TurnResultTest {
    @Test fun theHubsAnswerIsUsed() = assertEquals(TurnResult.Kind.DONE, TurnResult.kind(200, "done"))
    @Test fun stillRunningIsAskedAgain() = assertEquals(TurnResult.Kind.RUNNING, TurnResult.kind(200, "running"))
    @Test fun aTurnTheHubNeverHadStops() = assertEquals(TurnResult.Kind.STOP, TurnResult.kind(404, "unknown"))
    // An older hub without the route answers 404, or a page that is not JSON: never wait on it.
    @Test fun anOlderHubStops() {
        assertEquals(TurnResult.Kind.STOP, TurnResult.kind(404, null))
        assertEquals(TurnResult.Kind.STOP, TurnResult.kind(200, null))
        assertEquals(TurnResult.Kind.STOP, TurnResult.kind(200, ""))
    }
    @Test fun refusedStops() {
        assertEquals(TurnResult.Kind.STOP, TurnResult.kind(401, null))
        assertEquals(TurnResult.Kind.STOP, TurnResult.kind(403, null))
    }
    // A Craft swap or the Carrier between Crafts answers 502 for a moment.
    @Test fun aHubBetweenItsCodeIsAskedAgain() = assertEquals(TurnResult.Kind.RETRY, TurnResult.kind(502, null))
    // The hub sends something at least every 5 s; the stall limit must leave room for two missed ones,
    // and stall plus the wait for the answer must stay inside the old 30 s.
    @Test fun theStallLimitFitsTheHubsKeepalive() {
        assertTrue(PanServerClient.STALL_MS >= 2 * 5_000L)
        assertTrue(PanServerClient.STALL_MS + PanServerClient.RESULT_WAIT_MS <= 32_000L)
    }
}
