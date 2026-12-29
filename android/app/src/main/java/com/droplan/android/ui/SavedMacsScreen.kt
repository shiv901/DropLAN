package com.droplan.android.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Computer
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.NotificationsActive
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Wifi
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.droplan.android.BuildConfig
import com.droplan.android.data.ConnectionState
import com.droplan.android.data.DropLanUiState
import com.droplan.android.data.StoredPairing
import com.droplan.android.ui.theme.DropLanColors

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SavedMacsScreen(
    uiState: DropLanUiState,
    hasNotificationPermission: Boolean,
    snackbarHostState: SnackbarHostState,
    onReconnectMac: (String) -> Unit,
    onRemoveSavedMac: (String) -> Unit,
    onScanNewMac: () -> Unit,
    onRequestNotifications: () -> Unit,
    onDismissForgottenNotice: () -> Unit,
    onDismissPendingShare: () -> Unit = {}
) {
    val activeServerId = uiState.pairing?.serverId
    var macToForget by remember { mutableStateOf<StoredPairing?>(null) }

    val forgetCandidate = macToForget
    if (forgetCandidate != null) {
        AlertDialog(
            onDismissRequest = { macToForget = null },
            containerColor = DropLanColors.Surface,
            titleContentColor = DropLanColors.TextPrimary,
            textContentColor = DropLanColors.TextSecondary,
            title = { Text("Forget ${forgetCandidate.macName}?") },
            text = {
                Text(
                    "This removes ${forgetCandidate.macName} (${forgetCandidate.host}:${forgetCandidate.port}) from saved Macs. You can pair it again anytime."
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        macToForget = null
                        onRemoveSavedMac(forgetCandidate.serverId)
                    },
                    colors = ButtonDefaults.buttonColors(
                        containerColor = DropLanColors.Red,
                        contentColor = DropLanColors.TextPrimary
                    ),
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                ) {
                    Icon(
                        imageVector = Icons.Default.DeleteOutline,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(Modifier.width(6.dp))
                    Text("Forget")
                }
            },
            dismissButton = {
                OutlinedButton(
                    onClick = { macToForget = null },
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                ) {
                    Icon(
                        imageVector = Icons.Default.Close,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(Modifier.width(6.dp))
                    Text("Cancel")
                }
            }
        )
    }

    Scaffold(
        containerColor = DropLanColors.Background,
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = DropLanColors.Background,
                    titleContentColor = DropLanColors.TextPrimary
                ),
                title = {
                    Column {
                        Text(
                            text = "DropLAN",
                            style = MaterialTheme.typography.titleLarge,
                            color = DropLanColors.TextPrimary
                        )
                        Text(
                            text = "Send between this phone and your Mac",
                            style = MaterialTheme.typography.bodyMedium,
                            color = DropLanColors.TextSecondary,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            )
        }
    ) { innerPadding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .navigationBarsPadding(),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            val pending = uiState.pendingShare
            if (pending != null && !pending.isEmpty) {
                item(key = "pending-share-notice") {
                    BannerAlertCard(
                        title = "Ready to send to Mac",
                        body = if (uiState.savedPairings.isEmpty()) {
                            "${pending.describe()} queued — add a Mac below to send."
                        } else {
                            "${pending.describe()} queued — tap Reconnect on a Mac below to send."
                        },
                        isError = false,
                        actionLabel = "Cancel",
                        onAction = onDismissPendingShare,
                        actionIcon = Icons.Default.Close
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
                        onAction = onDismissForgottenNotice,
                        actionIcon = Icons.Default.Close
                    )
                }
            }

            if (!hasNotificationPermission) {
                item(key = "boot-notification-recovery") {
                    BannerAlertCard(
                        title = "Notifications turned off",
                        body = "Enable notifications so incoming files and background transfers alert you reliably.",
                        isError = false,
                        actionLabel = "Enable",
                        onAction = onRequestNotifications,
                        actionIcon = Icons.Default.NotificationsActive
                    )
                }
            }

            items(uiState.savedPairings, key = { it.serverId }) { mac ->
                SavedMacCard(
                    mac = mac,
                    isLastActive = mac.serverId == activeServerId,
                    connectionState = if (mac.serverId == activeServerId) uiState.connectionState else null,
                    onReconnect = { onReconnectMac(mac.serverId) },
                    onRequestForget = { macToForget = mac }
                )
            }

            item(key = "add-a-mac") {
                if (uiState.savedPairings.isEmpty()) {
                    Button(
                        onClick = onScanNewMac,
                        shape = RoundedCornerShape(999.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = DropLanColors.Purple,
                            contentColor = DropLanColors.TextPrimary
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 52.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.QrCodeScanner,
                            contentDescription = null,
                            modifier = Modifier.size(20.dp)
                        )
                        Spacer(Modifier.width(10.dp))
                        Text(
                            text = "Add a Mac",
                            style = MaterialTheme.typography.labelLarge
                        )
                    }
                } else {
                    OutlinedButton(
                        onClick = onScanNewMac,
                        shape = RoundedCornerShape(999.dp),
                        border = BorderStroke(1.dp, DropLanColors.Border),
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 52.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.QrCodeScanner,
                            contentDescription = null,
                            tint = DropLanColors.TextPrimary,
                            modifier = Modifier.size(20.dp)
                        )
                        Spacer(Modifier.width(10.dp))
                        Text(
                            text = "Add a Mac",
                            style = MaterialTheme.typography.labelLarge,
                            color = DropLanColors.TextPrimary
                        )
                    }
                }
            }

            item(key = "before-you-connect") {
                SectionInfoCard(
                    heading = "Before you connect",
                    rows = listOf(
                        InfoRowData(
                            icon = Icons.Default.Wifi,
                            title = "Same Wi-Fi",
                            subtitle = "Phone and Mac on one network"
                        ),
                        InfoRowData(
                            icon = Icons.Default.Computer,
                            title = "DropLAN open on your Mac",
                            subtitle = "Keep it running while you send"
                        )
                    )
                )
            }

            item(key = "what-you-can-do") {
                SectionInfoCard(
                    heading = "What you can do",
                    rows = listOf(
                        InfoRowData(
                            icon = Icons.Default.ArrowUpward,
                            title = "Send photos and files",
                            subtitle = "Direct over Wi-Fi, no cloud"
                        ),
                        InfoRowData(
                            icon = Icons.Default.ContentCopy,
                            title = "Share text and links",
                            subtitle = "Copy on one, use on the other"
                        ),
                        InfoRowData(
                            icon = Icons.Default.Lock,
                            title = "Private by design",
                            subtitle = "Encrypted, no account needed"
                        )
                    )
                )
            }

            item(key = "about-section") {
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    color = DropLanColors.Surface,
                    shape = RoundedCornerShape(16.dp),
                    border = BorderStroke(1.dp, DropLanColors.Border)
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Box(
                            modifier = Modifier
                                .size(38.dp)
                                .clip(RoundedCornerShape(10.dp))
                                .background(DropLanColors.SurfaceSentTint),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.Default.Info,
                                contentDescription = null,
                                tint = DropLanColors.Purple,
                                modifier = Modifier.size(20.dp)
                            )
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "About DropLAN",
                                style = MaterialTheme.typography.titleMedium,
                                color = DropLanColors.TextPrimary
                            )
                            Text(
                                text = "Version ${BuildConfig.VERSION_NAME}",
                                style = MaterialTheme.typography.bodyMedium,
                                color = DropLanColors.TextSecondary
                            )
                        }
                    }
                }
            }
        }
    }
}

