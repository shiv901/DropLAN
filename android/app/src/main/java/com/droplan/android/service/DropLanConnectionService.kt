package com.droplan.android.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.droplan.android.DropLanApp
import com.droplan.android.MainActivity
import com.droplan.android.R
import com.droplan.android.data.ConnectionState
import com.droplan.android.data.DropLanUiState
import com.droplan.android.data.OfferSaveState
import com.droplan.android.data.UploadStatus
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

/**
 * Connected-device foreground service that keeps the paired Mac connection
 * and active transfers alive with a calm ongoing notification + Disconnect action.
 * Wake and Wi-Fi locks are held strictly during active upload/download I/O and released when idle.
 */
class DropLanConnectionService : Service() {
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var observerJob: Job? = null

    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null

    override fun onCreate() {
        super.onCreate()
        ensureChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val repo = (application as DropLanApp).repository

        if (intent?.action == ACTION_DISCONNECT) {
            Log.i(TAG, "User tapped Disconnect in notification")
            repo.disconnectByUser()
            releaseTransferLocks()
            stopForegroundCompat()
            stopSelf()
            return START_NOT_STICKY
        }

        val state = repo.uiState.value
        if (state.pairing == null ||
            state.connectionState == ConnectionState.DISCONNECTED_BY_MAC ||
            state.connectionState == ConnectionState.DISCONNECTED_BY_USER
        ) {
            stopSelf()
            return START_NOT_STICKY
        }

        promoteToForeground(buildNotification(state))

        if (observerJob == null) {
            observerJob = serviceScope.launch {
                repo.uiState.collectLatest { current ->
                    if (current.pairing == null ||
                        current.connectionState == ConnectionState.DISCONNECTED_BY_MAC ||
                        current.connectionState == ConnectionState.DISCONNECTED_BY_USER
                    ) {
                        releaseTransferLocks()
                        stopForegroundCompat()
                        stopSelf()
                        return@collectLatest
                    }
                    updateTransferLocks(hasActiveTransferIo(current))
                    notifyUpdated(current)
                }
            }
        }

        return START_NOT_STICKY
    }

