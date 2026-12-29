package com.droplan.android.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.FolderCopy
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.droplan.android.data.ConnectionState
import com.droplan.android.data.OfferSaveState
import com.droplan.android.data.PushOfferItem
import com.droplan.android.data.SharedTextItem
import com.droplan.android.data.TextDirection
import com.droplan.android.data.TextStatus
import com.droplan.android.data.UploadStatus
import com.droplan.android.data.UploadTransferItem
import com.droplan.android.ui.theme.DropLanColors
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

fun formatByteSize(bytes: Long): String {
    if (bytes < 1024L) return "$bytes B"
    val kb = bytes / 1024.0
    if (kb < 1024.0) return String.format(Locale.US, "%.1f KB", kb)
    val mb = kb / 1024.0
    if (mb < 1024.0) return String.format(Locale.US, "%.1f MB", mb)
    val gb = mb / 1024.0
    return String.format(Locale.US, "%.2f GB", gb)
}

fun formatTimeShort(epochMs: Long): String {
    return runCatching {
        Instant.ofEpochMilli(epochMs)
            .atZone(ZoneId.systemDefault())
            .format(DateTimeFormatter.ofPattern("HH:mm"))
    }.getOrDefault("")
}

@Composable
fun ConnectionStatusPill(state: ConnectionState) {
    val (label, dotColor) = when (state) {
        ConnectionState.ONLINE -> "Connected" to DropLanColors.Green
        ConnectionState.CONNECTING -> "Connecting" to DropLanColors.Amber
        ConnectionState.RECONNECTING -> "Reconnecting" to DropLanColors.Amber
        ConnectionState.UNREACHABLE -> "Offline" to DropLanColors.Amber
        ConnectionState.DISCONNECTED_BY_MAC, ConnectionState.DISCONNECTED_BY_USER, ConnectionState.STOPPED ->
            "Offline" to DropLanColors.TextMuted
    }
    Row(
        modifier = Modifier.padding(horizontal = 6.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        Box(
            modifier = Modifier
                .size(8.dp)
                .clip(CircleShape)
                .background(dotColor)
        )
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            color = if (state == ConnectionState.UNREACHABLE) DropLanColors.Amber else DropLanColors.TextPrimary
        )
    }
}

@Composable
fun BannerAlertCard(
    title: String,
    body: String,
    isError: Boolean,
    actionLabel: String? = null,
    onAction: (() -> Unit)? = null,
    actionIcon: ImageVector? = Icons.Default.Close,
    secondaryLabel: String? = null,
    onSecondary: (() -> Unit)? = null,
    secondaryIcon: ImageVector? = Icons.Default.Close
) {
    val bg = if (isError) DropLanColors.RedContainer else DropLanColors.AmberContainer
    val border = if (isError) DropLanColors.Red else DropLanColors.Amber
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = bg,
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(1.dp, border.copy(alpha = 0.6f))
    ) {
        Row(
            modifier = Modifier.padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Icon(
                imageVector = Icons.Default.Warning,
                contentDescription = null,
                tint = border,
                modifier = Modifier.size(20.dp)
            )
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = DropLanColors.TextPrimary
                )
                Text(
                    text = body,
                    style = MaterialTheme.typography.bodyMedium,
                    color = DropLanColors.TextSecondary
                )
                if (secondaryLabel != null && onSecondary != null) {
                    TextButton(
                        onClick = onSecondary,
                        modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                    ) {
                        if (secondaryIcon != null) {
                            Icon(
                                imageVector = secondaryIcon,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp)
                            )
                            Spacer(Modifier.width(4.dp))
                        }
                        Text(secondaryLabel, style = MaterialTheme.typography.labelMedium)
                    }
                }
            }
            if (actionLabel != null && onAction != null) {
                OutlinedButton(
                    onClick = onAction,
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                ) {
                    if (actionIcon != null) {
                        Icon(
                            imageVector = actionIcon,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp)
                        )
                        Spacer(Modifier.width(6.dp))
                    }
                    Text(actionLabel)
                }
            }
        }
    }
}

