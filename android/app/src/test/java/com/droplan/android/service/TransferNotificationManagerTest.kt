package com.droplan.android.service

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TransferNotificationManagerTest {
    @Test
    fun postsOnlyWhenAppHiddenScreenOffOrLocked() {
        // Active app, screen awake & unlocked -> suppress notification
        assertFalse(
            NotificationVisibilityPolicy.shouldPostTransferAlert(
                uiVisible = true,
                isScreenInteractive = true,
                isDeviceLocked = false
            )
        )

        // Switched app / home screen
        assertTrue(
            NotificationVisibilityPolicy.shouldPostTransferAlert(
                uiVisible = false,
                isScreenInteractive = true,
                isDeviceLocked = false
            )
        )

        // Screen off / sleep even before Activity finishes pausing
        assertTrue(
            NotificationVisibilityPolicy.shouldPostTransferAlert(
                uiVisible = true,
                isScreenInteractive = false,
                isDeviceLocked = false
            )
        )

        // Lock screen showing over resumed activity
        assertTrue(
            NotificationVisibilityPolicy.shouldPostTransferAlert(
                uiVisible = true,
                isScreenInteractive = true,
                isDeviceLocked = true
            )
        )
    }

    @Test
    fun sanitizesControlCharsAndFormatsFilesAndTextsCleanly() {
        assertEquals(
            "hello world",
            NotificationVisibilityPolicy.sanitizePreview("  hello\r\n\t\u0007world  ")
        )

        val singleFile = NotificationVisibilityPolicy.formatIncomingFiles(
            macName = "Studio\nMac",
            allNames = listOf("report.pdf")
        )
        assertEquals("File from Studio Mac", singleFile.title)
        assertEquals("report.pdf", singleFile.body)

        val batchFiles = NotificationVisibilityPolicy.formatIncomingFiles(
            macName = "Mac",
            allNames = listOf("a.jpg", "b.jpg", "c.jpg", "d.jpg")
        )
        assertEquals("4 files from Mac", batchFiles.title)
        assertEquals("a.jpg, b.jpg +2 more", batchFiles.body)
        assertEquals(4, batchFiles.lines.size)

        val singleText = NotificationVisibilityPolicy.formatIncomingTexts(
            macName = "Mac",
            allTexts = listOf("https://example.com\npath")
        )
        assertEquals("Text from Mac", singleText.title)
        assertEquals("https://example.com path", singleText.body)

        val multiTexts = NotificationVisibilityPolicy.formatIncomingTexts(
            macName = "Mac",
            allTexts = listOf("first", "second")
        )
        assertEquals("2 texts from Mac", multiTexts.title)
        assertEquals("second", multiTexts.body)
        assertEquals(listOf("second", "first"), multiTexts.lines)
    }
}
