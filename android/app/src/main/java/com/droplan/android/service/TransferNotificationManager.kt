package com.droplan.android.service

import android.Manifest
import android.app.KeyguardManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.droplan.android.MainActivity
import com.droplan.android.R

internal data class TransferAlertContent(
    val title: String,
    val body: String,
    val lines: List<String>
)

internal object NotificationVisibilityPolicy {
    fun shouldPostTransferAlert(
        uiVisible: Boolean,
        isScreenInteractive: Boolean,
        isDeviceLocked: Boolean
    ): Boolean = !uiVisible || !isScreenInteractive || isDeviceLocked

    fun sanitizePreview(raw: String, maxChars: Int = 140): String {
        val collapsed = buildString(raw.length) {
            var lastWasSpace = false
            for (ch in raw.trim()) {
                val isCtrl = ch.code < 0x20 || ch.code == 0x7F
                if (isCtrl || ch.isWhitespace()) {
                    if (!lastWasSpace && isNotEmpty()) {
                        append(' ')
                        lastWasSpace = true
                    }
                } else {
                    append(ch)
                    lastWasSpace = false
                }
            }
        }.trim()
        if (collapsed.isEmpty()) return ""
        return if (collapsed.length <= maxChars) collapsed else collapsed.take(maxChars - 1).trimEnd() + "…"
    }

    fun formatIncomingFiles(macName: String, allNames: List<String>): TransferAlertContent {
        val safeMac = sanitizePreview(macName, 40).ifEmpty { "Mac" }
        val cleanNames = allNames.mapNotNull { sanitizePreview(it, 80).ifEmpty { null } }
        val count = cleanNames.size.coerceAtLeast(allNames.size)
        return if (count <= 1) {
            val single = cleanNames.firstOrNull() ?: "1 file"
            TransferAlertContent(
                title = "File from $safeMac",
                body = single,
                lines = listOf(single)
            )
        } else {
            val preview = cleanNames.take(2).joinToString(", ")
            val suffix = if (count > 2) " +${count - 2} more" else ""
            TransferAlertContent(
                title = "$count files from $safeMac",
                body = (preview + suffix).ifEmpty { "$count files ready to save" },
                lines = cleanNames.take(5)
            )
        }
    }

    fun formatIncomingTexts(macName: String, allTexts: List<String>): TransferAlertContent {
        val safeMac = sanitizePreview(macName, 40).ifEmpty { "Mac" }
        val cleanTexts = allTexts.mapNotNull { sanitizePreview(it, 140).ifEmpty { null } }
        val count = cleanTexts.size.coerceAtLeast(allTexts.size)
        return if (count <= 1) {
            val single = cleanTexts.firstOrNull() ?: "Text received"
            TransferAlertContent(
                title = "Text from $safeMac",
                body = single,
                lines = listOf(single)
            )
        } else {
            val latest = cleanTexts.lastOrNull() ?: "$count items received"
            TransferAlertContent(
                title = "$count texts from $safeMac",
                body = latest,
                lines = cleanTexts.takeLast(5).reversed()
            )
        }
    }
}

/**
 * Posts high-priority system notifications when incoming Mac files or texts arrive
 * while the DropLAN screen is closed, backgrounded, or asleep/locked.
 */
class TransferNotificationManager(private val context: Context) {
    private val lock = Any()

    @Volatile
    private var uiVisible: Boolean = false

    private val pendingFileNames = mutableListOf<String>()
    private val pendingTexts = mutableListOf<String>()

    fun ensureChannel() {
        val mgr = context.getSystemService(NotificationManager::class.java) ?: return
        if (mgr.getNotificationChannel(TRANSFER_CHANNEL_ID) != null) return
        val channel = NotificationChannel(
            TRANSFER_CHANNEL_ID,
            "Incoming files & text",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "Alerts when your Mac sends files or text while DropLAN is in the background or screen is off"
            enableLights(true)
            enableVibration(true)
            lockscreenVisibility = NotificationCompat.VISIBILITY_PUBLIC
        }
        mgr.createNotificationChannel(channel)
    }

    fun setUiVisible(visible: Boolean) {
        val shouldClear = synchronized(lock) {
            uiVisible = visible
            if (visible && isScreenInteractive() && !isDeviceLocked()) {
                pendingFileNames.clear()
                pendingTexts.clear()
                true
            } else {
                false
            }
        }
        if (shouldClear) {
            cancelTransferAlerts()
        }
    }