@Composable
fun EdgeCard(
    edgeColor: Color,
    isRightEdge: Boolean = false,
    containerColor: Color = DropLanColors.Surface,
    content: @Composable () -> Unit
) {
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = containerColor,
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(1.dp, DropLanColors.Border)
    ) {
        Row(modifier = Modifier.height(IntrinsicSize.Min)) {
            if (!isRightEdge) {
                Box(
                    modifier = Modifier
                        .width(4.dp)
                        .fillMaxHeight()
                        .background(edgeColor)
                )
            }
            Box(
                modifier = Modifier
                    .weight(1f)
                    .padding(12.dp)
            ) {
                content()
            }
            if (isRightEdge) {
                Box(
                    modifier = Modifier
                        .width(4.dp)
                        .fillMaxHeight()
                        .background(edgeColor)
                )
            }
        }
    }
}

@Composable
fun SinglePushCard(
    offer: PushOfferItem,
    macName: String,
    isSavedUriAvailable: Boolean,
    onSave: () -> Unit,
    onOpenSaved: () -> Unit
) {
    EdgeCard(edgeColor = DropLanColors.Green) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                text = "From $macName · ${formatByteSize(offer.size)}",
                style = MaterialTheme.typography.labelMedium,
                color = DropLanColors.Green
            )
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Icon(
                    imageVector = Icons.Default.Description,
                    contentDescription = null,
                    tint = DropLanColors.TextSecondary,
                    modifier = Modifier.size(22.dp)
                )
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = offer.name,
                        style = MaterialTheme.typography.bodyLarge,
                        color = DropLanColors.TextPrimary,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis
                    )
                    OfferStateLine(offer)
                }
                OfferActionButton(
                    offer = offer,
                    isSavedUriAvailable = isSavedUriAvailable,
                    onSave = onSave,
                    onOpenSaved = onOpenSaved
                )
            }
        }
    }
}