    override fun onDestroy() {
        observerJob?.cancel()
        observerJob = null
        releaseTransferLocks()
        serviceScope.cancel()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun promoteToForeground(notification: Notification) {
        val fgsType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
        } else {
            0
        }
        runCatching {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, fgsType)
        }.onFailure { err ->
            Log.w(TAG, "Unable to promote foreground service: ${err.message}")
            stopSelf()
        }
    }

    private fun stopForegroundCompat() {
        runCatching {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        }
    }

    private fun ensureChannel() {
        val mgr = getSystemService(NotificationManager::class.java) ?: return
        if (mgr.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "DropLAN connection",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Keeps your paired Mac connection and file transfers active"
            setShowBadge(false)
            enableLights(false)
            enableVibration(false)
            setSound(null, null)
        }
        mgr.createNotificationChannel(channel)
    }

    private fun notifyUpdated(state: DropLanUiState) {
        val mgr = getSystemService(NotificationManager::class.java) ?: return
        runCatching {
            mgr.notify(NOTIFICATION_ID, buildNotification(state))
        }
    }

    private fun buildNotification(state: DropLanUiState): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val openPending = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val disconnectIntent = Intent(this, DropLanConnectionService::class.java).apply {
            action = ACTION_DISCONNECT
        }
        val disconnectPending = PendingIntent.getService(
            this,
            1,
            disconnectIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_droplan)
            .setContentTitle("DropLAN")
            .setContentText(formatStatusLine(state))
            .setOngoing(true)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(openPending)
            .addAction(0, "Disconnect", disconnectPending)
            .build()
    }

    private fun updateTransferLocks(activeTransferIo: Boolean) {
        if (activeTransferIo) {
            acquireTransferLocks()
        } else {
            releaseTransferLocks()
        }
    }

    @Suppress("WakelockTimeout")
    private fun acquireTransferLocks() {
        if (wakeLock?.isHeld != true) {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
            if (pm != null) {
                val wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "DropLAN:TransferWakeLock")
                wl.setReferenceCounted(false)
                // Safety ceiling of 60 min per continuous transfer window; released as soon as done
                wl.acquire(TRANSFER_LOCK_TIMEOUT_MS)
                wakeLock = wl
            }
        }
        if (wifiLock?.isHeld != true) {
            val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            if (wm != null) {
                val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                } else {
                    @Suppress("DEPRECATION")
                    WifiManager.WIFI_MODE_FULL_HIGH_PERF
                }
                val lock = wm.createWifiLock(mode, "DropLAN:TransferWifiLock")
                lock.setReferenceCounted(false)
                lock.acquire()
                wifiLock = lock
            }
        }
    }

    private fun releaseTransferLocks() {
        runCatching {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        }
        wakeLock = null
        runCatching {
            if (wifiLock?.isHeld == true) wifiLock?.release()
        }
        wifiLock = null
    }

    companion object {
        private const val TAG = "DropLanFGS"
        private const val CHANNEL_ID = "droplan_connection"
        private const val NOTIFICATION_ID = 1001
        private const val ACTION_DISCONNECT = "com.droplan.android.action.DISCONNECT"
        private const val TRANSFER_LOCK_TIMEOUT_MS = 60 * 60 * 1_000L

        fun start(context: Context) {
            val intent = Intent(context.applicationContext, DropLanConnectionService::class.java)
            runCatching {
                ContextCompat.startForegroundService(context.applicationContext, intent)
            }.onFailure { err ->
                Log.w(TAG, "Cannot start connectedDevice service yet: ${err.message}")
            }
        }

        fun stop(context: Context) {
            val intent = Intent(context.applicationContext, DropLanConnectionService::class.java)
            runCatching {
                context.applicationContext.stopService(intent)
            }
        }

        fun hasActiveTransferIo(state: DropLanUiState): Boolean {
            val uploading = state.uploads.any { it.status == UploadStatus.UPLOADING }
            val savingPush = state.pushOffers.any { it.saveState == OfferSaveState.SAVING }
            val savingMac = state.savingMacFileIds.isNotEmpty()
            return uploading || savingPush || savingMac
        }

        fun formatStatusLine(state: DropLanUiState): String {
            val activeUploads = state.uploads.count { it.status == UploadStatus.UPLOADING }
            val waitingUploads = state.uploads.count { it.status == UploadStatus.WAITING_FOR_CONNECTION }
            val activeSaves = state.pushOffers.count { it.saveState == OfferSaveState.SAVING } +
                state.savingMacFileIds.size

            return when (state.connectionState) {
                ConnectionState.ONLINE -> when {
                    activeUploads > 0 && activeSaves > 0 ->
                        "Transferring ${activeUploads + activeSaves} files with ${state.macName}"
                    activeUploads > 0 ->
                        if (activeUploads == 1) "Sending 1 file to ${state.macName}"
                        else "Sending $activeUploads files to ${state.macName}"
                    activeSaves > 0 ->
                        if (activeSaves == 1) "Saving 1 file from ${state.macName}"
                        else "Saving $activeSaves files from ${state.macName}"
                    else -> "Connected to ${state.macName}"
                }
                ConnectionState.CONNECTING -> "Connecting to ${state.macName}"
                ConnectionState.RECONNECTING ->
                    if (waitingUploads > 0) "Reconnecting · $waitingUploads upload waiting"
                    else "Reconnecting to ${state.macName}"
                ConnectionState.UNREACHABLE ->
                    if (waitingUploads > 0) "${state.macName} unreachable · $waitingUploads upload waiting"
                    else "${state.macName} unreachable · Waiting quietly"
                ConnectionState.DISCONNECTED_BY_MAC -> "Disconnected by ${state.macName}"
                ConnectionState.DISCONNECTED_BY_USER, ConnectionState.STOPPED -> "Disconnected"
            }
        }
    }
}
