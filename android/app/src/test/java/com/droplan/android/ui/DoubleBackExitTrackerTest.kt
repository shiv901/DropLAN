package com.droplan.android.ui

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DoubleBackExitTrackerTest {
    @Test
    fun exitsOnlyWhenSecondBackOccursWithinTwoSeconds() {
        var clock = 1_000L
        val tracker = DoubleBackExitTracker(windowMs = 2_000L, nowMs = { clock })

        assertFalse(tracker.onBackPressed())
        clock = 2_500L
        assertTrue(tracker.onBackPressed())

        // Resets after triggering exit
        clock = 3_000L
        assertFalse(tracker.onBackPressed())

        // Outside 2s window requires another press
        clock = 5_500L
        assertFalse(tracker.onBackPressed())
        clock = 6_200L
        assertTrue(tracker.onBackPressed())
    }
}