    fun resetAll() {
        synchronized(lock) {
            pendingFileNames.clear()
            pendingTexts.clear()
        }
        cancelTransferAlerts()
    }

    fun notifyIncomingFiles(macName: String, names: List<String>) {
        if (names.isEmpty()) return
        if (!shouldPostNow()) return
        if (!hasPostPermission()) return

        val snapshot = synchronized(lock) {
            pendingFileNames.addAll(names)
            if (pendingFileNames.size > MAX_STORED_LINES) {
                pendingFileNames.subList(0, pendingFileNames.size - MAX_STORED_LINES).clear()
            }
            pendingFileNames.toList()
        }

        val content = NotificationVisibilityPolicy.formatIncomingFiles(macName, snapshot)
        postNotification(
            notificationId = FILE_NOTIFICATION_ID,
            smallIcon = R.drawable.ic_stat_droplan,
            content = content,
            useBigTextForSingle = false
        )
    }

    fun notifyIncomingTexts(macName: String, texts: List<String>) {
        if (texts.isEmpty()) return
        if (!shouldPostNow()) return
        if (!hasPostPermission()) return

        val snapshot = synchronized(lock) {
            pendingTexts.addAll(texts)
            if (pendingTexts.size > MAX_STORED_LINES) {
                pendingTexts.subList(0, pendingTexts.size - MAX_STORED_LINES).clear()
            }
            pendingTexts.toList()
        }

        val content = NotificationVisibilityPolicy.formatIncomingTexts(macName, snapshot)
        postNotification(
            notificationId = TEXT_NOTIFICATION_ID,
            smallIcon = R.drawable.ic_stat_droplan,
            content = content,
            useBigTextForSingle = true
        )
    }

    private fun shouldPostNow(): Boolean {
        return NotificationVisibilityPolicy.shouldPostTransferAlert(
            uiVisible = uiVisible,
            isScreenInteractive = isScreenInteractive(),
            isDeviceLocked = isDeviceLocked()
        )
    }

    private fun isScreenInteractive(): Boolean {
        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return true
        return runCatching { pm.isInteractive }.getOrDefault(true)
    }

    private fun isDeviceLocked(): Boolean {
        val km = context.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager ?: return false
        return runCatching { km.isKeyguardLocked }.getOrDefault(false)
    }

    private fun hasPostPermission(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true
        return ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
    }

    private fun postNotification(
        notificationId: Int,
        smallIcon: Int,
        content: TransferAlertContent,
        useBigTextForSingle: Boolean
    ) {
        val mgr = context.getSystemService(NotificationManager::class.java) ?: return
        ensureChannel()

        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val openPending = PendingIntent.getActivity(
            context,
            notificationId,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val builder = NotificationCompat.Builder(context, TRANSFER_CHANNEL_ID)
            .setSmallIcon(smallIcon)
            .setContentTitle(content.title)
            .setContentText(content.body)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setAutoCancel(true)
            .setContentIntent(openPending)

        if (content.lines.size > 1) {
            val inbox = NotificationCompat.InboxStyle().setBigContentTitle(content.title)
            for (line in content.lines) {
                inbox.addLine(line)
            }
            builder.setStyle(inbox)
        } else if (useBigTextForSingle) {
            builder.setStyle(NotificationCompat.BigTextStyle().bigText(content.body))
        }

        runCatching {
            mgr.notify(notificationId, builder.build())
        }.onFailure { err ->
            Log.w(TAG, "Failed to post transfer notification: ${err.message}")
        }
    }

    private fun cancelTransferAlerts() {
        val mgr = context.getSystemService(NotificationManager::class.java) ?: return
        runCatching {
            mgr.cancel(FILE_NOTIFICATION_ID)
            mgr.cancel(TEXT_NOTIFICATION_ID)
        }
    }

    companion object {
        private const val TAG = "DropLanNotify"
        const val TRANSFER_CHANNEL_ID = "droplan_transfers"
        private const val FILE_NOTIFICATION_ID = 1002
        private const val TEXT_NOTIFICATION_ID = 1003
        private const val MAX_STORED_LINES = 20
    }
}
