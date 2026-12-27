package com.droplan.android.data

import android.content.Context
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import com.droplan.android.network.ApiResult
import com.droplan.android.network.DeviceNameProvider
import com.droplan.android.network.DiscoveredDropLanServer
import com.droplan.android.network.DropLanHttpClient
import com.droplan.android.network.DropLanSocketClient
import com.droplan.android.network.MdnsDiscovery
import com.droplan.android.network.PairUriParser
import com.droplan.android.network.PairingClearPolicy
import com.droplan.android.network.ReconnectAttemptOutcome
import com.droplan.android.network.ReconnectController
import com.droplan.android.network.SocketEvent
import com.droplan.android.network.UploadChunkSource
import com.droplan.android.security.FilenameSanitizer
import com.droplan.android.security.KeystoreTokenStore
import java.io.FileInputStream
import java.io.InputStream
import java.time.Instant
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.Call

data class DropLanUiState(
    val initialized: Boolean = false,
    val pairing: StoredPairing? = null,
    val pairingUiState: PairingUiState = PairingUiState.IdleScan,
    val connectionState: ConnectionState = ConnectionState.CONNECTING,
    val macName: String = "Mac",
    val pinMismatchWarning: String? = null,
    val forgottenNotice: String? = null,
    val pushOffers: List<PushOfferItem> = emptyList(),
    val uploads: List<UploadTransferItem> = emptyList(),
    val texts: List<SharedTextItem> = emptyList(),
    val macFiles: List<RemoteFileDto> = emptyList(),
    val macFilesLoading: Boolean = false,
    val macFilesError: String? = null,
    val savingMacFileIds: Set<String> = emptySet(),
    val savedDownloadUris: Map<String, Uri> = emptyMap(),
    val snackMessage: String? = null
) {
    val timeline: List<TimelineEntry>
        get() = buildTimeline(pushOffers, uploads, texts)
}

internal fun buildTimeline(
    pushOffers: List<PushOfferItem>,
    uploads: List<UploadTransferItem>,
    texts: List<SharedTextItem>
): List<TimelineEntry> {
    val entries = mutableListOf<TimelineEntry>()

    // Group offers from the Mac arriving within 2 seconds (matching browser v2.html)
    val sortedOffers = pushOffers.sortedByDescending { parseIsoMs(it.createdAt) }
    val usedOfferTokens = HashSet<String>()
    for (offer in sortedOffers) {
        if (!usedOfferTokens.add(offer.token)) continue
        val anchorMs = parseIsoMs(offer.createdAt)
        val group = mutableListOf(offer)
        for (other in sortedOffers) {
            if (other.token in usedOfferTokens) continue
            val diff = kotlin.math.abs(parseIsoMs(other.createdAt) - anchorMs)
            if (diff <= 2_000L) {
                usedOfferTokens.add(other.token)
                group.add(other)
            }
        }
        if (group.size >= 2) {
            entries.add(
                TimelineEntry.PushGroupEntry(
                    key = "push-group-${group.first().token}",
                    createdAtMs = anchorMs,
                    offers = group
                )
            )
        } else {
            entries.add(
                TimelineEntry.SinglePushEntry(
                    key = "push-${offer.token}",
                    createdAtMs = anchorMs,
                    offer = offer
                )
            )
        }
    }

    // Group uploads only when a single picker selection has > 3 files
    val batches = uploads.groupBy { it.batchId }
    for ((batchId, items) in batches) {
        if (batchId != null && items.size > 3) {
            val newestMs = items.maxOf { it.createdAtMs }
            entries.add(
                TimelineEntry.UploadGroupEntry(
                    key = "upload-batch-$batchId",
                    createdAtMs = newestMs,
                    uploads = items.sortedByDescending { it.createdAtMs }
                )
            )
        } else {
            for (u in items) {
                entries.add(
                    TimelineEntry.SingleUploadEntry(
                        key = "upload-${u.id}",
                        createdAtMs = u.createdAtMs,
                        upload = u
                    )
                )
            }
        }
    }

    for (t in texts) {
        entries.add(
            TimelineEntry.TextEntry(
                key = "text-${t.id}",
                createdAtMs = t.createdAtMs,
                item = t
            )
        )
    }

    return entries.sortedByDescending { it.createdAtMs }
}

internal fun parseIsoMs(iso: String): Long {
    return runCatching { Instant.parse(iso).toEpochMilli() }.getOrElse { System.currentTimeMillis() }
}

