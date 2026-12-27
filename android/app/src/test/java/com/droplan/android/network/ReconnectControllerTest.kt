package com.droplan.android.network

import com.droplan.android.data.ConnectionState
import com.droplan.android.data.StoredPairing
import java.io.IOException
import javax.net.ssl.SSLPeerUnverifiedException
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReconnectControllerTest {
    private val samplePairing = StoredPairing(
        host = "192.168.1.5",
        port = 3443,
        fingerprintBase64Url = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        serverId = "mac-server-1",
        macName = "Studio Mac",
        deviceId = "dev-1",
        deviceToken = "secret-token"
    )

    @Test
    fun clearPolicyOnlyTriggersOnPinned401AndForgottenSocketEvent() {
        assertTrue(PairingClearPolicy.shouldClearOnHttpResult(ApiResult.Unauthorized(401)))
        assertFalse(PairingClearPolicy.shouldClearOnHttpResult(ApiResult.PinOrTlsMismatch(SSLPeerUnverifiedException("bad pin"))))
        assertFalse(PairingClearPolicy.shouldClearOnHttpResult(ApiResult.NetworkFailure(IOException("offline"))))
        assertFalse(PairingClearPolicy.shouldClearOnHttpResult(ApiResult.HttpError(500, "err")))

        assertTrue(PairingClearPolicy.shouldClearOnSocketEvent(SocketEvent.SessionExpired("forgotten")))
        assertFalse(PairingClearPolicy.shouldClearOnSocketEvent(SocketEvent.SessionExpired("disconnected")))
        assertFalse(PairingClearPolicy.shouldClearOnSocketEvent(SocketEvent.SessionExpired("other")))
        assertFalse(PairingClearPolicy.shouldClearOnSocketEvent(SocketEvent.ConnectError("pin", isPinOrTlsMismatch = true)))
        assertFalse(PairingClearPolicy.shouldClearOnSocketEvent(SocketEvent.Disconnected("transport close")))
    }

    @Test
    fun backsOffToLongIntervalsAndTransitionsToUnreachableOnlyAfterTenSeconds() = runTest {
        var now = 10_000L
        val controller = ReconnectController(nowMs = { now }) {
            ApiResult.NetworkFailure(IOException("unreachable"))
        }

        // First failures under 10s stay quietly in RECONNECTING
        val delays = mutableListOf<Long>()
        val states = mutableListOf<ConnectionState>()
        val stepTimes = listOf(0L, 1_000L, 3_000L, 7_000L, 10_000L, 25_000L, 55_000L, 115_000L, 235_000L)
        for (elapsed in stepTimes) {
            now = 10_000L + elapsed
            val outcome = controller.attemptReconnect(samplePairing) as ReconnectAttemptOutcome.RetryLater
            delays.add(outcome.nextDelayMs)
            states.add(outcome.state)
        }

        assertEquals(
            listOf(1_000L, 2_000L, 4_000L, 8_000L, 15_000L, 30_000L, 60_000L, 120_000L, 120_000L),
            delays
        )
        assertEquals(ConnectionState.RECONNECTING, states[0])
        assertEquals(ConnectionState.RECONNECTING, states[3]) // 7s < 10s
        assertEquals(ConnectionState.UNREACHABLE, states[4]) // 10s >= 10s

        // Foreground resume restarts the 10s timer & resets backoff to 1s
        now = 250_000L
        assertEquals(ConnectionState.RECONNECTING, controller.restartUnreachableTimer())
        assertEquals(1_000L, controller.currentBackoffDelayMs())
        now = 254_000L
        val afterForeground = controller.attemptReconnect(samplePairing) as ReconnectAttemptOutcome.RetryLater
        assertEquals(ConnectionState.RECONNECTING, afterForeground.state)
        now = 260_000L
        val afterTenMore = controller.attemptReconnect(samplePairing) as ReconnectAttemptOutcome.RetryLater
        assertEquals(ConnectionState.UNREACHABLE, afterTenMore.state)
    }

    @Test
    fun pinMismatchNeverClearsPairingAndDoesNotReturnClearedForgotten() = runTest {
        val controller = ReconnectController {
            ApiResult.PinOrTlsMismatch(SSLPeerUnverifiedException("SPKI mismatch"))
        }
        val outcome = controller.attemptReconnect(samplePairing)
        assertTrue(outcome is ReconnectAttemptOutcome.PinMismatch)
    }

    @Test
    fun switchesHostOnMatchingMdnsServerIdAndResetsBackoffOnOnline() = runTest {
        val controller = ReconnectController { candidate ->
            if (candidate.host == "192.168.1.42" && candidate.port == 3444) {
                ApiResult.Success(Unit)
            } else {
                ApiResult.NetworkFailure(IOException("old IP"))
            }
        }

        // First failure bumps backoff
        assertTrue(controller.attemptReconnect(samplePairing) is ReconnectAttemptOutcome.RetryLater)

        // Wrong serverId must be ignored
        assertFalse(
            controller.onMdnsDiscovered(
                samplePairing,
                DiscoveredDropLanServer("192.168.1.99", 3443, "other-server")
            )
        )

        // Matching serverId relocates host/port and connects cleanly
        assertTrue(
            controller.onMdnsDiscovered(
                samplePairing,
                DiscoveredDropLanServer("192.168.1.42", 3444, "mac-server-1")
            )
        )
        val online = controller.attemptReconnect(samplePairing) as ReconnectAttemptOutcome.Online
        assertEquals("192.168.1.42", online.updatedPairing.host)
        assertEquals(3444, online.updatedPairing.port)
        assertEquals(1_000L, controller.currentBackoffDelayMs())
    }
}
