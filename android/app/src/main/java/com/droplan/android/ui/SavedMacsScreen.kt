package com.droplan.android.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Computer
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.droplan.android.data.ConnectionState
import com.droplan.android.data.DropLanUiState
import com.droplan.android.data.StoredPairing
import com.droplan.android.ui.theme.DropLanColors

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SavedMacsScreen(
    uiState: DropLanUiState,
    onReconnectMac: (String) -> Unit,
    onRemoveSavedMac: (String) -> Unit,
    onScanNewMac: () -> Unit,
    onDismissForgottenNotice: () -> Unit,
    onDismissPendingShare: () -> Unit = {}
) {
    val activeServerId = uiState.pairing?.serverId
    val disconnectHeadline = when (uiState.connectionState) {
        ConnectionState.DISCONNECTED_BY_MAC -> "Disconnected by ${uiState.macName}"
        ConnectionState.DISCONNECTED_BY_USER -> "Disconnected from ${uiState.macName}"
        else -> null
    }

    Scaffold(
        containerColor = DropLanColors.Background,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = DropLanColors.Surface,
                    titleContentColor = DropLanColors.TextPrimary
                ),
                title = {
                    Column {
                        Text(
                            text = "DropLAN",
                            style = MaterialTheme.typography.titleMedium,
                            color = DropLanColors.TextPrimary
                        )
                        Text(
                            text = "Your Macs",
                            style = MaterialTheme.typography.labelMedium,
                            color = DropLanColors.TextSecondary
                        )
                    }
                },
                actions = {
                    Box(modifier = Modifier.padding(end = 12.dp)) {
                        ConnectionStatusPill(uiState.connectionState)
                    }
                }
            )
        },
        bottomBar = {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                color = DropLanColors.Surface
            ) {
                Column(modifier = Modifier.navigationBarsPadding()) {
                    HorizontalDivider(color = DropLanColors.Border)
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 14.dp)
                    ) {
                        OutlinedButton(
                            onClick = onScanNewMac,
                            shape = RoundedCornerShape(14.dp),
                            border = BorderStroke(1.dp, DropLanColors.Purple),
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(52.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Default.QrCodeScanner,
                                contentDescription = null,
                                tint = DropLanColors.Purple,
                                modifier = Modifier.size(20.dp)
                            )
                            Spacer(Modifier.width(10.dp))
                            Text(
                                text = "Scan QR to connect a new Mac",
                                style = MaterialTheme.typography.labelLarge,
                                color = DropLanColors.TextPrimary
                            )
                        }
                    }
                }
            }
        }
    ) { innerPadding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            val pending = uiState.pendingShare
            if (pending != null && !pending.isEmpty) {
                item(key = "pending-share-notice") {
                    BannerAlertCard(
                        title = "Ready to send to Mac",
                        body = "${pending.describe()} queued — tap Reconnect on a Mac below to send.",
                        isError = false,
                        actionLabel = "Cancel",
                        onAction = onDismissPendingShare
                    )
                }
            }

            if (!uiState.forgottenNotice.isNullOrBlank()) {
                item(key = "forgotten-notice") {
                    BannerAlertCard(
                        title = "Pairing removed",
                        body = uiState.forgottenNotice,
                        isError = false,
                        actionLabel = "Dismiss",
                        onAction = onDismissForgottenNotice
                    )
                }
            }

            if (disconnectHeadline != null) {
                item(key = "disconnect-header") {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(
                            text = disconnectHeadline,
                            style = MaterialTheme.typography.titleLarge,
                            color = DropLanColors.TextPrimary
                        )
                        Text(
                            text = "Choose a paired Mac below to reconnect, or scan a QR code to add another device.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = DropLanColors.TextSecondary
                        )
                    }
                }
            } else {
                item(key = "home-header") {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(
                            text = "Saved Macs",
                            style = MaterialTheme.typography.titleLarge,
                            color = DropLanColors.TextPrimary
                        )
                        Text(
                            text = "Tap Reconnect to resume sharing, or scan a QR code for a new Mac.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = DropLanColors.TextSecondary
                        )
                    }
                }
            }

            items(uiState.savedPairings, key = { it.serverId }) { mac ->
                SavedMacCard(
                    mac = mac,
                    isLastActive = mac.serverId == activeServerId,
                    connectionState = if (mac.serverId == activeServerId) uiState.connectionState else null,
                    onReconnect = { onReconnectMac(mac.serverId) },
                    onRemove = { onRemoveSavedMac(mac.serverId) }
                )
            }
        }
    }
}

@Composable
private fun SavedMacCard(
    mac: StoredPairing,
    isLastActive: Boolean,
    connectionState: ConnectionState?,
    onReconnect: () -> Unit,
    onRemove: () -> Unit
) {
    val statusText = when {
        connectionState == ConnectionState.DISCONNECTED_BY_MAC -> "Disconnected by Mac"
        connectionState == ConnectionState.DISCONNECTED_BY_USER -> "Disconnected"
        isLastActive -> "Last connected"
        else -> "Paired"
    }

    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = DropLanColors.Surface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(
            width = 1.dp,
            color = if (isLastActive) DropLanColors.Purple.copy(alpha = 0.55f) else DropLanColors.Border
        )
    ) {
        Column(
            modifier = Modifier.padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Box(
                    modifier = Modifier
                        .size(46.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .background(DropLanColors.SurfaceSentTint),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = Icons.Default.Computer,
                        contentDescription = null,
                        tint = DropLanColors.Purple,
                        modifier = Modifier.size(24.dp)
                    )
                }

                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = mac.macName,
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = DropLanColors.TextPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    Text(
                        text = "${mac.host}:${mac.port} · $statusText",
                        style = MaterialTheme.typography.bodyMedium,
                        color = DropLanColors.TextSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }

                IconButton(onClick = onRemove) {
                    Icon(
                        imageVector = Icons.Default.Close,
                        contentDescription = "Remove ${mac.macName}",
                        tint = DropLanColors.TextMuted
                    )
                }
            }

            Button(
                onClick = onReconnect,
                shape = RoundedCornerShape(12.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = DropLanColors.Purple,
                    contentColor = DropLanColors.TextPrimary
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp)
            ) {
                Icon(
                    imageVector = Icons.Default.Refresh,
                    contentDescription = null,
                    modifier = Modifier.size(18.dp)
                )
                Spacer(Modifier.width(8.dp))
                Text(
                    text = "Reconnect",
                    style = MaterialTheme.typography.labelLarge
                )
            }
        }
    }
}