class DropLanRepository(
    context: Context,
    private val tokenStore: KeystoreTokenStore = KeystoreTokenStore(context.applicationContext)
) {
    private val appContext = context.applicationContext
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    private val _uiState = MutableStateFlow(DropLanUiState())
    val uiState: StateFlow<DropLanUiState> = _uiState.asStateFlow()

    private val socketClient = DropLanSocketClient()
    private var httpClient: DropLanHttpClient? = null
    private var mdnsDiscovery: MdnsDiscovery? = null
    private var pairingPollJob: Job? = null
    private var reconnectJob: Job? = null

    private val uploadJobs = ConcurrentHashMap<String, Job>()
    private val uploadCalls = ConcurrentHashMap<String, Call>()
    private val uploadSources = ConcurrentHashMap<String, UriUploadSpec>()

    private data class UriUploadSpec(
        val id: String,
        val uri: Uri,
        val name: String,
        val size: Long,
        val batchId: String?
    )

    private val reconnectController = ReconnectController { candidate ->
        val client = httpClientFor(candidate)
        when (val status = client.getStatus(candidate.deviceToken)) {
            is ApiResult.Success -> ApiResult.Success(Unit)
            is ApiResult.Unauthorized -> status
            is ApiResult.HttpError -> status
            is ApiResult.PinOrTlsMismatch -> status
            is ApiResult.NetworkFailure -> status
        }
    }

    init {
        observeSocketEvents()
    }

    fun initialize() {
        if (_uiState.value.initialized) return
        val existing = tokenStore.loadPairing()
        _uiState.update {
            it.copy(
                initialized = true,
                pairing = existing,
                macName = existing?.macName ?: "Mac",
                connectionState = if (existing != null) ConnectionState.CONNECTING else ConnectionState.STOPPED
            )
        }
        if (existing != null) {
            startConnectedSession(existing)
        }
    }

    fun consumeSnack() {
        _uiState.update { it.copy(snackMessage = null) }
    }

    fun dismissPinWarning() {
        _uiState.update { it.copy(pinMismatchWarning = null) }
    }

    fun dismissForgottenNotice() {
        _uiState.update { it.copy(forgottenNotice = null) }
    }

    fun startPairing(rawUri: String) {
        val parsed = PairUriParser.parse(rawUri).getOrElse { err ->
            _uiState.update {
                it.copy(pairingUiState = PairingUiState.Error(err.message ?: "Invalid QR code"))
            }
            return
        }

        pairingPollJob?.cancel()
        pairingPollJob = scope.launch {
            _uiState.update {
                it.copy(
                    forgottenNotice = null,
                    pairingUiState = PairingUiState.WaitingForMac(
                        macName = parsed.macName,
                        expiresAtMs = System.currentTimeMillis() + 90_000L,
                        requestPollToken = ""
                    )
                )
            }

            val client = DropLanHttpClient(
                host = parsed.host,
                port = parsed.port,
                fingerprintBase64Url = parsed.fingerprintBase64Url
            )
            val installId = tokenStore.getOrCreateInstallId()
            val deviceName = DeviceNameProvider.resolve(appContext)

            when (val submitRes = client.submitPairing(parsed.token, installId, deviceName)) {
                is ApiResult.PinOrTlsMismatch -> {
                    _uiState.update {
                        it.copy(
                            pairingUiState = PairingUiState.Error(
                                "Mac certificate did not match QR fingerprint."
                            )
                        )
                    }
                    return@launch
                }
                is ApiResult.NetworkFailure -> {
                    _uiState.update {
                        it.copy(
                            pairingUiState = PairingUiState.Error(
                                "Could not reach ${parsed.macName} at ${parsed.host}:${parsed.port}."
                            )
                        )
                    }
                    return@launch
                }
                is ApiResult.Unauthorized -> {
                    _uiState.update { it.copy(pairingUiState = PairingUiState.Expired) }
                    return@launch
                }
                is ApiResult.HttpError -> {
                    val state = if (submitRes.code == 403) {
                        PairingUiState.Denied
                    } else {
                        PairingUiState.Error(submitRes.message)
                    }
                    _uiState.update { it.copy(pairingUiState = state) }
                    return@launch
                }
                is ApiResult.Success -> {
                    val submit = submitRes.value
                    val expiresAtMs = parseIsoMs(submit.expiresAt)
                    _uiState.update {
                        it.copy(
                            pairingUiState = PairingUiState.WaitingForMac(
                                macName = parsed.macName,
                                expiresAtMs = expiresAtMs,
                                requestPollToken = submit.pollToken
                            )
                        )
                    }

                    pollApprovalLoop(client, parsed, submit.pollToken, expiresAtMs)
                }
            }
        }
    }

    private suspend fun pollApprovalLoop(
        client: DropLanHttpClient,
        parsed: PairUriData,
        pollToken: String,
        expiresAtMs: Long
    ) {
        while (scope.isActive) {
            if (System.currentTimeMillis() > expiresAtMs + 2_000L) {
                _uiState.update { it.copy(pairingUiState = PairingUiState.Expired) }
                return
            }
            when (val res = client.pollPairingStatus(pollToken)) {
                is ApiResult.Success -> {
                    val body = res.value
                    when (body.status) {
                        "approved" -> {
                            val devId = body.deviceId
                            val token = body.deviceToken
                            if (devId.isNullOrBlank() || token.isNullOrBlank()) {
                                _uiState.update {
                                    it.copy(
                                        pairingUiState = PairingUiState.Error(
                                            "Approval response missing credentials"
                                        )
                                    )
                                }
                                return
                            }
                            val pairing = StoredPairing(
                                host = parsed.host,
                                port = parsed.port,
                                fingerprintBase64Url = parsed.fingerprintBase64Url,
                                serverId = parsed.serverId,
                                macName = parsed.macName,
                                deviceId = devId,
                                deviceToken = token
                            )
                            tokenStore.savePairing(pairing)
                            _uiState.update {
                                it.copy(
                                    pairing = pairing,
                                    macName = pairing.macName,
                                    pairingUiState = PairingUiState.IdleScan,
                                    connectionState = ConnectionState.CONNECTING,
                                    pinMismatchWarning = null
                                )
                            }
                            startConnectedSession(pairing)
                            return
                        }
                        "denied" -> {
                            _uiState.update { it.copy(pairingUiState = PairingUiState.Denied) }
                            return
                        }
                        "expired", "cancelled" -> {
                            _uiState.update { it.copy(pairingUiState = PairingUiState.Expired) }
                            return
                        }
                    }
                }
                is ApiResult.Unauthorized -> {
                    _uiState.update { it.copy(pairingUiState = PairingUiState.Expired) }
                    return
                }
                is ApiResult.PinOrTlsMismatch -> {
                    _uiState.update {
                        it.copy(
                            pairingUiState = PairingUiState.Error(
                                "Mac certificate mismatch while waiting for approval."
                            )
                        )
                    }
                    return
                }
                is ApiResult.HttpError -> {
                    _uiState.update {
                        it.copy(pairingUiState = PairingUiState.Error(res.message))
                    }
                    return
                }
                is ApiResult.NetworkFailure -> {
                    // Brief transient hiccup while polling; retry next tick until expiry
                }
            }
            delay(1_200L)
        }
    }

    fun cancelPairing() {
        pairingPollJob?.cancel()
        pairingPollJob = null
        _uiState.update { it.copy(pairingUiState = PairingUiState.IdleScan) }
    }

    fun resetPairingPrompt() {
        _uiState.update { it.copy(pairingUiState = PairingUiState.IdleScan) }
    }

    private fun startConnectedSession(pairing: StoredPairing) {
        reconnectJob?.cancel()
        mdnsDiscovery?.stop()
        reconnectController.resetBackoff()

        val client = httpClientFor(pairing)
        httpClient = client

        mdnsDiscovery = MdnsDiscovery(appContext, pairing.serverId) { discovered ->
            onMdnsDiscovered(discovered)
        }.also { it.start() }

        _uiState.update { it.copy(connectionState = ConnectionState.CONNECTING) }
        socketClient.connect(
            host = pairing.host,
            port = pairing.port,
            deviceToken = pairing.deviceToken,
            pinnedOkHttpClient = client.okHttpClient
        )

        scope.launch {
            syncAll(pairing, client)
        }
    }

    private fun onMdnsDiscovered(discovered: DiscoveredDropLanServer) {
        val current = _uiState.value.pairing ?: return
        if (!reconnectController.onMdnsDiscovered(current, discovered)) return
        if (_uiState.value.connectionState != ConnectionState.ONLINE) {
            retryReconnectNow()
        }
    }

    fun retryReconnectNow() {
        val current = _uiState.value.pairing ?: return
        reconnectJob?.cancel()
        reconnectJob = scope.launch {
            runReconnectLoop(current, immediate = true)
        }
    }

    private fun scheduleReconnectLoop() {
        val current = _uiState.value.pairing ?: return
        if (reconnectJob?.isActive == true) return
        reconnectJob = scope.launch {
            runReconnectLoop(current, immediate = false)
        }
    }

    private suspend fun runReconnectLoop(initial: StoredPairing, immediate: Boolean) {
        var current = initial
        var first = immediate
        while (scope.isActive && _uiState.value.pairing != null) {
            if (!first) {
                val delayMs = reconnectController.currentBackoffDelayMs()
                delay(delayMs)
            }
            first = false
            if (_uiState.value.pairing == null) return

            when (val outcome = reconnectController.attemptReconnect(current)) {
                is ReconnectAttemptOutcome.Online -> {
                    val updated = outcome.updatedPairing
                    if (updated != current) {
                        tokenStore.savePairing(updated)
                        current = updated
                    }
                    val client = httpClientFor(updated)
                    httpClient = client
                    _uiState.update {
                        it.copy(
                            pairing = updated,
                            pinMismatchWarning = null,
                            connectionState = ConnectionState.CONNECTING
                        )
                    }
                    socketClient.connect(
                        host = updated.host,
                        port = updated.port,
                        deviceToken = updated.deviceToken,
                        pinnedOkHttpClient = client.okHttpClient
                    )
                    syncAll(updated, client)
                    return
                }
                is ReconnectAttemptOutcome.ClearedForgotten -> {
                    clearPairingBecauseForgotten()
                    return
                }
                is ReconnectAttemptOutcome.PinMismatch -> {
                    // Never clear pairing on SPKI pin mismatch!
                    _uiState.update {
                        it.copy(
                            connectionState = ConnectionState.UNREACHABLE,
                            pinMismatchWarning = outcome.message
                        )
                    }
                }
                is ReconnectAttemptOutcome.RetryLater -> {
                    _uiState.update { it.copy(connectionState = outcome.state) }
                }
            }
        }
    }

    private fun observeSocketEvents() {
        scope.launch {
            socketClient.events.collect { event ->
                when (event) {
                    is SocketEvent.Connected -> {
                        reconnectJob?.cancel()
                        reconnectController.resetBackoff()
                        _uiState.update {
                            it.copy(
                                connectionState = ConnectionState.ONLINE,
                                pinMismatchWarning = null
                            )
                        }
                        val pairing = _uiState.value.pairing
                        val client = httpClient
                        if (pairing != null && client != null) {
                            syncAll(pairing, client)
                        }
                    }
                    is SocketEvent.Disconnected -> {
                        if (_uiState.value.pairing != null) {
                            _uiState.update { it.copy(connectionState = ConnectionState.RECONNECTING) }
                            scheduleReconnectLoop()
                        }
                    }
                    is SocketEvent.ConnectError -> {
                        if (_uiState.value.pairing != null) {
                            if (event.isPinOrTlsMismatch) {
                                _uiState.update {
                                    it.copy(
                                        connectionState = ConnectionState.UNREACHABLE,
                                        pinMismatchWarning = "Certificate fingerprint mismatch. Connection blocked."
                                    )
                                }
                            } else {
                                _uiState.update { it.copy(connectionState = ConnectionState.RECONNECTING) }
                            }
                            scheduleReconnectLoop()
                        }
                    }
                    is SocketEvent.FilePush -> {
                        val incoming = PushOfferItem(
                            token = event.offer.token,
                            name = event.offer.name,
                            size = event.offer.size,
                            createdAt = event.offer.createdAt,
                            expiresAt = event.offer.expiresAt,
                            downloadUrl = event.offer.downloadUrl
                        )
                        _uiState.update { state ->
                            val existingIdx = state.pushOffers.indexOfFirst { it.token == incoming.token }
                            val next = if (existingIdx >= 0) {
                                state.pushOffers
                            } else {
                                listOf(incoming) + state.pushOffers
                            }
                            state.copy(pushOffers = next)
                        }
                    }
                    is SocketEvent.PushStatus -> {
                        if (event.status == "cancelled") {
                            _uiState.update { state ->
                                state.copy(
                                    pushOffers = state.pushOffers.map {
                                        if (it.token == event.token) {
                                            it.copy(saveState = OfferSaveState.CANCELLED_BY_MAC)
                                        } else {
                                            it
                                        }
                                    }
                                )
                            }
                        }
                    }
                    is SocketEvent.MessageReceived -> {
                        upsertIncomingMessage(event.message)
                    }
                    is SocketEvent.MessagesCleared -> {
                        _uiState.update { it.copy(texts = emptyList()) }
                    }
                    is SocketEvent.FileReceived -> {
                        _uiState.update { state ->
                            val withoutDup = state.macFiles.filterNot { it.id == event.file.id }
                            state.copy(macFiles = listOf(event.file) + withoutDup)
                        }
                    }
                    is SocketEvent.FileDeleted -> {
                        _uiState.update { state ->
                            state.copy(macFiles = state.macFiles.filterNot { it.id == event.fileId })
                        }
                    }
                    is SocketEvent.SessionExpired -> {
                        if (PairingClearPolicy.shouldClearOnSocketEvent(event)) {
                            clearPairingBecauseForgotten()
                        }
                    }
                }
            }
        }
    }

    private suspend fun syncAll(pairing: StoredPairing, client: DropLanHttpClient) {
        when (val infoRes = client.getInfo(pairing.deviceToken)) {
            is ApiResult.Success -> {
                if (infoRes.value.hostname.isNotBlank()) {
                    _uiState.update { it.copy(macName = infoRes.value.hostname) }
                }
            }
            is ApiResult.Unauthorized -> {
                if (PairingClearPolicy.shouldClearOnHttpResult(infoRes)) {
                    clearPairingBecauseForgotten()
                    return
                }
            }
            else -> Unit
        }

        when (val pendingRes = client.getPendingPushes(pairing.deviceToken)) {
            is ApiResult.Success -> mergePendingOffers(pendingRes.value.pushes)
            is ApiResult.Unauthorized -> {
                if (PairingClearPolicy.shouldClearOnHttpResult(pendingRes)) {
                    clearPairingBecauseForgotten()
                    return
                }
            }
            else -> Unit
        }

        when (val msgRes = client.getMessages(pairing.deviceToken)) {
            is ApiResult.Success -> mergeSyncedMessages(msgRes.value.messages)
            is ApiResult.Unauthorized -> {
                if (PairingClearPolicy.shouldClearOnHttpResult(msgRes)) {
                    clearPairingBecauseForgotten()
                    return
                }
            }
            else -> Unit
        }

        refreshMacFiles()
    }

    fun refreshMacFiles() {
        val pairing = _uiState.value.pairing ?: return
        val client = httpClient ?: return
        scope.launch {
            _uiState.update { it.copy(macFilesLoading = true, macFilesError = null) }
            when (val res = client.getFiles(pairing.deviceToken)) {
                is ApiResult.Success -> {
                    _uiState.update {
                        it.copy(
                            macFiles = res.value.files,
                            macFilesLoading = false,
                            macFilesError = null
                        )
                    }
                }
                is ApiResult.Unauthorized -> {
                    if (PairingClearPolicy.shouldClearOnHttpResult(res)) {
                        clearPairingBecauseForgotten()
                    }
                }
                is ApiResult.PinOrTlsMismatch -> {
                    _uiState.update {
                        it.copy(
                            macFilesLoading = false,
                            macFilesError = "Certificate fingerprint mismatch",
                            pinMismatchWarning = res.cause.message
                        )
                    }
                }
                is ApiResult.HttpError -> {
                    _uiState.update {
                        it.copy(macFilesLoading = false, macFilesError = res.message)
                    }
                }
                is ApiResult.NetworkFailure -> {
                    _uiState.update {
                        it.copy(
                            macFilesLoading = false,
                            macFilesError = "Can't reach ${_uiState.value.macName}"
                        )
                    }
                }
            }
        }
    }

    fun sendFiles(uris: List<Uri>) {
        val pairing = _uiState.value.pairing ?: return
        if (uris.isEmpty()) return

        val batchId = if (uris.size > 3) UUID.randomUUID().toString().replace("-", "").take(16) else null
        val specs = uris.mapNotNull { uri -> resolveUriSpec(uri, batchId) }
        if (specs.isEmpty()) return

        val now = System.currentTimeMillis()
        val items = specs.map { spec ->
            UploadTransferItem(
                id = spec.id,
                batchId = spec.batchId,
                name = spec.name,
                size = spec.size,
                sentBytes = 0L,
                pct = 0,
                speedBps = 0L,
                createdAtMs = now,
                status = UploadStatus.UPLOADING
            )
        }

        _uiState.update { state ->
            state.copy(uploads = items.reversed() + state.uploads)
        }

        for (spec in specs) {
            uploadSources[spec.id] = spec
            launchUpload(pairing, spec, probeExisting = false)
        }
    }

    fun retryUpload(uploadId: String) {
        val pairing = _uiState.value.pairing ?: return
        val spec = uploadSources[uploadId] ?: return
        _uiState.update { state ->
            state.copy(
                uploads = state.uploads.map {
                    if (it.id == uploadId) {
                        it.copy(status = UploadStatus.UPLOADING, error = null)
                    } else {
                        it
                    }
                }
            )
        }
        launchUpload(pairing, spec, probeExisting = true)
    }

    fun cancelUpload(uploadId: String) {
        uploadJobs.remove(uploadId)?.cancel()
        uploadCalls.remove(uploadId)?.cancel()
        val pairing = _uiState.value.pairing
        val client = httpClient
        if (pairing != null && client != null) {
            scope.launch {
                client.cancelChunkUpload(pairing.deviceToken, uploadId)
            }
        }
        _uiState.update { state ->
            state.copy(
                uploads = state.uploads.map {
                    if (it.id == uploadId) {
                        it.copy(status = UploadStatus.CANCELLED, error = null)
                    } else {
                        it
                    }
                }
            )
        }
    }

    private fun launchUpload(pairing: StoredPairing, spec: UriUploadSpec, probeExisting: Boolean) {
        uploadJobs[spec.id]?.cancel()
        val client = httpClient ?: httpClientFor(pairing).also { httpClient = it }
        uploadJobs[spec.id] = scope.launch {
            val source = UriUploadChunkSource(appContext, spec.uri, spec.size)
            var lastUiTick = 0L
            var speedStartAt = System.currentTimeMillis()
            var speedBaseBytes = 0L

            val result = client.uploadFileChunked(
                deviceToken = pairing.deviceToken,
                uploadId = spec.id,
                rawFileName = spec.name,
                source = source,
                probeExisting = probeExisting,
                onCallCreated = { call -> uploadCalls[spec.id] = call },
                onProgress = { sentBytes, totalBytes ->
                    val now = System.currentTimeMillis()
                    if (now - lastUiTick >= 150L || sentBytes >= totalBytes) {
                        lastUiTick = now
                        val elapsedMs = maxOf(1L, now - speedStartAt)
                        val deltaBytes = maxOf(0L, sentBytes - speedBaseBytes)
                        val bps = if (deltaBytes > 0L) (deltaBytes * 1000L) / elapsedMs else 0L
                        if (elapsedMs > 2_000L) {
                            speedStartAt = now
                            speedBaseBytes = sentBytes
                        }
                        val pct = if (totalBytes <= 0L) 100 else ((sentBytes * 100L) / totalBytes).toInt().coerceIn(0, 99)
                        _uiState.update { state ->
                            state.copy(
                                uploads = state.uploads.map { item ->
                                    if (item.id == spec.id && item.status == UploadStatus.UPLOADING) {
                                        item.copy(sentBytes = sentBytes, pct = pct, speedBps = bps)
                                    } else {
                                        item
                                    }
                                }
                            )
                        }
                    }
                }
            )

            uploadCalls.remove(spec.id)
            uploadJobs.remove(spec.id)

            when (result) {
                is ApiResult.Success -> {
                    _uiState.update { state ->
                        state.copy(
                            uploads = state.uploads.map {
                                if (it.id == spec.id) {
                                    it.copy(
                                        name = result.value.name,
                                        sentBytes = result.value.size,
                                        pct = 100,
                                        status = UploadStatus.DELIVERED,
                                        error = null
                                    )
                                } else {
                                    it
                                }
                            }
                        )
                    }
                }
                is ApiResult.Unauthorized -> {
                    if (PairingClearPolicy.shouldClearOnHttpResult(result)) {
                        clearPairingBecauseForgotten()
                    }
                }
                is ApiResult.PinOrTlsMismatch -> {
                    _uiState.update { state ->
                        state.copy(
                            pinMismatchWarning = result.cause.message,
                            uploads = state.uploads.map {
                                if (it.id == spec.id) {
                                    it.copy(
                                        status = UploadStatus.FAILED,
                                        error = "Certificate mismatch"
                                    )
                                } else {
                                    it
                                }
                            }
                        )
                    }
                }
                is ApiResult.HttpError -> {
                    _uiState.update { state ->
                        state.copy(
                            uploads = state.uploads.map {
                                if (it.id == spec.id) {
                                    it.copy(status = UploadStatus.FAILED, error = result.message)
                                } else {
                                    it
                                }
                            }
                        )
                    }
                }
                is ApiResult.NetworkFailure -> {
                    _uiState.update { state ->
                        state.copy(
                            uploads = state.uploads.map {
                                if (it.id == spec.id && it.status != UploadStatus.CANCELLED) {
                                    it.copy(status = UploadStatus.FAILED, error = "Connection interrupted")
                                } else {
                                    it
                                }
                            }
                        )
                    }
                }
            }
        }
    }

    fun sendText(rawText: String) {
        val text = rawText.trim()
        val pairing = _uiState.value.pairing ?: return
        val client = httpClient ?: return
        if (text.isEmpty()) return

        val clientId = UUID.randomUUID().toString().replace("-", "").take(16)
        val now = System.currentTimeMillis()
        val optimistic = SharedTextItem(
            id = clientId,
            text = text,
            direction = TextDirection.TO_MAC,
            createdAtMs = now,
            status = TextStatus.WAITING
        )
        _uiState.update { it.copy(texts = listOf(optimistic) + it.texts) }

        dispatchSendText(pairing, client, clientId, text)
    }

    fun retryText(textId: String) {
        val pairing = _uiState.value.pairing ?: return
        val client = httpClient ?: return
        val item = _uiState.value.texts.firstOrNull { it.id == textId } ?: return
        _uiState.update { state ->
            state.copy(
                texts = state.texts.map {
                    if (it.id == textId) it.copy(status = TextStatus.WAITING, error = null) else it
                }
            )
        }
        dispatchSendText(pairing, client, item.id, item.text)
    }

    private fun dispatchSendText(
        pairing: StoredPairing,
        client: DropLanHttpClient,
        id: String,
        text: String
    ) {
        scope.launch {
            when (val res = client.sendMessage(pairing.deviceToken, id, text)) {
                is ApiResult.Success -> {
                    _uiState.update { state ->
                        state.copy(
                            texts = state.texts.map {
                                if (it.id == id) {
                                    it.copy(status = TextStatus.DELIVERED, error = null)
                                } else {
                                    it
                                }
                            }
                        )
                    }
                }
                is ApiResult.Unauthorized -> {
                    if (PairingClearPolicy.shouldClearOnHttpResult(res)) {
                        clearPairingBecauseForgotten()
                    }
                }
                is ApiResult.PinOrTlsMismatch -> {
                    _uiState.update { state ->
                        state.copy(
                            pinMismatchWarning = res.cause.message,
                            texts = state.texts.map {
                                if (it.id == id) it.copy(status = TextStatus.FAILED, error = "Certificate mismatch") else it
                            }
                        )
                    }
                }
                is ApiResult.HttpError -> {
                    _uiState.update { state ->
                        state.copy(
                            texts = state.texts.map {
                                if (it.id == id) it.copy(status = TextStatus.FAILED, error = res.message) else it
                            }
                        )
                    }
                }
                is ApiResult.NetworkFailure -> {
                    _uiState.update { state ->
                        state.copy(
                            texts = state.texts.map {
                                if (it.id == id) it.copy(status = TextStatus.FAILED, error = "Failed to send") else it
                            }
                        )
                    }
                }
            }
        }
    }

    fun savePushOffer(token: String) {
        val offer = _uiState.value.pushOffers.firstOrNull { it.token == token } ?: return
        val pairing = _uiState.value.pairing ?: return
        val client = httpClient ?: return
        if (offer.saveState == OfferSaveState.SAVING) return

        _uiState.update { state ->
            state.copy(
                pushOffers = state.pushOffers.map {
                    if (it.token == token) it.copy(saveState = OfferSaveState.SAVING, error = null) else it
                }
            )
        }

        scope.launch {
            val savedResult = runCatching {
                DownloadsSaver.saveToDownloads(appContext, offer.name) { out ->
                    kotlinx.coroutines.runBlocking {
                        client.downloadToStream(
                            deviceToken = pairing.deviceToken,
                            relativePath = offer.downloadUrl,
                            output = out,
                            expectedSize = offer.size
                        )
                    }
                }
            }

            savedResult.onFailure { err ->
                _uiState.update { state ->
                    state.copy(
                        pushOffers = state.pushOffers.map {
                            if (it.token == token) {
                                it.copy(
                                    saveState = OfferSaveState.FAILED,
                                    error = err.message ?: "Save failed"
                                )
                            } else {
                                it
                            }
                        }
                    )
                }
            }.onSuccess { (uri, apiRes) ->
                when (apiRes) {
                    is ApiResult.Success -> {
                        _uiState.update { state ->
                            state.copy(
                                pushOffers = state.pushOffers.map {
                                    if (it.token == token) {
                                        it.copy(saveState = OfferSaveState.DOWNLOAD_STARTED, error = null)
                                    } else {
                                        it
                                    }
                                },
                                savedDownloadUris = state.savedDownloadUris + (token to uri),
                                snackMessage = "Saved ${offer.name} to Downloads/DropLAN"
                            )
                        }
                    }
                    is ApiResult.Unauthorized -> {
                        runCatching { appContext.contentResolver.delete(uri, null, null) }
                        if (PairingClearPolicy.shouldClearOnHttpResult(apiRes)) {
                            clearPairingBecauseForgotten()
                        }
                    }
                    is ApiResult.HttpError -> {
                        runCatching { appContext.contentResolver.delete(uri, null, null) }
                        val nextState = if (apiRes.code == 404 || apiRes.code == 410) {
                            OfferSaveState.EXPIRED
                        } else {
                            OfferSaveState.FAILED
                        }
                        _uiState.update { state ->
                            state.copy(
                                pushOffers = state.pushOffers.map {
                                    if (it.token == token) {
                                        it.copy(saveState = nextState, error = apiRes.message)
                                    } else {
                                        it
                                    }
                                }
                            )
                        }
                    }
                    is ApiResult.PinOrTlsMismatch -> {
                        runCatching { appContext.contentResolver.delete(uri, null, null) }
                        _uiState.update { state ->
                            state.copy(
                                pinMismatchWarning = apiRes.cause.message,
                                pushOffers = state.pushOffers.map {
                                    if (it.token == token) {
                                        it.copy(saveState = OfferSaveState.FAILED, error = "Certificate mismatch")
                                    } else {
                                        it
                                    }
                                }
                            )
                        }
                    }
                    is ApiResult.NetworkFailure -> {
                        runCatching { appContext.contentResolver.delete(uri, null, null) }
                        _uiState.update { state ->
                            state.copy(
                                pushOffers = state.pushOffers.map {
                                    if (it.token == token) {
                                        it.copy(saveState = OfferSaveState.FAILED, error = "Download failed")
                                    } else {
                                        it
                                    }
                                }
                            )
                        }
                    }
                }
            }
        }
    }

    fun saveAllOffers(tokens: List<String>) {
        for (token in tokens) {
            savePushOffer(token)
        }
    }

    fun saveMacFile(file: RemoteFileDto) {
        val pairing = _uiState.value.pairing ?: return
        val client = httpClient ?: return
        if (file.id in _uiState.value.savingMacFileIds) return

        _uiState.update { it.copy(savingMacFileIds = it.savingMacFileIds + file.id) }

        scope.launch {
            val savedResult = runCatching {
                DownloadsSaver.saveToDownloads(appContext, file.name) { out ->
                    kotlinx.coroutines.runBlocking {
                        client.downloadToStream(
                            deviceToken = pairing.deviceToken,
                            relativePath = "/api/files/${file.id}/download",
                            output = out,
                            expectedSize = file.size
                        )
                    }
                }
            }

            savedResult.onFailure { err ->
                _uiState.update {
                    it.copy(
                        savingMacFileIds = it.savingMacFileIds - file.id,
                        snackMessage = err.message ?: "Failed to save ${file.name}"
                    )
                }
            }.onSuccess { (uri, apiRes) ->
                when (apiRes) {
                    is ApiResult.Success -> {
                        _uiState.update {
                            it.copy(
                                savingMacFileIds = it.savingMacFileIds - file.id,
                                savedDownloadUris = it.savedDownloadUris + ("file:${file.id}" to uri),
                                snackMessage = "Saved ${file.name} to Downloads/DropLAN"
                            )
                        }
                    }
                    is ApiResult.Unauthorized -> {
                        runCatching { appContext.contentResolver.delete(uri, null, null) }
                        _uiState.update { it.copy(savingMacFileIds = it.savingMacFileIds - file.id) }
                        if (PairingClearPolicy.shouldClearOnHttpResult(apiRes)) {
                            clearPairingBecauseForgotten()
                        }
                    }
                    is ApiResult.PinOrTlsMismatch -> {
                        runCatching { appContext.contentResolver.delete(uri, null, null) }
                        _uiState.update {
                            it.copy(
                                savingMacFileIds = it.savingMacFileIds - file.id,
                                pinMismatchWarning = apiRes.cause.message
                            )
                        }
                    }
                    is ApiResult.HttpError -> {
                        runCatching { appContext.contentResolver.delete(uri, null, null) }
                        _uiState.update {
                            it.copy(
                                savingMacFileIds = it.savingMacFileIds - file.id,
                                snackMessage = apiRes.message
                            )
                        }
                    }
                    is ApiResult.NetworkFailure -> {
                        runCatching { appContext.contentResolver.delete(uri, null, null) }
                        _uiState.update {
                            it.copy(
                                savingMacFileIds = it.savingMacFileIds - file.id,
                                snackMessage = "Connection lost while saving ${file.name}"
                            )
                        }
                    }
                }
            }
        }
    }

    private fun clearPairingBecauseForgotten() {
        reconnectJob?.cancel()
        mdnsDiscovery?.stop()
        mdnsDiscovery = null
        socketClient.disconnect()
        httpClient = null
        for ((_, job) in uploadJobs) job.cancel()
        uploadJobs.clear()
        for ((_, call) in uploadCalls) call.cancel()
        uploadCalls.clear()
        tokenStore.clearPairing()

        _uiState.update {
            DropLanUiState(
                initialized = true,
                pairing = null,
                pairingUiState = PairingUiState.IdleScan,
                connectionState = ConnectionState.STOPPED,
                forgottenNotice = "Removed by Mac. Scan the pairing QR code to connect again."
            )
        }
    }

    private fun mergePendingOffers(dtos: List<PushOfferDto>) {
        _uiState.update { state ->
            val byToken = state.pushOffers.associateBy { it.token }.toMutableMap()
            for (dto in dtos) {
                val prev = byToken[dto.token]
                byToken[dto.token] = prev ?: PushOfferItem(
                    token = dto.token,
                    name = dto.name,
                    size = dto.size,
                    createdAt = dto.createdAt,
                    expiresAt = dto.expiresAt,
                    downloadUrl = dto.downloadUrl
                )
            }
            state.copy(pushOffers = byToken.values.sortedByDescending { parseIsoMs(it.createdAt) })
        }
    }

    private fun mergeSyncedMessages(dtos: List<MessageDto>) {
        _uiState.update { state ->
            val existingById = state.texts.associateBy { it.id }.toMutableMap()
            for (dto in dtos) {
                val dir = if (dto.sender == "mac") TextDirection.FROM_MAC else TextDirection.TO_MAC
                existingById[dto.id] = SharedTextItem(
                    id = dto.id,
                    text = dto.text,
                    direction = dir,
                    createdAtMs = parseIsoMs(dto.createdAt),
                    status = TextStatus.DELIVERED
                )
            }
            state.copy(texts = existingById.values.sortedByDescending { it.createdAtMs })
        }
    }

    private fun upsertIncomingMessage(dto: MessageDto) {
        val dir = if (dto.sender == "mac") TextDirection.FROM_MAC else TextDirection.TO_MAC
        val item = SharedTextItem(
            id = dto.id,
            text = dto.text,
            direction = dir,
            createdAtMs = parseIsoMs(dto.createdAt),
            status = TextStatus.DELIVERED
        )
        _uiState.update { state ->
            val without = state.texts.filterNot { it.id == dto.id }
            state.copy(texts = (listOf(item) + without).sortedByDescending { it.createdAtMs })
        }
    }

    private fun resolveUriSpec(uri: Uri, batchId: String?): UriUploadSpec? {
        var displayName = uri.lastPathSegment ?: "upload"
        var size = -1L

        runCatching {
            appContext.contentResolver.query(
                uri,
                arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
                null,
                null,
                null
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
                        displayName = cursor.getString(nameIdx)
                    }
                    val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                        size = cursor.getLong(sizeIdx)
                    }
                }
            }
        }

        if (size < 0L) {
            size = runCatching {
                appContext.contentResolver.openAssetFileDescriptor(uri, "r")?.use { afd ->
                    afd.length.takeIf { it >= 0L }
                }
            }.getOrNull() ?: 0L
        }

        val safeName = FilenameSanitizer.sanitizeFileName(displayName, "upload")
        val id = UUID.randomUUID().toString().replace("-", "").take(24)
        return UriUploadSpec(
            id = id,
            uri = uri,
            name = safeName,
            size = size,
            batchId = batchId
        )
    }

    private fun httpClientFor(pairing: StoredPairing): DropLanHttpClient {
        val current = httpClient
        if (current != null &&
            current.host == pairing.host &&
            current.port == pairing.port &&
            current.fingerprintBase64Url == pairing.fingerprintBase64Url
        ) {
            return current
        }
        return DropLanHttpClient(
            host = pairing.host,
            port = pairing.port,
            fingerprintBase64Url = pairing.fingerprintBase64Url
        )
    }

    fun destroy() {
        mdnsDiscovery?.stop()
        socketClient.disconnect()
        scope.cancel()
    }
}

