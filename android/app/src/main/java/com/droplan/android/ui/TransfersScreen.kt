package com.droplan.android.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AttachFile
import androidx.compose.material.icons.filled.BatteryChargingFull
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Computer
import androidx.compose.material.icons.filled.ContentPaste
import androidx.compose.material.icons.filled.NotificationsActive
import androidx.compose.material.icons.filled.PhotoLibrary
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedIconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.droplan.android.data.ConnectionState
import com.droplan.android.data.DropLanUiState
import com.droplan.android.data.TimelineEntry
import com.droplan.android.ui.theme.DropLanColors

private val MacSendIcon: ImageVector by lazy {
    ImageVector.Builder(
        name = "MacSend",
        defaultWidth = 24.dp,
        defaultHeight = 24.dp,
        viewportWidth = 24f,
        viewportHeight = 24f
    ).apply {
        addPath(
            pathData = PathParser().parsePathString(
                "M10.03 15.76a3 3 0 0 0-1.8-1.8l-5.71-2.08a1 1 0 0 1 .1-1.8l17-7a1 1 0 0 1 1.3 1.3l-7 17a1 1 0 0 1-1.86-.04z"
            ).toNodes(),
            stroke = SolidColor(Color.White),
            strokeLineWidth = 2f,
            strokeLineCap = StrokeCap.Round,
            strokeLineJoin = StrokeJoin.Round
        )
        addPath(
            pathData = PathParser().parsePathString("M20.7 3.3 9.34 14.66").toNodes(),
            stroke = SolidColor(Color.White),
            strokeLineWidth = 2f,
            strokeLineCap = StrokeCap.Round,
            strokeLineJoin = StrokeJoin.Round
        )
    }.build()
}