@Composable
fun PushGroupCard(
    offers: List<PushOfferItem>,
    macName: String,
    savedTokens: Set<String>,
    onSaveSingle: (String) -> Unit,
    onSaveAll: (List<String>) -> Unit,
    onOpenSaved: (String) -> Unit
) {
    var expanded by rememberSaveable(offers.firstOrNull()?.token) {
        mutableStateOf(offers.size <= 3)
    }
    val totalBytes = offers.sumOf { it.size }
    val pendingTokens = offers
        .filter { it.saveState == OfferSaveState.WAITING || it.saveState == OfferSaveState.FAILED }
        .map { it.token }

    EdgeCard(edgeColor = DropLanColors.Green) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                text = "From $macName · ${offers.size} files · ${formatByteSize(totalBytes)}",
                style = MaterialTheme.typography.labelMedium,
                color = DropLanColors.Green
            )
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { expanded = !expanded },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Icon(
                    imageVector = if (expanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                    contentDescription = if (expanded) "Collapse" else "Expand",
                    tint = DropLanColors.TextSecondary
                )
                Icon(
                    imageVector = Icons.Default.FolderCopy,
                    contentDescription = null,
                    tint = DropLanColors.TextSecondary,
                    modifier = Modifier.size(20.dp)
                )
                Text(
                    text = "${offers.size} files · ${formatByteSize(totalBytes)}",
                    style = MaterialTheme.typography.titleMedium,
                    color = DropLanColors.TextPrimary,
                    modifier = Modifier.weight(1f)
                )
                if (pendingTokens.isNotEmpty()) {
                    OutlinedButton(onClick = { onSaveAll(pendingTokens) }) {
                        Icon(
                            imageVector = Icons.Default.Download,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp)
                        )
                        Spacer(Modifier.width(4.dp))
                        Text("Save all")
                    }
                }
            }

            if (!expanded) {
                val preview = offers.take(2).joinToString(", ") { it.name }
                val remainder = offers.size - 2
                val suffix = if (remainder > 0) " +$remainder more" else ""
                Text(
                    text = "$preview$suffix",
                    style = MaterialTheme.typography.bodyMedium,
                    color = DropLanColors.TextSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (offer in offers) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .background(
                                    DropLanColors.SurfaceElevated,
                                    RoundedCornerShape(8.dp)
                                )
                                .padding(10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = offer.name,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = DropLanColors.TextPrimary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                                Text(
                                    text = formatByteSize(offer.size),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = DropLanColors.TextSecondary
                                )
                                OfferStateLine(offer)
                            }
                            OfferActionButton(
                                offer = offer,
                                isSavedUriAvailable = offer.token in savedTokens,
                                onSave = { onSaveSingle(offer.token) },
                                onOpenSaved = { onOpenSaved(offer.token) }
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun OfferStateLine(offer: PushOfferItem) {
    when (offer.saveState) {
        OfferSaveState.WAITING -> Unit
        OfferSaveState.SAVING -> Text(
            text = "Saving to Downloads/DropLAN…",
            style = MaterialTheme.typography.labelMedium,
            color = DropLanColors.Purple
        )
        OfferSaveState.DOWNLOAD_STARTED -> Text(
            text = "Saved to Downloads/DropLAN",
            style = MaterialTheme.typography.labelMedium,
            color = DropLanColors.Green
        )
        OfferSaveState.EXPIRED -> Text(
            text = "Expired",
            style = MaterialTheme.typography.labelMedium,
            color = DropLanColors.TextMuted
        )
        OfferSaveState.CANCELLED_BY_MAC -> Text(
            text = "Cancelled by Mac",
            style = MaterialTheme.typography.labelMedium,
            color = DropLanColors.TextMuted
        )
        OfferSaveState.FAILED -> Text(
            text = offer.error ?: "Failed",
            style = MaterialTheme.typography.labelMedium,
            color = DropLanColors.Red
        )
    }
}

@Composable
private fun OfferActionButton(
    offer: PushOfferItem,
    isSavedUriAvailable: Boolean,
    onSave: () -> Unit,
    onOpenSaved: () -> Unit
) {
    when (offer.saveState) {
        OfferSaveState.WAITING -> {
            Button(
                onClick = onSave,
                colors = ButtonDefaults.buttonColors(containerColor = DropLanColors.Purple)
            ) {
                Icon(Icons.Default.Download, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(4.dp))
                Text("Save")
            }
        }
        OfferSaveState.SAVING -> {
            CircularProgressIndicator(
                modifier = Modifier.size(22.dp),
                strokeWidth = 2.dp,
                color = DropLanColors.Purple
            )
        }
        OfferSaveState.DOWNLOAD_STARTED -> {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (isSavedUriAvailable) {
                    OutlinedButton(onClick = onOpenSaved) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.OpenInNew,
                            contentDescription = null,
                            modifier = Modifier.size(15.dp)
                        )
                        Spacer(Modifier.width(4.dp))
                        Text("Open")
                    }
                }
                TextButton(onClick = onSave) {
                    Icon(
                        imageVector = Icons.Default.Download,
                        contentDescription = null,
                        modifier = Modifier.size(15.dp)
                    )
                    Spacer(Modifier.width(4.dp))
                    Text("Save again")
                }
            }
        }
        OfferSaveState.FAILED -> {
            OutlinedButton(onClick = onSave) {
                Icon(
                    imageVector = Icons.Default.Refresh,
                    contentDescription = null,
                    modifier = Modifier.size(16.dp)
                )
                Spacer(Modifier.width(4.dp))
                Text("Retry")
            }
        }
        OfferSaveState.EXPIRED, OfferSaveState.CANCELLED_BY_MAC -> Unit
    }
}

