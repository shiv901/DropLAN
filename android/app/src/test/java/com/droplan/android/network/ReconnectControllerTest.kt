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
        assertFalse(PairingClearPolicy.shouldClearOnSocketEvent(SocketEvent.SessionExpired("other")))
        assertFalse(PairingClearPolicy.shouldClearOnSocketEvent(SocketEvent.ConnectError("pin", isPinOrTlsMismatch = true)))
        assertFalse(PairingClearPolicy.shouldClearOnSocketEvent(SocketEvent.Disconnected("transport close")))
    }

    @Test
    fun backsOffExponentiallyAndTransitionsToUnreachableAfterThreshold() = runTest {
        val controller = ReconnectController { ApiResult.NetworkFailure(IOException("unreachable")) }

        val outcomes = (1..5).map { controller.attemptReconnect(samplePairing) }
        val delays = outcomes.map { (it as ReconnectAttemptOutcome.RetryLater).nextDelayMs }
        val states = outcomes.map { (it as ReconnectAttemptOutcome.RetryLater).state }

        assertEquals(listOf(1_000L, 2_000L, 4_000L, 8_000L, 15_000L), delays)
        assertEquals(ConnectionState.RECONNECTING, states[0])
        assertEquals(ConnectionState.RECONNECTING, states[1])
        assertEquals(ConnectionState.UNREACHABLE, states[2])
        assertEquals(ConnectionState.UNREACHABLE, states[4])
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