private data class InfoRowData(
    val icon: ImageVector,
    val title: String,
    val subtitle: String
)

@Composable
private fun SectionInfoCard(
    heading: String,
    rows: List<InfoRowData>
) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(
            text = heading,
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.SemiBold,
            color = DropLanColors.Purple
        )
        Surface(
            modifier = Modifier.fillMaxWidth(),
            color = DropLanColors.Surface,
            shape = RoundedCornerShape(16.dp),
            border = BorderStroke(1.dp, DropLanColors.Border)
        ) {
            Column {
                rows.forEachIndexed { idx, row ->
                    if (idx > 0) {
                        HorizontalDivider(color = DropLanColors.Border)
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(14.dp)
                    ) {
                        Box(
                            modifier = Modifier
                                .size(40.dp)
                                .clip(RoundedCornerShape(12.dp))
                                .background(DropLanColors.SurfaceSentTint),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = row.icon,
                                contentDescription = null,
                                tint = DropLanColors.Purple,
                                modifier = Modifier.size(20.dp)
                            )
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = row.title,
                                style = MaterialTheme.typography.titleMedium,
                                color = DropLanColors.TextPrimary
                            )
                            Text(
                                text = row.subtitle,
                                style = MaterialTheme.typography.bodyMedium,
                                color = DropLanColors.TextSecondary
                            )
                        }
                    }
                }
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
    onRequestForget: () -> Unit
) {
    var menuExpanded by remember { mutableStateOf(false) }
    val statusText = when {
        connectionState == ConnectionState.DISCONNECTED_BY_MAC -> "Disconnected"
        connectionState == ConnectionState.DISCONNECTED_BY_USER -> "Disconnected"
        isLastActive -> "Last connected"
        else -> "Paired"
    }

    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = DropLanColors.Surface,
        shape = RoundedCornerShape(20.dp),
        border = BorderStroke(1.dp, DropLanColors.Border)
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
                        text = statusText,
                        style = MaterialTheme.typography.bodyMedium,
                        color = DropLanColors.TextSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }

                Box {
                    IconButton(
                        onClick = { menuExpanded = true },
                        modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.MoreVert,
                            contentDescription = "More actions for ${mac.macName}",
                            tint = DropLanColors.TextSecondary
                        )
                    }
                    DropdownMenu(
                        expanded = menuExpanded,
                        onDismissRequest = { menuExpanded = false },
                        containerColor = DropLanColors.SurfaceElevated
                    ) {
                        DropdownMenuItem(
                            text = {
                                Text(
                                    text = "Forget",
                                    color = DropLanColors.Red
                                )
                            },
                            leadingIcon = {
                                Icon(
                                    imageVector = Icons.Default.DeleteOutline,
                                    contentDescription = null,
                                    tint = DropLanColors.Red
                                )
                            },
                            onClick = {
                                menuExpanded = false
                                onRequestForget()
                            }
                        )
                    }
                }
            }

            Button(
                onClick = onReconnect,
                shape = RoundedCornerShape(999.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = DropLanColors.Purple,
                    contentColor = DropLanColors.TextPrimary
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .defaultMinSize(minHeight = 50.dp)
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
