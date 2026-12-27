package com.droplan.android.service

import com.droplan.android.data.ConnectionState
import com.droplan.android.data.DropLanUiState
import com.droplan.android.data.OfferSaveState
import com.droplan.android.data.PushOfferItem
import com.droplan.android.data.UploadStatus
import com.droplan.android.data.UploadTransferItem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DropLanConnectionServiceTest {
    private fun upload(status: UploadStatus) = UploadTransferItem(
        id = "u1",
        batchId = null,
        name = "clip.mp4",
        size = 1024L,
        sentBytes = 512L,
        pct = 50,
        speedBps = 0L,
        createdAtMs = 1L,
        status = status
    )

    @Test
    fun holdsWakeLocksOnlyDuringActiveTransferIo() {
        assertFalse(DropLanConnectionService.hasActiveTransferIo(DropLanUiState()))

        assertFalse(
            DropLanConnectionService.hasActiveTransferIo(
                DropLanUiState(uploads = listOf(upload(UploadStatus.WAITING_FOR_CONNECTION)))
            )
        )
        assertFalse(
            DropLanConnectionService.hasActiveTransferIo(
                DropLanUiState(uploads = listOf(upload(UploadStatus.DELIVERED)))
            )
        )
        assertTrue(
            DropLanConnectionService.hasActiveTransferIo(
                DropLanUiState(uploads = listOf(upload(UploadStatus.UPLOADING)))
            )
        )
        assertTrue(
            DropLanConnectionService.hasActiveTransferIo(
                DropLanUiState(
                    pushOffers = listOf(
                        PushOfferItem(
                            token = "t1",
                            name = "a.pdf",
                            size = 100L,
                            createdAt = "",
                            expiresAt = "",
                            downloadUrl = "/api/push/t1",
                            saveState = OfferSaveState.SAVING
                        )
                    )
                )
            )
        )
        assertTrue(
            DropLanConnectionService.hasActiveTransferIo(
                DropLanUiState(savingMacFileIds = setOf("f1"))
            )
        )
    }

    @Test
    fun formatsCalmOngoingStatusTextForAllConnectionStates() {
        assertEquals(
            "Connected to Studio Mac",
            DropLanConnectionService.formatStatusLine(
                DropLanUiState(connectionState = ConnectionState.ONLINE, macName = "Studio Mac")
            )
        )
        assertEquals(
            "Sending 1 file to Studio Mac",
            DropLanConnectionService.formatStatusLine(
                DropLanUiState(
                    connectionState = ConnectionState.ONLINE,
                    macName = "Studio Mac",
                    uploads = listOf(upload(UploadStatus.UPLOADING))
                )
            )
        )
        assertEquals(
            "Studio Mac unreachable · Waiting quietly",
            DropLanConnectionService.formatStatusLine(
                DropLanUiState(connectionState = ConnectionState.UNREACHABLE, macName = "Studio Mac")
            )
        )
        assertEquals(
            "Reconnecting · 1 upload waiting",
            DropLanConnectionService.formatStatusLine(
                DropLanUiState(
                    connectionState = ConnectionState.RECONNECTING,
                    macName = "Studio Mac",
                    uploads = listOf(upload(UploadStatus.WAITING_FOR_CONNECTION))
                )
            )
        )
    }
}
