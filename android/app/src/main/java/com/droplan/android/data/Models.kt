package com.droplan.android.data

import kotlinx.serialization.Serializable

@Serializable
data class StoredPairing(
    val host: String,
    val port: Int,
    val fingerprintBase64Url: String,
    val serverId: String,
    val macName: String,
    val deviceId: String,
    val deviceToken: String
)

data class PairUriData(
    val host: String,
    val port: Int,
    val fingerprintBase64Url: String,
    val token: String,
    val macName: String,
    val serverId: String
)

@Serializable
data class PairSubmitRequest(
    val token: String,
    val installId: String,
    val deviceName: String
)

@Serializable
data class PairSubmitResponse(
    val status: String,
    val pollToken: String,
    val expiresAt: String
)

@Serializable
data class PairStatusRequest(
    val pollToken: String
)

@Serializable
data class PairStatusResponse(
    val status: String,
    val expiresAt: String? = null,
    val deviceId: String? = null,
    val deviceToken: String? = null,
    val error: String? = null
)

@Serializable
data class ServerStatusResponse(
    val status: String,
    val port: Int,
    val version: String
)

@Serializable
data class ServerInfoResponse(
    val hostname: String,
    val appVersion: String
)

@Serializable
data class RemoteFileDto(
    val id: String,
    val name: String,
    val size: Long,
    val receivedAt: String
)

@Serializable
data class FilesListResponse(
    val files: List<RemoteFileDto>
)

@Serializable
data class PushOfferDto(
    val token: String,
    val name: String,
    val size: Long,
    val createdAt: String,
    val expiresAt: String,
    val downloadUrl: String
)

@Serializable
data class PendingPushesResponse(
    val pushes: List<PushOfferDto>
)

@Serializable
data class MessageDto(
    val id: String,
    val text: String,
    val sender: String,
    val deviceId: String? = null,
    val deviceName: String? = null,
    val targetDeviceId: String? = null,
    val createdAt: String
)

@Serializable
data class MessagesListResponse(
    val messages: List<MessageDto>
)

@Serializable
data class SendMessageRequest(
    val id: String,
    val text: String
)

@Serializable
data class SendMessageResponse(
    val message: MessageDto
)

@Serializable
data class ChunkStatusResponse(
    val exists: Boolean,
    val receivedBytes: Long,
    val completed: Boolean = false,
    val uploaded: UploadedFileSummary? = null
)

@Serializable
data class UploadCompleteRequest(
    val uploadId: String
)

@Serializable
data class UploadedFileSummary(
    val id: String,
    val name: String,
    val size: Long,
    val receivedAt: String
)

@Serializable
data class UploadResponse(
    val uploaded: List<UploadedFileSummary>
)

enum class ConnectionState {
    ONLINE,
    CONNECTING,
    RECONNECTING,
    UNREACHABLE,
    DISCONNECTED_BY_MAC,
    DISCONNECTED_BY_USER,
    STOPPED
}

sealed interface PairingUiState {
    data object IdleScan : PairingUiState
    data class WaitingForMac(
        val macName: String,
        val expiresAtMs: Long,
        val requestPollToken: String
    ) : PairingUiState
    data object Denied : PairingUiState
    data object Expired : PairingUiState
    data class Error(val message: String) : PairingUiState
}

enum class OfferSaveState {
    WAITING,
    SAVING,
    DOWNLOAD_STARTED,
    EXPIRED,
    CANCELLED_BY_MAC,
    FAILED
}

data class PushOfferItem(
    val token: String,
    val name: String,
    val size: Long,
    val createdAt: String,
    val expiresAt: String,
    val downloadUrl: String,
    val saveState: OfferSaveState = OfferSaveState.WAITING,
    val error: String? = null
)

enum class UploadStatus {
    UPLOADING,
    WAITING_FOR_CONNECTION,
    DELIVERED,
    FAILED,
    CANCELLED
}

data class UploadTransferItem(
    val id: String,
    val batchId: String?,
    val name: String,
    val size: Long,
    val sentBytes: Long,
    val pct: Int,
    val speedBps: Long,
    val createdAtMs: Long,
    val status: UploadStatus = UploadStatus.UPLOADING,
    val error: String? = null
)

enum class TextDirection {
    FROM_MAC,
    TO_MAC
}

enum class TextStatus {
    WAITING,
    DELIVERED,
    FAILED
}

data class SharedTextItem(
    val id: String,
    val text: String,
    val direction: TextDirection,
    val createdAtMs: Long,
    val status: TextStatus = TextStatus.DELIVERED,
    val error: String? = null
)

sealed interface TimelineEntry {
    val key: String
    val createdAtMs: Long

    data class PushGroupEntry(
        override val key: String,
        override val createdAtMs: Long,
        val offers: List<PushOfferItem>
    ) : TimelineEntry

    data class SinglePushEntry(
        override val key: String,
        override val createdAtMs: Long,
        val offer: PushOfferItem
    ) : TimelineEntry

    data class UploadGroupEntry(
        override val key: String,
        override val createdAtMs: Long,
        val uploads: List<UploadTransferItem>
    ) : TimelineEntry

    data class SingleUploadEntry(
        override val key: String,
        override val createdAtMs: Long,
        val upload: UploadTransferItem
    ) : TimelineEntry

    data class TextEntry(
        override val key: String,
        override val createdAtMs: Long,
        val item: SharedTextItem
    ) : TimelineEntry
}
