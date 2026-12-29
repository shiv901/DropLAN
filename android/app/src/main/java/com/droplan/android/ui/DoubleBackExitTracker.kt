package com.droplan.android.ui

/**
 * Tracks double-back presses within a 2-second window on top-level screens.
 */
class DoubleBackExitTracker(
    private val windowMs: Long = DEFAULT_WINDOW_MS,
    private val nowMs: () -> Long = System::currentTimeMillis
) {
    private var lastBackAtMs: Long = Long.MIN_VALUE

    /**
     * Returns `true` if a second Back press arrived within [windowMs] of the previous one
     * (meaning the Activity should exit), or `false` if this is the first press (show hint).
     */
    fun onBackPressed(): Boolean {
        val now = nowMs()
        val elapsed = now - lastBackAtMs
        return if (lastBackAtMs != Long.MIN_VALUE && elapsed in 0..windowMs) {
            lastBackAtMs = Long.MIN_VALUE
            true
        } else {
            lastBackAtMs = now
            false
        }
    }

    fun reset() {
        lastBackAtMs = Long.MIN_VALUE
    }

    companion object {
        const val DEFAULT_WINDOW_MS = 2_000L
    }
}
