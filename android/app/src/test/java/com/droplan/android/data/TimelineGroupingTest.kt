package com.droplan.android.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TimelineGroupingTest {
    private fun offer(token: String, createdAt: String) = PushOfferItem(
        token = token,
        name = "$token.txt",
        size = 123L,
        createdAt = createdAt,
        expiresAt = "2030-01-01T00:00:00.000Z",
        downloadUrl = "/api/push/$token"
    )

    private fun upload(id: String, batchId: String?, createdAtMs: Long) = UploadTransferItem(
        id = id,
        batchId = batchId,
        name = "$id.png",
        size = 100L,
        sentBytes = 100L,
        pct = 100,
        speedBps = 0L,
        createdAtMs = createdAtMs,
        status = UploadStatus.DELIVERED
    )

    @Test
    fun groupsOffersWithin2SecondWindowIntoPushGroupEntry() {
        val offers = listOf(
            offer("o1", "2026-12-27T01:00:00.000Z"),
            offer("o2", "2026-12-27T01:00:01.200Z"),
            offer("solo", "2026-12-27T01:01:00.000Z")
        )
        val entries = buildTimeline(offers, emptyList(), emptyList())
        assertEquals(2, entries.size)
        assertTrue(entries[0] is TimelineEntry.SinglePushEntry)
        val group = entries[1] as TimelineEntry.PushGroupEntry
        assertEquals(2, group.offers.size)
    }

    @Test
    fun groupsUploadsOnlyWhenBatchExceedsThreeFiles() {
        val smallBatch = (1..3).map { upload("s$it", "b1", 1_000L + it) }
        val smallEntries = buildTimeline(emptyList(), smallBatch, emptyList())
        assertEquals(3, smallEntries.size)
        assertTrue(smallEntries.all { it is TimelineEntry.SingleUploadEntry })

        val largeBatch = (1..4).map { upload("l$it", "b2", 2_000L + it) }
        val largeEntries = buildTimeline(emptyList(), largeBatch, emptyList())
        assertEquals(1, largeEntries.size)
        val group = largeEntries[0] as TimelineEntry.UploadGroupEntry
        assertEquals(4, group.uploads.size)
    }
}