@Composable
fun SingleUploadCard(
    upload: UploadTransferItem,
    macName: String,
    onCancel: () -> Unit,
    onRetry: () -> Unit
) {
    EdgeCard(
        edgeColor = DropLanColors.Purple,
        isRightEdge = true,
        containerColor = DropLanColors.SurfaceSentTint
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "To $macName · ${formatByteSize(upload.size)}",
                    style = MaterialTheme.typography.labelMedium,
                    color = DropLanColors.Purple
                )
                UploadStatusBadge(upload)
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text(
                    text = upload.name,
                    style = MaterialTheme.typography.bodyLarge,
                    color = DropLanColors.TextPrimary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f)
                )
                when (upload.status) {
                    UploadStatus.UPLOADING, UploadStatus.WAITING_FOR_CONNECTION -> IconButton(onClick = onCancel) {
                        Icon(
                            imageVector = Icons.Default.Close,
                            contentDescription = "Cancel",
                            tint = DropLanColors.TextSecondary
                        )
                    }
                    UploadStatus.FAILED -> OutlinedButton(onClick = onRetry) {
                        Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text("Retry")
                    }
                    UploadStatus.DELIVERED -> Icon(
                        imageVector = Icons.Default.CheckCircle,
                        contentDescription = "Delivered",
                        tint = DropLanColors.Green,
                        modifier = Modifier.size(20.dp)
                    )
                    UploadStatus.CANCELLED -> Unit
                }
            }
            if (upload.status == UploadStatus.UPLOADING ||
                upload.status == UploadStatus.WAITING_FOR_CONNECTION
            ) {
                val fraction = if (upload.size > 0L) {
                    (upload.sentBytes.toFloat() / upload.size.toFloat()).coerceIn(0f, 1f)
                } else {
                    1f
                }
                LinearProgressIndicator(
                    progress = { fraction },
                    modifier = Modifier.fillMaxWidth(),
                    color = if (upload.status == UploadStatus.WAITING_FOR_CONNECTION) {
                        DropLanColors.Amber
                    } else {
                        DropLanColors.Purple
                    },
                    trackColor = DropLanColors.Border
                )
                val statusDetail = if (upload.status == UploadStatus.WAITING_FOR_CONNECTION) {
                    "Waiting for connection · resumes at ${upload.pct}%"
                } else {
                    val speedText = if (upload.speedBps > 0L) " · ${formatByteSize(upload.speedBps)}/s" else ""
                    "${upload.pct}%$speedText"
                }
                Text(
                    text = statusDetail,
                    style = MaterialTheme.typography.labelSmall,
                    color = DropLanColors.TextSecondary
                )
            } else if (upload.status == UploadStatus.FAILED && !upload.error.isNullOrBlank()) {
                Text(
                    text = upload.error,
                    style = MaterialTheme.typography.labelMedium,
                    color = DropLanColors.Red
                )
            }
        }
    }
}

