package com.droplan.android.network

sealed interface UploadFailureDecision {
    /** Pause upload cleanly while offline without consuming online retry attempts; resume on reconnect. */
    data object WaitForConnection : UploadFailureDecision
    /** Retry transiently with backoff delay while Mac/network is reachable. */
    data class RetryWithBackoff(val delayMs: Long) : UploadFailureDecision
    /** Permanent or exhausted failure; user can manually retry. */
    data class FailTerminal(val message: String) : UploadFailureDecision
    /** Pairing was revoked (401); clear pairing. */
    data object ClearPairingUnauthorized : UploadFailureDecision
    /** SPKI pin/TLS failure; surface security warning and pause/fail safely. */
    data class PinMismatch(val message: String) : UploadFailureDecision
}

/**
 * Coordinates automatic upload retries and offline "Waiting for connection" pauses:
 * - While offline / `NetworkFailure`, uploads pause without burning retry budget and expire after 10 min.
 * - Transient online HTTP errors retry with bounded backoff up to `MAX_ONLINE_RETRY_ATTEMPTS`.
 */
class UploadRetryCoordinator(
    private val nowMs: () -> Long = { System.currentTimeMillis() }
) {
    private var onlineFailureCount = 0
    private var waitingSinceMs: Long? = null

    fun currentWaitingElapsedMs(): Long {
        val started = waitingSinceMs ?: return 0L
        return maxOf(0L, nowMs() - started)
    }

    fun isWaitExpired(): Boolean {
        val started = waitingSinceMs ?: return false
        return nowMs() - started >= MAX_OFFLINE_WAIT_MS
    }

    fun onConnectionRestored() {
        waitingSinceMs = null
    }

    fun onChunkProgressResetOnlineRetries() {
        onlineFailureCount = 0
        waitingSinceMs = null
    }

    fun evaluateFailure(result: ApiResult<*>, isSocketOnline: Boolean): UploadFailureDecision {
        return when (result) {
            is ApiResult.Unauthorized -> UploadFailureDecision.ClearPairingUnauthorized
            is ApiResult.PinOrTlsMismatch -> UploadFailureDecision.PinMismatch(
                result.cause.message ?: "Certificate mismatch"
            )
            is ApiResult.NetworkFailure -> evaluateOfflineWait(
                fallbackTimeoutMessage = "Timed out waiting for connection"
            )
            is ApiResult.HttpError -> {
                if (!isSocketOnline && isTransientCode(result.code)) {
                    return evaluateOfflineWait("Timed out waiting for connection")
                }
                if (!isRetryableHttpError(result)) {
                    return UploadFailureDecision.FailTerminal(result.message)
                }
                val idx = onlineFailureCount
                if (idx >= MAX_ONLINE_RETRY_ATTEMPTS) {
                    return UploadFailureDecision.FailTerminal(result.message)
                }
                onlineFailureCount++
                val delayMs = ONLINE_BACKOFF_MS[idx.coerceAtMost(ONLINE_BACKOFF_MS.lastIndex)]
                UploadFailureDecision.RetryWithBackoff(delayMs)
            }
            is ApiResult.Success -> UploadFailureDecision.FailTerminal("Unexpected state")
        }
    }

    private fun evaluateOfflineWait(fallbackTimeoutMessage: String): UploadFailureDecision {
        val now = nowMs()
        val started = waitingSinceMs ?: now.also { waitingSinceMs = it }
        if (now - started >= MAX_OFFLINE_WAIT_MS) {
            return UploadFailureDecision.FailTerminal(fallbackTimeoutMessage)
        }
        return UploadFailureDecision.WaitForConnection
    }

    private fun isTransientCode(code: Int): Boolean = code == 408 || code == 429 || code in 500..599

    private fun isRetryableHttpError(err: ApiResult.HttpError): Boolean {
        if (err.code == 507 || err.code == 413 || err.code == 403 || err.code == 400 || err.code == 404) {
            return false
        }
        return err.code == 408 || err.code == 429 || err.code == 499 || err.code in 500..599
    }

    companion object {
        const val MAX_OFFLINE_WAIT_MS = 10 * 60 * 1_000L
        const val MAX_ONLINE_RETRY_ATTEMPTS = 5
        val ONLINE_BACKOFF_MS = longArrayOf(1_000L, 2_000L, 4_000L, 8_000L, 15_000L)
    }
}
