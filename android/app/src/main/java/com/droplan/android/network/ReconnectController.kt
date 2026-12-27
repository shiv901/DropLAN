package com.droplan.android.network

import com.droplan.android.data.ConnectionState
import com.droplan.android.data.StoredPairing

/**
 * Pure policy helpers and reconnect coordinator so reconnect behavior,
 * IP-change recovery via mDNS, 10s unreachable timing, long-interval backoff,
 * and strict pairing-clear rules can be unit tested.
 */
object PairingClearPolicy {
    fun shouldClearOnHttpResult(result: ApiResult<*>): Boolean {
        return result is ApiResult.Unauthorized
    }

    fun shouldClearOnSocketEvent(event: SocketEvent): Boolean {
        return event is SocketEvent.SessionExpired && event.reason == "forgotten"
    }
}

sealed interface ReconnectAttemptOutcome {
    data class Online(val updatedPairing: StoredPairing) : ReconnectAttemptOutcome
    data object ClearedForgotten : ReconnectAttemptOutcome
    data class PinMismatch(val message: String) : ReconnectAttemptOutcome
    data class RetryLater(val nextDelayMs: Long, val state: ConnectionState) : ReconnectAttemptOutcome
}

class ReconnectController(
    private val nowMs: () -> Long = { System.currentTimeMillis() },
    private val probeEndpoint: suspend (pairing: StoredPairing) -> ApiResult<Unit>
) {
    private var consecutiveFailures = 0
    private var reconnectingSinceMs: Long? = null
    private var candidateHostPort: Pair<String, Int>? = null

    fun resetBackoff() {
        consecutiveFailures = 0
        reconnectingSinceMs = null
    }

    fun onNetworkChangedResetBackoff() {
        consecutiveFailures = 0
    }

    fun markDropped() {
        if (reconnectingSinceMs == null) {
            reconnectingSinceMs = nowMs()
        }
    }

    /**
     * Restart the 10-second "Can't reach Mac" timer (e.g., when returning to foreground)
     * and reset backoff to try briskly again.
     */
    fun restartUnreachableTimer(): ConnectionState {
        reconnectingSinceMs = nowMs()
        consecutiveFailures = 0
        return ConnectionState.RECONNECTING
    }

    fun onMdnsDiscovered(
        current: StoredPairing,
        discovered: DiscoveredDropLanServer
    ): Boolean {
        if (discovered.serverId != current.serverId) return false
        if (discovered.host == current.host && discovered.httpsPort == current.port) {
            return false
        }
        candidateHostPort = discovered.host to discovered.httpsPort
        return true
    }

    fun currentBackoffDelayMs(): Long {
        val idx = consecutiveFailures.coerceAtMost(BACKOFF_STEPS_MS.lastIndex)
        return BACKOFF_STEPS_MS[idx]
    }

    private fun currentFailureState(): ConnectionState {
        val since = reconnectingSinceMs ?: nowMs().also { reconnectingSinceMs = it }
        return if (nowMs() - since >= UNREACHABLE_AFTER_MS) {
            ConnectionState.UNREACHABLE
        } else {
            ConnectionState.RECONNECTING
        }
    }

    suspend fun attemptReconnect(current: StoredPairing): ReconnectAttemptOutcome {
        markDropped()
        val candidate = candidateHostPort
        if (candidate != null) {
            val relocated = current.copy(host = candidate.first, port = candidate.second)
            when (val res = probeEndpoint(relocated)) {
                is ApiResult.Success -> {
                    candidateHostPort = null
                    resetBackoff()
                    return ReconnectAttemptOutcome.Online(relocated)
                }
                is ApiResult.Unauthorized -> {
                    return ReconnectAttemptOutcome.ClearedForgotten
                }
                is ApiResult.PinOrTlsMismatch -> {
                    consecutiveFailures++
                    return ReconnectAttemptOutcome.PinMismatch(
                        res.cause.message ?: "Mac identity certificate did not match pairing fingerprint"
                    )
                }
                is ApiResult.HttpError, is ApiResult.NetworkFailure -> {
                    // Fall through and try existing stored host:port too
                }
            }
        }

        return when (val res = probeEndpoint(current)) {
            is ApiResult.Success -> {
                resetBackoff()
                ReconnectAttemptOutcome.Online(current)
            }
            is ApiResult.Unauthorized -> {
                ReconnectAttemptOutcome.ClearedForgotten
            }
            is ApiResult.PinOrTlsMismatch -> {
                consecutiveFailures++
                ReconnectAttemptOutcome.PinMismatch(
                    res.cause.message ?: "Mac identity certificate did not match pairing fingerprint"
                )
            }
            is ApiResult.HttpError, is ApiResult.NetworkFailure -> {
                val delayMs = currentBackoffDelayMs()
                consecutiveFailures++
                ReconnectAttemptOutcome.RetryLater(delayMs, currentFailureState())
            }
        }
    }

    companion object {
        val BACKOFF_STEPS_MS = longArrayOf(
            1_000L,
            2_000L,
            4_000L,
            8_000L,
            15_000L,
            30_000L,
            60_000L,
            120_000L
        )
        const val UNREACHABLE_AFTER_MS = 10_000L
    }
}