@Composable
fun UploadGroupCard(
    uploads: List<UploadTransferItem>,
    macName: String,
    onCancel: (String) -> Unit,
    onRetry: (String) -> Unit
) {
    var expanded by rememberSaveable(uploads.firstOrNull()?.batchId) { mutableStateOf(false) }
    val totalBytes = uploads.sumOf { it.size }
    val sentBytes = uploads.sumOf { it.sentBytes }
    val overallPct = if (totalBytes > 0L) ((sentBytes * 100L) / totalBytes).toInt().coerceIn(0, 100) else 100

    EdgeCard(
        edgeColor = DropLanColors.Purple,
        isRightEdge = true,
        containerColor = DropLanColors.SurfaceSentTint
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { expanded = !expanded },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Icon(
                    imageVector = if (expanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                    contentDescription = if (expanded) "Collapse" else "Expand",
                    tint = DropLanColors.TextSecondary
                )
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "To $macName · ${uploads.size} files · ${formatByteSize(totalBytes)}",
                        style = MaterialTheme.typography.labelMedium,
                        color = DropLanColors.Purple
                    )
                    Text(
                        text = "$overallPct% complete",
                        style = MaterialTheme.typography.labelSmall,
                        color = DropLanColors.TextSecondary
                    )
                }
            }
            if (uploads.any { it.status == UploadStatus.UPLOADING || it.status == UploadStatus.WAITING_FOR_CONNECTION }) {
                val fraction = if (totalBytes > 0L) (sentBytes.toFloat() / totalBytes.toFloat()).coerceIn(0f, 1f) else 1f
                LinearProgressIndicator(
                    progress = { fraction },
                    modifier = Modifier.fillMaxWidth(),
                    color = DropLanColors.Purple,
                    trackColor = DropLanColors.Border
                )
            }
            if (expanded) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (item in uploads) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .background(DropLanColors.Surface, RoundedCornerShape(8.dp))
                                .padding(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = item.name,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = DropLanColors.TextPrimary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                                val subLabel = if (item.status == UploadStatus.WAITING_FOR_CONNECTION) {
                                    "${formatByteSize(item.size)} · waiting for connection (${item.pct}%)"
                                } else {
                                    "${formatByteSize(item.size)} · ${item.status.name.lowercase()}"
                                }
                                Text(
                                    text = subLabel,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = DropLanColors.TextSecondary
                                )
                            }
                            when (item.status) {
                                UploadStatus.UPLOADING, UploadStatus.WAITING_FOR_CONNECTION -> IconButton(onClick = { onCancel(item.id) }) {
                                    Icon(Icons.Default.Close, contentDescription = "Cancel", tint = DropLanColors.TextSecondary)
                                }
                                UploadStatus.FAILED -> TextButton(onClick = { onRetry(item.id) }) {
                                    Icon(
                                        imageVector = Icons.Default.Refresh,
                                        contentDescription = null,
                                        modifier = Modifier.size(15.dp)
                                    )
                                    Spacer(Modifier.width(4.dp))
                                    Text("Retry")
                                }
                                else -> Unit
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun UploadStatusBadge(upload: UploadTransferItem) {
    val (label, color) = when (upload.status) {
        UploadStatus.UPLOADING -> "Uploading" to DropLanColors.Purple
        UploadStatus.WAITING_FOR_CONNECTION -> "Waiting" to DropLanColors.Amber
        UploadStatus.DELIVERED -> "Delivered" to DropLanColors.Green
        UploadStatus.FAILED -> "Failed" to DropLanColors.Red
        UploadStatus.CANCELLED -> "Cancelled" to DropLanColors.TextMuted
    }
    Text(
        text = label,
        style = MaterialTheme.typography.labelMedium,
        color = color
    )
}

@Composable
fun SharedTextCard(
    item: SharedTextItem,
    macName: String,
    onCopy: (String) -> Unit,
    onRetry: () -> Unit
) {
    val isToMac = item.direction == TextDirection.TO_MAC
    EdgeCard(
        edgeColor = if (isToMac) DropLanColors.Purple else DropLanColors.Green,
        isRightEdge = isToMac,
        containerColor = if (isToMac) DropLanColors.SurfaceSentTint else DropLanColors.Surface
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "${if (isToMac) "To $macName" else "From $macName"} · ${formatTimeShort(item.createdAtMs)}",
                    style = MaterialTheme.typography.labelMedium,
                    color = if (isToMac) DropLanColors.Purple else DropLanColors.Green
                )
                if (isToMac) {
                    val stateLabel = when (item.status) {
                        TextStatus.WAITING -> "Waiting"
                        TextStatus.DELIVERED -> "Delivered"
                        TextStatus.FAILED -> "Failed"
                    }
                    Text(
                        text = stateLabel,
                        style = MaterialTheme.typography.labelMedium,
                        color = when (item.status) {
                            TextStatus.WAITING -> DropLanColors.TextSecondary
                            TextStatus.DELIVERED -> DropLanColors.Green
                            TextStatus.FAILED -> DropLanColors.Red
                        }
                    )
                }
            }
            Text(
                text = item.text,
                style = MaterialTheme.typography.bodyLarge,
                color = DropLanColors.TextPrimary
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = { onCopy(item.text) }) {
                    Icon(Icons.Default.ContentCopy, contentDescription = null, modifier = Modifier.size(15.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("Copy")
                }
                if (isToMac && item.status == TextStatus.FAILED) {
                    OutlinedButton(onClick = onRetry) {
                        Icon(
                            imageVector = Icons.Default.Refresh,
                            contentDescription = null,
                            modifier = Modifier.size(15.dp)
                        )
                        Spacer(Modifier.width(4.dp))
                        Text("Retry")
                    }
                }
            }
        }
    }
}