@Composable
fun TransfersScreen(
    uiState: DropLanUiState,
    hasNotificationPermission: Boolean,
    onPickPhotos: () -> Unit,
    onPickFiles: () -> Unit,
    onPasteFromClipboard: () -> String?,
    onSendText: (String) -> Unit,
    onRetryText: (String) -> Unit,
    onCopyText: (String) -> Unit,
    onCancelUpload: (String) -> Unit,
    onRetryUpload: (String) -> Unit,
    onSavePush: (String) -> Unit,
    onSaveAllPushes: (List<String>) -> Unit,
    onOpenSavedPush: (String) -> Unit,
    onRetryNow: () -> Unit,
    onReconnect: () -> Unit,
    onSwitchMac: () -> Unit,
    onRequestNotifications: () -> Unit,
    onRequestBatteryOptimization: () -> Unit,
    onDismissBatteryPrompt: () -> Unit
) {
    var draftText by rememberSaveable { mutableStateOf("") }
    val entries = uiState.timeline
    val isManuallyDisconnected =
        uiState.connectionState == ConnectionState.DISCONNECTED_BY_MAC ||
            uiState.connectionState == ConnectionState.DISCONNECTED_BY_USER

    Column(
        modifier = Modifier
            .fillMaxSize()
            .imePadding()
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            if (!uiState.pinMismatchWarning.isNullOrBlank()) {
                BannerAlertCard(
                    title = "Security check blocked connection",
                    body = uiState.pinMismatchWarning,
                    isError = true
                )
            } else if (uiState.connectionState == ConnectionState.DISCONNECTED_BY_MAC) {
                BannerAlertCard(
                    title = "Disconnected by ${uiState.macName}",
                    body = "Tap Reconnect when you are ready to resume sharing files.",
                    isError = false,
                    actionLabel = "Reconnect",
                    onAction = onReconnect,
                    actionIcon = Icons.Default.Refresh,
                    secondaryLabel = "Switch Mac",
                    onSecondary = onSwitchMac,
                    secondaryIcon = Icons.Default.Computer
                )
            } else if (uiState.connectionState == ConnectionState.DISCONNECTED_BY_USER) {
                BannerAlertCard(
                    title = "Disconnected",
                    body = "Tap Reconnect to resume your connection to ${uiState.macName}.",
                    isError = false,
                    actionLabel = "Reconnect",
                    onAction = onReconnect,
                    actionIcon = Icons.Default.Refresh,
                    secondaryLabel = "Switch Mac",
                    onSecondary = onSwitchMac,
                    secondaryIcon = Icons.Default.Computer
                )
            } else if (uiState.connectionState == ConnectionState.UNREACHABLE) {
                UnreachableMacCard(
                    macName = uiState.macName,
                    onRetry = onRetryNow,
                    onSwitchMac = onSwitchMac
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Button(
                    onClick = onPickPhotos,
                    shape = RoundedCornerShape(999.dp),
                    modifier = Modifier
                        .weight(1f)
                        .defaultMinSize(minHeight = 48.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = DropLanColors.Purple,
                        contentColor = DropLanColors.TextPrimary
                    )
                ) {
                    Icon(Icons.Default.PhotoLibrary, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("Photos")
                }
                OutlinedButton(
                    onClick = onPickFiles,
                    shape = RoundedCornerShape(999.dp),
                    border = BorderStroke(1.dp, DropLanColors.Border),
                    modifier = Modifier
                        .weight(1f)
                        .defaultMinSize(minHeight = 48.dp)
                ) {
                    Icon(
                        Icons.Default.AttachFile,
                        contentDescription = null,
                        tint = DropLanColors.TextPrimary,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(Modifier.width(6.dp))
                    Text("Files", color = DropLanColors.TextPrimary)
                }
            }
        }

        LazyColumn(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            if (!hasNotificationPermission && !isManuallyDisconnected) {
                item(key = "advisory-notifications") {
                    BannerAlertCard(
                        title = "Allow notifications",
                        body = "DropLAN shows a quiet status notification so Android keeps your connection and transfers active in the background.",
                        isError = false,
                        actionLabel = "Allow",
                        onAction = onRequestNotifications,
                        actionIcon = Icons.Default.NotificationsActive
                    )
                }
            }

            if (!uiState.isBatteryOptimizationIgnored &&
                !uiState.batteryPromptDismissed &&
                !isManuallyDisconnected
            ) {
                item(key = "advisory-battery") {
                    BannerAlertCard(
                        title = "Turn off battery optimization",
                        body = "Your phone may pause Wi-Fi after a few seconds of sleep unless DropLAN is unrestricted.",
                        isError = false,
                        actionLabel = "Turn off",
                        onAction = onRequestBatteryOptimization,
                        actionIcon = Icons.Default.BatteryChargingFull,
                        secondaryLabel = "Later",
                        onSecondary = onDismissBatteryPrompt,
                        secondaryIcon = Icons.Default.Close
                    )
                }
            }

            if (entries.isEmpty()) {
                item(key = "empty-state") {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        Text(
                            text = "No transfers yet",
                            style = MaterialTheme.typography.titleMedium,
                            color = DropLanColors.TextPrimary
                        )
                        Text(
                            text = "Pick Photos or Files above, paste a link, or send from ${uiState.macName}.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = DropLanColors.TextSecondary,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.padding(top = 6.dp)
                        )
                    }
                }
            } else {
                items(entries, key = { it.key }) { entry ->
                    when (entry) {
                        is TimelineEntry.PushGroupEntry -> PushGroupCard(
                            offers = entry.offers,
                            macName = uiState.macName,
                            savedTokens = uiState.savedDownloadUris.keys,
                            onSaveSingle = onSavePush,
                            onSaveAll = onSaveAllPushes,
                            onOpenSaved = onOpenSavedPush
                        )
                        is TimelineEntry.SinglePushEntry -> SinglePushCard(
                            offer = entry.offer,
                            macName = uiState.macName,
                            isSavedUriAvailable = entry.offer.token in uiState.savedDownloadUris,
                            onSave = { onSavePush(entry.offer.token) },
                            onOpenSaved = { onOpenSavedPush(entry.offer.token) }
                        )
                        is TimelineEntry.UploadGroupEntry -> UploadGroupCard(
                            uploads = entry.uploads,
                            macName = uiState.macName,
                            onCancel = onCancelUpload,
                            onRetry = onRetryUpload
                        )
                        is TimelineEntry.SingleUploadEntry -> SingleUploadCard(
                            upload = entry.upload,
                            macName = uiState.macName,
                            onCancel = { onCancelUpload(entry.upload.id) },
                            onRetry = { onRetryUpload(entry.upload.id) }
                        )
                        is TimelineEntry.TextEntry -> SharedTextCard(
                            item = entry.item,
                            macName = uiState.macName,
                            onCopy = onCopyText,
                            onRetry = { onRetryText(entry.item.id) }
                        )
                    }
                }
            }
        }

        Surface(
            modifier = Modifier.fillMaxWidth(),
            color = DropLanColors.Surface
        ) {
            Column {
                HorizontalDivider(color = DropLanColors.Border)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 10.dp)
                        .height(IntrinsicSize.Min),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    OutlinedTextField(
                        value = draftText,
                        onValueChange = { draftText = it },
                        placeholder = { Text("Paste a link or text for Mac") },
                        maxLines = 3,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier
                            .weight(1f)
                            .defaultMinSize(minHeight = 48.dp),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = DropLanColors.Purple,
                            unfocusedBorderColor = DropLanColors.Border,
                            focusedTextColor = DropLanColors.TextPrimary,
                            unfocusedTextColor = DropLanColors.TextPrimary
                        )
                    )
                    OutlinedIconButton(
                        onClick = {
                            val pasted = onPasteFromClipboard()?.trim()
                            if (!pasted.isNullOrEmpty()) {
                                draftText = if (draftText.isEmpty()) pasted else "$draftText $pasted"
                            }
                        },
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(1.dp, DropLanColors.Border),
                        modifier = Modifier
                            .fillMaxHeight()
                            .defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.ContentPaste,
                            contentDescription = "Paste from clipboard",
                            tint = DropLanColors.TextPrimary,
                            modifier = Modifier.size(20.dp)
                        )
                    }
                    Button(
                        onClick = {
                            val toSend = draftText.trim()
                            if (toSend.isNotEmpty()) {
                                draftText = ""
                                onSendText(toSend)
                            }
                        },
                        enabled = draftText.isNotBlank(),
                        shape = RoundedCornerShape(12.dp),
                        contentPadding = PaddingValues(horizontal = 14.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = DropLanColors.Purple,
                            contentColor = DropLanColors.TextPrimary,
                            disabledContainerColor = DropLanColors.SurfaceElevated,
                            disabledContentColor = DropLanColors.TextMuted
                        ),
                        modifier = Modifier
                            .fillMaxHeight()
                            .defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                            .semantics { contentDescription = "Send" }
                    ) {
                        Icon(
                            imageVector = MacSendIcon,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun UnreachableMacCard(
    macName: String,
    onRetry: () -> Unit,
    onSwitchMac: () -> Unit
) {
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = DropLanColors.AmberContainer,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, DropLanColors.Amber.copy(alpha = 0.55f))
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = "Can't reach $macName",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = DropLanColors.TextPrimary
                )
                Text(
                    text = "Uploads resume on the same Wi-Fi.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = DropLanColors.TextSecondary
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Button(
                    onClick = onRetry,
                    shape = RoundedCornerShape(999.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = DropLanColors.Purple,
                        contentColor = DropLanColors.TextPrimary
                    ),
                    modifier = Modifier
                        .weight(1f)
                        .defaultMinSize(minHeight = 48.dp)
                ) {
                    Icon(
                        imageVector = Icons.Default.Refresh,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(Modifier.width(6.dp))
                    Text("Retry")
                }
                OutlinedButton(
                    onClick = onSwitchMac,
                    shape = RoundedCornerShape(999.dp),
                    border = BorderStroke(1.dp, DropLanColors.Border),
                    modifier = Modifier
                        .weight(1f)
                        .defaultMinSize(minHeight = 48.dp)
                ) {
                    Icon(
                        imageVector = Icons.Default.Computer,
                        contentDescription = null,
                        tint = DropLanColors.TextPrimary,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(Modifier.width(6.dp))
                    Text("Switch Mac", color = DropLanColors.TextPrimary)
                }
            }
        }
    }
}
