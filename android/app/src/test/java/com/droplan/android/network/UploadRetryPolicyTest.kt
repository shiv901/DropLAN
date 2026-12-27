package com.droplan.android.network

import java.io.IOException
import javax.net.ssl.SSLPeerUnverifiedException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class UploadRetryPolicyTest {
    @Test
    fun offlineNetworkFailuresPauseWithoutBurningRetriesUntilTenMinuteLimit() {
        var now = 10_000L
        val coordinator = UploadRetryCoordinator(nowMs = { now })

        // Multiple offline drops stay WaitForConnection and do NOT burn online attempts
        repeat(20) {
            now += 20_000L
            val decision = coordinator.evaluateFailure(
                ApiResult.NetworkFailure(IOException("wifi lost")),
                isSocketOnline = false
            )
            assertTrue(decision is UploadFailureDecision.WaitForConnection)
        }

        // First offline failure occurs at t = 30_000L; at 9m59s elapsed (30_000 + 599_000) -> still WaitForConnection
        now = 30_000L + UploadRetryCoordinator.MAX_OFFLINE_WAIT_MS - 1_000L
        assertTrue(
            coordinator.evaluateFailure(
                ApiResult.NetworkFailure(IOException("still offline")),
                isSocketOnline = false
            ) is UploadFailureDecision.WaitForConnection
        )

        // At >= 10m elapsed (30_000 + 600_000) -> FailTerminal
        now = 30_000L + UploadRetryCoordinator.MAX_OFFLINE_WAIT_MS
        assertTrue(
            coordinator.evaluateFailure(
                ApiResult.NetworkFailure(IOException("still offline")),
                isSocketOnline = false
            ) is UploadFailureDecision.FailTerminal
        )
    }

    @Test
    fun reconnectClearsWaitTimerAndOnlineTransientRetriesRespectBudget() {
        var now = 1_000L
        val coordinator = UploadRetryCoordinator(nowMs = { now })

        assertTrue(
            coordinator.evaluateFailure(
                ApiResult.NetworkFailure(IOException("drop")),
                isSocketOnline = false
            ) is UploadFailureDecision.WaitForConnection
        )
        now += 300_000L
        coordinator.onConnectionRestored()
        assertEquals(0L, coordinator.currentWaitingElapsedMs())

        val delays = mutableListOf<Long>()
        repeat(UploadRetryCoordinator.MAX_ONLINE_RETRY_ATTEMPTS) {
            val d = coordinator.evaluateFailure(
                ApiResult.HttpError(503, "busy"),
                isSocketOnline = true
            )
            assertTrue(d is UploadFailureDecision.RetryWithBackoff)
            delays.add((d as UploadFailureDecision.RetryWithBackoff).delayMs)
        }
        assertEquals(listOf(1_000L, 2_000L, 4_000L, 8_000L, 15_000L), delays)

        val exhausted = coordinator.evaluateFailure(
            ApiResult.HttpError(503, "still busy"),
            isSocketOnline = true
        )
        assertTrue(exhausted is UploadFailureDecision.FailTerminal)
    }

    @Test
    fun unauthorizedPinMismatchAndDiskFullNeverRetry() {
        val coordinator = UploadRetryCoordinator()
        assertTrue(
            coordinator.evaluateFailure(ApiResult.Unauthorized(401), true)
                is UploadFailureDecision.ClearPairingUnauthorized
        )
        assertTrue(
            coordinator.evaluateFailure(
                ApiResult.PinOrTlsMismatch(SSLPeerUnverifiedException("pin")),
                true
            ) is UploadFailureDecision.PinMismatch
        )
        assertTrue(
            coordinator.evaluateFailure(ApiResult.HttpError(507, "Disk full"), true)
                is UploadFailureDecision.FailTerminal
        )
        assertTrue(
            coordinator.evaluateFailure(ApiResult.HttpError(413, "Too big"), true)
                is UploadFailureDecision.FailTerminal
        )
    }
}
