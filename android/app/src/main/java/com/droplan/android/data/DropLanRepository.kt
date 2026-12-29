package com.droplan.android.data

import android.content.Context
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.os.PowerManager
import android.provider.OpenableColumns
import android.util.Log
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import com.droplan.android.network.ApiResult
import com.droplan.android.network.DeviceNameProvider
import com.droplan.android.network.DiscoveredDropLanServer
import com.droplan.android.network.DropLanHttpClient
import com.droplan.android.network.DropLanSocketClient
import com.droplan.android.network.MdnsDiscovery
import com.droplan.android.network.NetworkMonitor
import com.droplan.android.network.PairUriParser
import com.droplan.android.network.PairingClearPolicy
import com.droplan.android.network.ReconnectAttemptOutcome
import com.droplan.android.network.ReconnectController
import com.droplan.android.network.SocketEvent
import com.droplan.android.network.UploadChunkSource
import com.droplan.android.network.UploadFailureDecision
import com.droplan.android.network.UploadRetryCoordinator
import com.droplan.android.network.UploadSpeedTracker
import com.droplan.android.security.DisconnectOrigin
import com.droplan.android.security.FilenameSanitizer
import com.droplan.android.security.KeystoreTokenStore
import com.droplan.android.service.DropLanConnectionService
import com.droplan.android.service.TransferNotificationManager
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
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.Call

