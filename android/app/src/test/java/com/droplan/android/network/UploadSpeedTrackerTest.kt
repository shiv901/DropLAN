package com.droplan.android.network

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UploadSpeedTrackerTest {
    @Test
    fun estimatesSlidingWindowEmaSpeedAndThrottlesUiUpdatesToOneSecond() {
        var now = 1_000L
        val tracker = UploadSpeedTracker(nowMs = { now })

        // First sample at t=1000, 0 bytes -> <2 samples
        assertEquals(0L, tracker.record(0L))
        assertTrue(tracker.shouldEmitUi(false))

        // Too soon (< 0.8s): dt=0.5s -> stays 0, UI throttled
        now = 1_500L
        assertEquals(0L, tracker.record(500_000L))
        assertFalse(tracker.shouldEmitUi(false))

        // t=2000 (dt = 1.0s): 1_000_000 bytes -> 1_000_000 B/s
        now = 2_000L
        assertEquals(1_000_000L, tracker.record(1_000_000L))
        assertTrue(tracker.shouldEmitUi(false))

        // t=3000 (dt = 2.0s over window 1000..3000): 3_000_000 bytes -> inst = 1_500_000 B/s
        // EMA = 1_000_000 * 0.4 + 1_500_000 * 0.6 = 1_300_000 B/s
        now = 3_000L
        assertEquals(1_300_000L, tracker.record(3_000_000L))
        assertTrue(tracker.shouldEmitUi(false))

        // Samples older than 4s are pruned when >2 samples exist
        now = 6_500L
        val bpsAfterWindowShift = tracker.record(6_500_000L)
        assertTrue(bpsAfterWindowShift > 900_000L)

        // Backwards byte count resets samples/EMA cleanly
        now = 7_000L
        assertEquals(0L, tracker.record(100_000L))
        assertTrue(tracker.shouldEmitUi(false))

        // Terminal update bypasses 1s UI throttle
        now = 7_100L
        assertFalse(tracker.shouldEmitUi(false))
        assertTrue(tracker.shouldEmitUi(true))
    }
}
