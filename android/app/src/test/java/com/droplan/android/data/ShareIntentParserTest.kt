package com.droplan.android.data

import android.content.Intent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ShareIntentParserTest {
    @Test
    fun rejectsNonShareActions() {
        val res = ShareIntentParser.parseRaw(
            action = Intent.ACTION_VIEW,
            streamUris = listOf("content://media/external/file/1"),
            extraText = "https://example.com"
        )
        assertTrue(res.isEmpty)
    }

    @Test
    fun acceptsContentUrisAndRejectsFileOrHttpSchemes() {
        val res = ShareIntentParser.parseRaw(
            action = ShareIntentParser.ACTION_SEND_MULTIPLE,
            streamUris = listOf(
                "file:///data/user/0/com.droplan.android/no_backup/pairing.enc",
                "content://media/external/images/media/42",
                "https://evil.example/payload.bin",
                "droplan://pair?host=1.2.3.4",
                "CONTENT://com.android.providers.downloads.documents/document/7",
                "content://media/external/images/media/42"
            ),
            extraText = null
        )
        assertFalse(res.isEmpty)
        assertEquals(
            listOf(
                "content://media/external/images/media/42",
                "CONTENT://com.android.providers.downloads.documents/document/7"
            ),
            res.allowedUriStrings
        )
        assertNull(res.text)
        assertEquals("2 files", res.describe())
    }

    @Test
    fun extractsAndTrimsSharedTextAndRespectsLimit() {
        val textRes = ShareIntentParser.parseRaw(
            action = ShareIntentParser.ACTION_SEND,
            streamUris = emptyList(),
            extraText = "   https://droplan.local/doc   "
        )
        assertEquals("https://droplan.local/doc", textRes.text)
        assertEquals("Text", textRes.describe())

        val oversized = "x".repeat(ShareIntentParser.MAX_SHARED_TEXT_CHARS + 500)
        val capped = ShareIntentParser.parseRaw(
            action = ShareIntentParser.ACTION_SEND,
            streamUris = emptyList(),
            extraText = oversized
        )
        assertEquals(ShareIntentParser.MAX_SHARED_TEXT_CHARS, capped.text?.length)
    }

    @Test
    fun usesClipDataFallbackWhenExtraTextIsMissingAndDescribesCombinedShare() {
        val textFallback = ShareIntentParser.parseRaw(
            action = ShareIntentParser.ACTION_SEND,
            streamUris = emptyList(),
            extraText = null,
            clipTexts = listOf("   ", "Clip fallback link")
        )
        assertEquals("Clip fallback link", textFallback.text)

        val combined = ShareIntentParser.parseRaw(
            action = ShareIntentParser.ACTION_SEND,
            streamUris = listOf("content://media/external/file/9"),
            extraText = "Notes",
            clipUris = listOf("content://media/external/file/9"),
            clipTexts = listOf("Ignored clip when file present")
        )
        assertEquals(listOf("content://media/external/file/9"), combined.allowedUriStrings)
        assertEquals("Notes", combined.text)
        assertEquals("1 file and text", combined.describe())
    }
}