private class UriUploadChunkSource(
    private val context: Context,
    private val uri: Uri,
    override val size: Long
) : UploadChunkSource {
    override fun openStreamAt(offset: Long): InputStream {
        val pfd: ParcelFileDescriptor? = runCatching {
            context.contentResolver.openFileDescriptor(uri, "r")
        }.getOrNull()

        if (pfd != null) {
            val fis = FileInputStream(pfd.fileDescriptor)
            try {
                if (offset > 0L) {
                    fis.channel.position(offset)
                }
                return object : InputStream() {
                    override fun read(): Int = fis.read()
                    override fun read(b: ByteArray, off: Int, len: Int): Int = fis.read(b, off, len)
                    override fun close() {
                        try {
                            fis.close()
                        } finally {
                            runCatching { pfd.close() }
                        }
                    }
                }
            } catch (t: Throwable) {
                runCatching { fis.close() }
                runCatching { pfd.close() }
                throw t
            }
        }

        val stream = context.contentResolver.openInputStream(uri)
            ?: throw java.io.IOException("Cannot open file stream for upload")
        var remaining = offset
        val skipBuf = ByteArray(16 * 1024)
        while (remaining > 0L) {
            val skipped = stream.skip(remaining)
            if (skipped > 0L) {
                remaining -= skipped
            } else {
                val read = stream.read(skipBuf, 0, minOf(skipBuf.size.toLong(), remaining).toInt())
                if (read < 0) break
                remaining -= read
            }
        }
        return stream
    }
}