data class DropLanUiState(
    val initialized: Boolean = false,
    val pairing: StoredPairing? = null,
    val savedPairings: List<StoredPairing> = emptyList(),
    val showQrScanner: Boolean = false,
    val pairingUiState: PairingUiState = PairingUiState.IdleScan,
    val connectionState: ConnectionState = ConnectionState.CONNECTING,
    val macName: String = "Mac",
    val pinMismatchWarning: String? = null,
    val forgottenNotice: String? = null,
    val isBatteryOptimizationIgnored: Boolean = true,
    val batteryPromptDismissed: Boolean = false,
    val pushOffers: List<PushOfferItem> = emptyList(),
    val uploads: List<UploadTransferItem> = emptyList(),
    val texts: List<SharedTextItem> = emptyList(),
    val macFiles: List<RemoteFileDto> = emptyList(),
    val macFilesLoading: Boolean = false,
    val macFilesError: String? = null,
    val savingMacFileIds: Set<String> = emptySet(),
    val savedDownloadUris: Map<String, Uri> = emptyMap(),
    val pendingShare: ParsedSharePayload? = null,
    val shareNavigationTick: Int = 0,
    val pairingSucceededTick: Int = 0,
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
    private val transferNotifier = TransferNotificationManager(appContext)
    private var httpClient: DropLanHttpClient? = null
    private var mdnsDiscovery: MdnsDiscovery? = null
    private var networkMonitor: NetworkMonitor? = null
    private var pairingPollJob: Job? = null
    private var reconnectJob: Job? = null
    private var lifecycleRegistered = false
    @Volatile
    private var hasBaselineSyncCompleted = false

    private val lifecycleObserver = object : DefaultLifecycleObserver {
        override fun onStart(owner: LifecycleOwner) {
            onAppForeground()
        }

        override fun onStop(owner: LifecycleOwner) {
            transferNotifier.setUiVisible(false)
        }
    }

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
        val saved = tokenStore.loadSavedPairings()
        val disconnectOrigin = tokenStore.loadDisconnectOrigin()
        val initialConnectionState = when {
            existing == null -> ConnectionState.STOPPED
            disconnectOrigin == DisconnectOrigin.MAC -> ConnectionState.DISCONNECTED_BY_MAC
            disconnectOrigin == DisconnectOrigin.USER -> ConnectionState.DISCONNECTED_BY_USER
            else -> ConnectionState.CONNECTING
        }

        _uiState.update {
            it.copy(
                initialized = true,
                pairing = existing,
                savedPairings = saved,
                showQrScanner = false,
                macName = existing?.macName ?: "Mac",
                connectionState = initialConnectionState,
                isBatteryOptimizationIgnored = checkBatteryOptimizationIgnored()
            )
        }

        registerProcessLifecycleObserver()
        transferNotifier.ensureChannel()

        if (existing != null && disconnectOrigin == DisconnectOrigin.NONE) {
            startConnectedSession(existing)
        }
    }

    fun setScreenUiVisible(visible: Boolean) {
        transferNotifier.setUiVisible(visible)
    }

    private fun registerProcessLifecycleObserver() {
        if (lifecycleRegistered) return
        runCatching {
            ProcessLifecycleOwner.get().lifecycle.addObserver(lifecycleObserver)
            lifecycleRegistered = true
        }
    }

    fun refreshBatteryOptimizationStatus() {
        _uiState.update {
            it.copy(isBatteryOptimizationIgnored = checkBatteryOptimizationIgnored())
        }
    }

    fun dismissBatteryPrompt() {
        _uiState.update { it.copy(batteryPromptDismissed = true) }
    }

    private fun checkBatteryOptimizationIgnored(): Boolean {
        val pm = appContext.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return true
        return runCatching { pm.isIgnoringBatteryOptimizations(appContext.packageName) }.getOrDefault(true)
    }

    private fun onAppForeground() {
        refreshBatteryOptimizationStatus()
        val state = _uiState.value
        val pairing = state.pairing ?: return
        if (state.connectionState == ConnectionState.DISCONNECTED_BY_MAC ||
            state.connectionState == ConnectionState.DISCONNECTED_BY_USER
        ) {
            return
        }

        DropLanConnectionService.start(appContext)
        if (state.connectionState == ConnectionState.RECONNECTING ||
            state.connectionState == ConnectionState.UNREACHABLE
        ) {
            val nextConnState = reconnectController.restartUnreachableTimer()
            _uiState.update { it.copy(connectionState = nextConnState) }
            retryReconnectNow()
        } else if (state.connectionState == ConnectionState.STOPPED) {
            startConnectedSession(pairing)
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

    fun dismissPendingShare() {
        _uiState.update { it.copy(pendingShare = null) }
    }

    fun enqueueShare(payload: ParsedSharePayload) {
        if (payload.isEmpty) return
        val state = _uiState.value
        val canSendNow = state.pairing != null &&
            state.connectionState != ConnectionState.DISCONNECTED_BY_MAC &&
            state.connectionState != ConnectionState.DISCONNECTED_BY_USER
        if (canSendNow) {
            _uiState.update {
                it.copy(
                    pendingShare = null,
                    showQrScanner = false,
                    shareNavigationTick = it.shareNavigationTick + 1
                )
            }
            dispatchSharePayload(payload)
        } else {
            _uiState.update {
                it.copy(
                    pendingShare = payload,
                    shareNavigationTick = it.shareNavigationTick + 1
                )
            }
        }
    }

    private fun flushPendingShareIfReady() {
        val state = _uiState.value
        val pending = state.pendingShare ?: return
        if (state.pairing == null) return
        if (state.connectionState == ConnectionState.DISCONNECTED_BY_MAC ||
            state.connectionState == ConnectionState.DISCONNECTED_BY_USER
        ) {
            return
        }
        _uiState.update {
            it.copy(
                pendingShare = null,
                shareNavigationTick = it.shareNavigationTick + 1
            )
        }
        dispatchSharePayload(pending)
    }

    private fun dispatchSharePayload(payload: ParsedSharePayload) {
        if (payload.uris.isNotEmpty()) {
            sendFiles(payload.uris)
        }
        if (!payload.text.isNullOrBlank()) {
            sendText(payload.text)
        }
    }

    fun startPairing(rawUri: String) {
        val parsed = PairUriParser.parse(rawUri).getOrElse { err ->
            _uiState.update {
                it.copy(pairingUiState = PairingUiState.Error(err.message ?: "Invalid QR code"))
            }
            return
        }
        startPairing(parsed)
    }

    fun startPairing(parsed: PairUriData) {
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
                            val prevServerId = _uiState.value.pairing?.serverId
                            val isSwitchingMac = prevServerId != null && prevServerId != pairing.serverId
                            tokenStore.savePairing(pairing)
                            tokenStore.saveDisconnectOrigin(DisconnectOrigin.NONE)
                            val updatedSaved = tokenStore.loadSavedPairings()
                            if (isSwitchingMac) {
                                hasBaselineSyncCompleted = false
                                transferNotifier.resetAll()
                            }
                            _uiState.update { state ->
                                state.copy(
                                    pairing = pairing,
                                    savedPairings = updatedSaved,
                                    showQrScanner = false,
                                    macName = pairing.macName,
                                    pairingUiState = PairingUiState.IdleScan,
                                    connectionState = ConnectionState.CONNECTING,
                                    pairingSucceededTick = state.pairingSucceededTick + 1,
                                    pinMismatchWarning = null,
                                    pushOffers = if (isSwitchingMac) emptyList() else state.pushOffers,
                                    uploads = if (isSwitchingMac) emptyList() else state.uploads,
                                    texts = if (isSwitchingMac) emptyList() else state.texts,
                                    macFiles = if (isSwitchingMac) emptyList() else state.macFiles,
                                    savedDownloadUris = if (isSwitchingMac) emptyMap() else state.savedDownloadUris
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
        networkMonitor?.stop()
        reconnectController.resetBackoff()

        val client = httpClientFor(pairing)
        httpClient = client

        DropLanConnectionService.start(appContext)

        mdnsDiscovery = MdnsDiscovery(appContext, pairing.serverId) { discovered ->
            onMdnsDiscovered(discovered)
        }.also { it.start() }

        networkMonitor = NetworkMonitor(
            context = appContext,
            onNetworkAvailable = { onNetworkChanged() }
        ).also { it.start() }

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

    private fun onNetworkChanged() {
        val state = _uiState.value
        if (state.pairing == null) return
        if (state.connectionState == ConnectionState.DISCONNECTED_BY_MAC ||
            state.connectionState == ConnectionState.DISCONNECTED_BY_USER
        ) {
            return
        }
        Log.i(TAG, "Network changed; state=${state.connectionState}")
        if (state.connectionState != ConnectionState.ONLINE) {
            reconnectController.onNetworkChangedResetBackoff()
            retryReconnectNow()
        }
    }

    fun disconnectByUser() {
        handleDisconnected(DisconnectOrigin.USER)
    }

    fun openQrScanner() {
        _uiState.update {
            it.copy(
                showQrScanner = true,
                pairingUiState = PairingUiState.IdleScan
            )
        }
    }

    fun closeQrScanner() {
        pairingPollJob?.cancel()
        pairingPollJob = null
        _uiState.update {
            it.copy(
                showQrScanner = false,
                pairingUiState = PairingUiState.IdleScan
            )
        }
    }

    fun pairNewMac() {
        if (_uiState.value.pairing != null) {
            handleDisconnected(DisconnectOrigin.USER)
        }
        openQrScanner()
    }

    fun reconnectToSavedMac(serverId: String) {
        val savedList = tokenStore.loadSavedPairings()
        val target = savedList.firstOrNull { it.serverId == serverId } ?: return
        val prevServerId = _uiState.value.pairing?.serverId
        val isSwitchingMac = prevServerId != null && prevServerId != target.serverId

        tokenStore.savePairing(target)
        tokenStore.saveDisconnectOrigin(DisconnectOrigin.NONE)
        val refreshedSaved = tokenStore.loadSavedPairings()

        if (isSwitchingMac) {
            hasBaselineSyncCompleted = false
            transferNotifier.resetAll()
        }

        _uiState.update { state ->
            state.copy(
                pairing = target,
                savedPairings = refreshedSaved,
                showQrScanner = false,
                macName = target.macName,
                connectionState = ConnectionState.CONNECTING,
                pinMismatchWarning = null,
                forgottenNotice = null,
                pushOffers = if (isSwitchingMac) emptyList() else state.pushOffers,
                uploads = if (isSwitchingMac) emptyList() else state.uploads,
                texts = if (isSwitchingMac) emptyList() else state.texts,
                macFiles = if (isSwitchingMac) emptyList() else state.macFiles,
                savedDownloadUris = if (isSwitchingMac) emptyMap() else state.savedDownloadUris
            )
        }
        startConnectedSession(target)
    }

    fun removeSavedMac(serverId: String) {
        val isRemovingActive = _uiState.value.pairing?.serverId == serverId
        if (isRemovingActive) {
            reconnectJob?.cancel()
            reconnectJob = null
            mdnsDiscovery?.stop()
            mdnsDiscovery = null
            networkMonitor?.stop()
            networkMonitor = null
            socketClient.disconnect()
            httpClient = null
            for ((_, job) in uploadJobs) job.cancel()
            uploadJobs.clear()
            for ((_, call) in uploadCalls) call.cancel()
            uploadCalls.clear()
            hasBaselineSyncCompleted = false
            transferNotifier.resetAll()
            DropLanConnectionService.stop(appContext)
        }
        val remaining = tokenStore.removeSavedPairing(serverId)
        _uiState.update { state ->
            if (isRemovingActive) {
                state.copy(
                    pairing = null,
                    savedPairings = remaining,
                    showQrScanner = remaining.isEmpty(),
                    macName = remaining.firstOrNull()?.macName ?: "Mac",
                    connectionState = ConnectionState.STOPPED,
                    pushOffers = emptyList(),
                    uploads = emptyList(),
                    texts = emptyList(),
                    macFiles = emptyList(),
                    savedDownloadUris = emptyMap()
                )
            } else {
                state.copy(
                    savedPairings = remaining,
                    showQrScanner = remaining.isEmpty() && state.pairing == null
                )
            }
        }
    }

    fun reconnectManually() {
        val targetId = _uiState.value.pairing?.serverId ?: _uiState.value.savedPairings.firstOrNull()?.serverId ?: return
        reconnectToSavedMac(targetId)
    }

    private fun handleDisconnected(origin: DisconnectOrigin) {
        val currentState = _uiState.value
        if (currentState.pairing == null) return

        tokenStore.saveDisconnectOrigin(origin)
        reconnectJob?.cancel()
        reconnectJob = null
        mdnsDiscovery?.stop()
        mdnsDiscovery = null
        networkMonitor?.stop()
        networkMonitor = null
        socketClient.disconnect()

        for ((_, job) in uploadJobs) job.cancel()
        uploadJobs.clear()
        for ((_, call) in uploadCalls) call.cancel()
        uploadCalls.clear()

        val targetConnState = if (origin == DisconnectOrigin.MAC) {
            ConnectionState.DISCONNECTED_BY_MAC
        } else {
            ConnectionState.DISCONNECTED_BY_USER
        }

        _uiState.update { state ->
            state.copy(
                connectionState = targetConnState,
                pinMismatchWarning = null,
                uploads = state.uploads.map { item ->
                    if (item.status == UploadStatus.UPLOADING ||
                        item.status == UploadStatus.WAITING_FOR_CONNECTION
                    ) {
                        item.copy(status = UploadStatus.CANCELLED, speedBps = 0L, error = null)
                    } else {
                        item
                    }
                }
            )
        }
        DropLanConnectionService.stop(appContext)
    }

    private fun onMdnsDiscovered(discovered: DiscoveredDropLanServer) {
        val currentState = _uiState.value
        val current = currentState.pairing ?: return
        if (currentState.connectionState == ConnectionState.DISCONNECTED_BY_MAC ||
            currentState.connectionState == ConnectionState.DISCONNECTED_BY_USER
        ) {
            return
        }
        if (!reconnectController.onMdnsDiscovered(current, discovered)) return
        if (currentState.connectionState == ConnectionState.RECONNECTING ||
            currentState.connectionState == ConnectionState.UNREACHABLE
        ) {
            retryReconnectNow()
        }
    }

    fun retryReconnectNow() {
        val state = _uiState.value
        val current = state.pairing ?: return
        if (state.connectionState == ConnectionState.DISCONNECTED_BY_MAC ||
            state.connectionState == ConnectionState.DISCONNECTED_BY_USER
        ) {
            return
        }
        reconnectJob?.cancel()
        reconnectJob = scope.launch {
            runReconnectLoop(current, immediate = true)
        }
    }

    private fun scheduleReconnectLoop() {
        val state = _uiState.value
        val current = state.pairing ?: return
        if (state.connectionState == ConnectionState.DISCONNECTED_BY_MAC ||
            state.connectionState == ConnectionState.DISCONNECTED_BY_USER
        ) {
            return
        }
        if (reconnectJob?.isActive == true) return
        reconnectJob = scope.launch {
            runReconnectLoop(current, immediate = false)
        }
    }

    private suspend fun runReconnectLoop(initial: StoredPairing, immediate: Boolean) {
        var current = initial
        var first = immediate
        while (scope.isActive && _uiState.value.pairing != null) {
            val curConn = _uiState.value.connectionState
            if (curConn == ConnectionState.DISCONNECTED_BY_MAC ||
                curConn == ConnectionState.DISCONNECTED_BY_USER
            ) {
                return
            }
            if (!first) {
                val delayMs = reconnectController.currentBackoffDelayMs()
                delay(delayMs)
            }
            first = false
            if (_uiState.value.pairing == null) return
            val postDelayConn = _uiState.value.connectionState
            if (postDelayConn == ConnectionState.DISCONNECTED_BY_MAC ||
                postDelayConn == ConnectionState.DISCONNECTED_BY_USER
            ) {
                return
            }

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
                        flushPendingShareIfReady()
                    }
                    is SocketEvent.Disconnected -> {
                        val cur = _uiState.value
                        if (cur.pairing != null &&
                            cur.connectionState != ConnectionState.DISCONNECTED_BY_MAC &&
                            cur.connectionState != ConnectionState.DISCONNECTED_BY_USER
                        ) {
                            reconnectController.markDropped()
                            _uiState.update { it.copy(connectionState = ConnectionState.RECONNECTING) }
                            scheduleReconnectLoop()
                        }
                    }
                    is SocketEvent.ConnectError -> {
                        val cur = _uiState.value
                        if (cur.pairing != null &&
                            cur.connectionState != ConnectionState.DISCONNECTED_BY_MAC &&
                            cur.connectionState != ConnectionState.DISCONNECTED_BY_USER
                        ) {
                            reconnectController.markDropped()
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
                        var insertedNew = false
                        var macNameSnapshot = _uiState.value.macName
                        _uiState.update { state ->
                            macNameSnapshot = state.macName
                            val existingIdx = state.pushOffers.indexOfFirst { it.token == incoming.token }
                            val next = if (existingIdx >= 0) {
                                state.pushOffers
                            } else {
                                insertedNew = true
                                listOf(incoming) + state.pushOffers
                            }
                            state.copy(pushOffers = next)
                        }
                        if (insertedNew) {
                            transferNotifier.notifyIncomingFiles(macNameSnapshot, listOf(incoming.name))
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
                        val isNewFromMac = event.message.sender == "mac" &&
                            _uiState.value.texts.none { it.id == event.message.id }
                        upsertIncomingMessage(event.message)
                        if (isNewFromMac) {
                            transferNotifier.notifyIncomingTexts(
                                _uiState.value.macName,
                                listOf(event.message.text)
                            )
                        }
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
                        } else if (event.reason == "disconnected") {
                            handleDisconnected(DisconnectOrigin.MAC)
                        }
                    }
                }
            }
        }
    }

    private suspend fun syncAll(pairing: StoredPairing, client: DropLanHttpClient) {
        val notifyNew = hasBaselineSyncCompleted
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
            is ApiResult.Success -> mergePendingOffers(pendingRes.value.pushes, notifyNew)
            is ApiResult.Unauthorized -> {
                if (PairingClearPolicy.shouldClearOnHttpResult(pendingRes)) {
                    clearPairingBecauseForgotten()
                    return
                }
            }
            else -> Unit
        }

        when (val msgRes = client.getMessages(pairing.deviceToken)) {
            is ApiResult.Success -> mergeSyncedMessages(msgRes.value.messages, notifyNew)
            is ApiResult.Unauthorized -> {
                if (PairingClearPolicy.shouldClearOnHttpResult(msgRes)) {
                    clearPairingBecauseForgotten()
                    return
                }
            }
            else -> Unit
        }

        hasBaselineSyncCompleted = true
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
        if (specs.isEmpty()) {
            _uiState.update { it.copy(snackMessage = "Couldn't read shared file") }
            return
        }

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
            val retryCoordinator = UploadRetryCoordinator()
            val speedTracker = UploadSpeedTracker()
            var attemptProbe = probeExisting
            var maxSentBytes = 0L

            while (isActive) {
                val curItem = _uiState.value.uploads.firstOrNull { it.id == spec.id }
                if (curItem == null || curItem.status == UploadStatus.CANCELLED) return@launch

                val conn = _uiState.value.connectionState
                if (conn == ConnectionState.DISCONNECTED_BY_MAC ||
                    conn == ConnectionState.DISCONNECTED_BY_USER
                ) {
                    return@launch
                }

                // Wait offline without burning retry budget (up to 10 minutes total wait)
                if (conn == ConnectionState.RECONNECTING || conn == ConnectionState.UNREACHABLE) {
                    _uiState.update { state ->
                        state.copy(
                            uploads = state.uploads.map {
                                if (it.id == spec.id && it.status != UploadStatus.CANCELLED) {
                                    it.copy(status = UploadStatus.WAITING_FOR_CONNECTION, speedBps = 0L, error = null)
                                } else {
                                    it
                                }
                            }
                        )
                    }
                    val remainingWaitMs =
                        (UploadRetryCoordinator.MAX_OFFLINE_WAIT_MS - retryCoordinator.currentWaitingElapsedMs())
                            .coerceAtLeast(1L)
                    val resumedState = withTimeoutOrNull(remainingWaitMs) {
                        _uiState.first { state ->
                            state.connectionState == ConnectionState.ONLINE ||
                                state.connectionState == ConnectionState.DISCONNECTED_BY_MAC ||
                                state.connectionState == ConnectionState.DISCONNECTED_BY_USER ||
                                state.uploads.none { it.id == spec.id } ||
                                state.uploads.firstOrNull { it.id == spec.id }?.status == UploadStatus.CANCELLED
                        }
                    }
                    if (resumedState == null || retryCoordinator.isWaitExpired()) {
                        _uiState.update { state ->
                            state.copy(
                                uploads = state.uploads.map {
                                    if (it.id == spec.id && it.status != UploadStatus.CANCELLED) {
                                        it.copy(
                                            status = UploadStatus.FAILED,
                                            speedBps = 0L,
                                            error = "Timed out waiting for connection"
                                        )
                                    } else {
                                        it
                                    }
                                }
                            )
                        }
                        return@launch
                    }
                    val afterWaitItem = resumedState.uploads.firstOrNull { it.id == spec.id }
                    if (afterWaitItem == null ||
                        afterWaitItem.status == UploadStatus.CANCELLED ||
                        resumedState.connectionState == ConnectionState.DISCONNECTED_BY_MAC ||
                        resumedState.connectionState == ConnectionState.DISCONNECTED_BY_USER
                    ) {
                        return@launch
                    }
                    retryCoordinator.onConnectionRestored()
                    attemptProbe = true
                }

                speedTracker.reset()
                _uiState.update { state ->
                    state.copy(
                        uploads = state.uploads.map {
                            if (it.id == spec.id && it.status != UploadStatus.CANCELLED) {
                                it.copy(status = UploadStatus.UPLOADING, error = null)
                            } else {
                                it
                            }
                        }
                    )
                }

                val result = client.uploadFileChunked(
                    deviceToken = pairing.deviceToken,
                    uploadId = spec.id,
                    rawFileName = spec.name,
                    source = source,
                    probeExisting = attemptProbe,
                    onCallCreated = { call -> uploadCalls[spec.id] = call },
                    onProgress = { sentBytes, totalBytes ->
                        if (sentBytes > maxSentBytes) {
                            maxSentBytes = sentBytes
                            retryCoordinator.onChunkProgressResetOnlineRetries()
                        }
                        val bps = speedTracker.record(sentBytes)
                        val isTerminal = sentBytes >= totalBytes
                        if (speedTracker.shouldEmitUi(isTerminal)) {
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

                when (result) {
                    is ApiResult.Success -> {
                        uploadJobs.remove(spec.id)
                        _uiState.update { state ->
                            state.copy(
                                uploads = state.uploads.map {
                                    if (it.id == spec.id) {
                                        it.copy(
                                            name = result.value.name,
                                            sentBytes = result.value.size,
                                            pct = 100,
                                            speedBps = 0L,
                                            status = UploadStatus.DELIVERED,
                                            error = null
                                        )
                                    } else {
                                        it
                                    }
                                }
                            )
                        }
                        return@launch
                    }
                    else -> {
                        if (_uiState.value.uploads.firstOrNull { it.id == spec.id }?.status == UploadStatus.CANCELLED) {
                            uploadJobs.remove(spec.id)
                            return@launch
                        }
                        val isOnline = _uiState.value.connectionState == ConnectionState.ONLINE
                        when (val decision = retryCoordinator.evaluateFailure(result, isOnline)) {
                            is UploadFailureDecision.ClearPairingUnauthorized -> {
                                uploadJobs.remove(spec.id)
                                if (PairingClearPolicy.shouldClearOnHttpResult(result)) {
                                    clearPairingBecauseForgotten()
                                }
                                return@launch
                            }
                            is UploadFailureDecision.PinMismatch -> {
                                uploadJobs.remove(spec.id)
                                _uiState.update { state ->
                                    state.copy(
                                        pinMismatchWarning = decision.message,
                                        uploads = state.uploads.map {
                                            if (it.id == spec.id) {
                                                it.copy(
                                                    status = UploadStatus.FAILED,
                                                    speedBps = 0L,
                                                    error = "Certificate mismatch"
                                                )
                                            } else {
                                                it
                                            }
                                        }
                                    )
                                }
                                return@launch
                            }
                            is UploadFailureDecision.FailTerminal -> {
                                uploadJobs.remove(spec.id)
                                _uiState.update { state ->
                                    state.copy(
                                        uploads = state.uploads.map {
                                            if (it.id == spec.id && it.status != UploadStatus.CANCELLED) {
                                                it.copy(
                                                    status = UploadStatus.FAILED,
                                                    speedBps = 0L,
                                                    error = decision.message
                                                )
                                            } else {
                                                it
                                            }
                                        }
                                    )
                                }
                                return@launch
                            }
                            is UploadFailureDecision.WaitForConnection -> {
                                attemptProbe = true
                                _uiState.update { state ->
                                    state.copy(
                                        uploads = state.uploads.map {
                                            if (it.id == spec.id && it.status != UploadStatus.CANCELLED) {
                                                it.copy(
                                                    status = UploadStatus.WAITING_FOR_CONNECTION,
                                                    speedBps = 0L,
                                                    error = null
                                                )
                                            } else {
                                                it
                                            }
                                        }
                                    )
                                }
                                val remainingWaitMs =
                                    (UploadRetryCoordinator.MAX_OFFLINE_WAIT_MS - retryCoordinator.currentWaitingElapsedMs())
                                        .coerceAtLeast(1L)
                                val resumed = withTimeoutOrNull(remainingWaitMs) {
                                    _uiState.first { state ->
                                        state.connectionState == ConnectionState.ONLINE ||
                                            state.connectionState == ConnectionState.DISCONNECTED_BY_MAC ||
                                            state.connectionState == ConnectionState.DISCONNECTED_BY_USER ||
                                            state.uploads.firstOrNull { it.id == spec.id }?.status == UploadStatus.CANCELLED
                                    }
                                }
                                if (resumed == null) {
                                    uploadJobs.remove(spec.id)
                                    _uiState.update { state ->
                                        state.copy(
                                            uploads = state.uploads.map {
                                                if (it.id == spec.id && it.status != UploadStatus.CANCELLED) {
                                                    it.copy(
                                                        status = UploadStatus.FAILED,
                                                        speedBps = 0L,
                                                        error = "Timed out waiting for connection"
                                                    )
                                                } else {
                                                    it
                                                }
                                            }
                                        )
                                    }
                                    return@launch
                                }
                                retryCoordinator.onConnectionRestored()
                            }
                            is UploadFailureDecision.RetryWithBackoff -> {
                                attemptProbe = true
                                _uiState.update { state ->
                                    state.copy(
                                        uploads = state.uploads.map {
                                            if (it.id == spec.id) it.copy(speedBps = 0L) else it
                                        }
                                    )
                                }
                                delay(decision.delayMs)
                            }
                        }
                    }
                }
            }
            uploadJobs.remove(spec.id)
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
            val savedResult = withContext(Dispatchers.IO) {
                runCatching {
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
        val forgottenServerId = _uiState.value.pairing?.serverId
        hasBaselineSyncCompleted = false
        transferNotifier.resetAll()
        reconnectJob?.cancel()
        reconnectJob = null
        mdnsDiscovery?.stop()
        mdnsDiscovery = null
        networkMonitor?.stop()
        networkMonitor = null
        socketClient.disconnect()
        httpClient = null
        for ((_, job) in uploadJobs) job.cancel()
        uploadJobs.clear()
        for ((_, call) in uploadCalls) call.cancel()
        uploadCalls.clear()
        val remaining = if (forgottenServerId != null) {
            tokenStore.removeSavedPairing(forgottenServerId)
        } else {
            tokenStore.clearPairing()
            tokenStore.loadSavedPairings()
        }
        DropLanConnectionService.stop(appContext)

        _uiState.update {
            DropLanUiState(
                initialized = true,
                pairing = null,
                savedPairings = remaining,
                showQrScanner = remaining.isEmpty(),
                pairingUiState = PairingUiState.IdleScan,
                connectionState = ConnectionState.STOPPED,
                forgottenNotice = "Removed by Mac. Scan the pairing QR code to connect again.",
                isBatteryOptimizationIgnored = checkBatteryOptimizationIgnored()
            )
        }
    }

    private fun mergePendingOffers(dtos: List<PushOfferDto>, notifyNew: Boolean) {
        val newlyArrivedNames = mutableListOf<String>()
        var macNameSnapshot = _uiState.value.macName
        _uiState.update { state ->
            macNameSnapshot = state.macName
            val byToken = state.pushOffers.associateBy { it.token }.toMutableMap()
            for (dto in dtos) {
                val prev = byToken[dto.token]
                if (prev == null && notifyNew) {
                    newlyArrivedNames.add(dto.name)
                }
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
        if (newlyArrivedNames.isNotEmpty()) {
            transferNotifier.notifyIncomingFiles(macNameSnapshot, newlyArrivedNames)
        }
    }

    private fun mergeSyncedMessages(dtos: List<MessageDto>, notifyNew: Boolean) {
        val newlyArrivedTexts = mutableListOf<String>()
        var macNameSnapshot = _uiState.value.macName
        _uiState.update { state ->
            macNameSnapshot = state.macName
            val existingById = state.texts.associateBy { it.id }.toMutableMap()
            for (dto in dtos) {
                val dir = if (dto.sender == "mac") TextDirection.FROM_MAC else TextDirection.TO_MAC
                if (notifyNew && dto.sender == "mac" && dto.id !in existingById) {
                    newlyArrivedTexts.add(dto.text)
                }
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
        if (newlyArrivedTexts.isNotEmpty()) {
            transferNotifier.notifyIncomingTexts(macNameSnapshot, newlyArrivedTexts)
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
        if (lifecycleRegistered) {
            runCatching {
                ProcessLifecycleOwner.get().lifecycle.removeObserver(lifecycleObserver)
            }
            lifecycleRegistered = false
        }
        networkMonitor?.stop()
        mdnsDiscovery?.stop()
        socketClient.disconnect()
        DropLanConnectionService.stop(appContext)
        scope.cancel()
    }

    companion object {
        private const val TAG = "DropLanRepo"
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
