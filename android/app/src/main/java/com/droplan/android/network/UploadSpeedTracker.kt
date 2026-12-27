package com.droplan.android.network

/**
 * Sliding-window EMA speed tracker matching the Mac client's `updateSpeedTracker`:
 * - Keeps samples over the last 4 seconds (preserving at least 2 samples)
 * - Requires >= 0.8s window span before estimating
 * - Blends EMA (0.4 * prev + 0.6 * instant)
 * - Throttles UI emissions to >= 1 second (except terminal 100%)
 */
class UploadSpeedTracker(
    private val nowMs: () -> Long = { System.currentTimeMillis() }
) {
    private data class Sample(val tMs: Long, val bytes: Long)

    private val samples = ArrayDeque<Sample>()
    private var emaSpeedBps: Double = 0.0
    private var lastUiAtMs: Long = 0L

    fun record(bytes: Long): Long {
        val now = nowMs()
        val last = samples.lastOrNull()
        if (last != null && bytes < last.bytes) {
            samples.clear()
            emaSpeedBps = 0.0
        }
        samples.addLast(Sample(now, bytes))
        while (samples.size > 2 && now - samples.first().tMs > WINDOW_MS) {
            samples.removeFirst()
        }
        val first = samples.firstOrNull()
        if (samples.size < 2 || first == null) {
            return emaSpeedBps.toLong()
        }
        val dtSec = (now - first.tMs) / 1000.0
        if (dtSec < MIN_DT_SEC) {
            return emaSpeedBps.toLong()
        }
        val inst = maxOf(0.0, (bytes - first.bytes) / dtSec)
        emaSpeedBps = if (emaSpeedBps > 0.0) emaSpeedBps * 0.4 + inst * 0.6 else inst
        return emaSpeedBps.toLong()
    }

    fun shouldEmitUi(isTerminal: Boolean): Boolean {
        if (isTerminal) {
            lastUiAtMs = nowMs()
            return true
        }
        val now = nowMs()
        if (lastUiAtMs > 0L && now - lastUiAtMs < UI_TICK_INTERVAL_MS) {
            return false
        }
        lastUiAtMs = now
        return true
    }

    fun reset() {
        samples.clear()
        emaSpeedBps = 0.0
        lastUiAtMs = 0L
    }

    companion object {
        const val WINDOW_MS = 4_000L
        const val MIN_DT_SEC = 0.8
        const val UI_TICK_INTERVAL_MS = 1_000L
    }
}
