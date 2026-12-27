package com.droplan.android

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.SwapVert
import androidx.compose.material.icons.filled.WifiOff
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.droplan.android.ui.ConnectionStatusPill
import com.droplan.android.ui.MacFilesScreen
import com.droplan.android.ui.PairingScreen
import com.droplan.android.ui.TransfersScreen
import com.droplan.android.ui.theme.DropLanColors
import com.droplan.android.ui.theme.DropLanTheme

private const val PERMISSION_ACCESS_LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK"

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val repository = (application as DropLanApp).repository

        setContent {
            DropLanTheme {
                val context = LocalContext.current
                val uiState by repository.uiState.collectAsStateWithLifecycle()
                val snackbarHostState = remember { SnackbarHostState() }

                var hasLocalNetworkPermission by remember {
                    mutableStateOf(checkLocalNetworkPermission(context))
                }
                val localNetworkLauncher = rememberLauncherForActivityResult(
                    ActivityResultContracts.RequestPermission()
                ) { granted ->
                    hasLocalNetworkPermission = granted || checkLocalNetworkPermission(context)
                }

                LaunchedEffect(Unit) {
                    if (Build.VERSION.SDK_INT >= 37 && !hasLocalNetworkPermission) {
                        localNetworkLauncher.launch(PERMISSION_ACCESS_LOCAL_NETWORK)
                    }
                }

                LaunchedEffect(uiState.snackMessage) {
                    val msg = uiState.snackMessage
                    if (!msg.isNullOrBlank()) {
                        snackbarHostState.showSnackbar(msg)
                        repository.consumeSnack()
                    }
                }

                val photoPickerLauncher = rememberLauncherForActivityResult(
                    ActivityResultContracts.PickMultipleVisualMedia()
                ) { uris ->
                    if (uris.isNotEmpty()) {
                        repository.sendFiles(uris)
                    }
                }

                val filePickerLauncher = rememberLauncherForActivityResult(
                    ActivityResultContracts.OpenMultipleDocuments()
                ) { uris ->
                    if (uris.isNotEmpty()) {
                        repository.sendFiles(uris)
                    }
                }

                if (Build.VERSION.SDK_INT >= 37 && !hasLocalNetworkPermission) {
                    LocalNetworkPermissionScreen(
                        onRequest = {
                            localNetworkLauncher.launch(PERMISSION_ACCESS_LOCAL_NETWORK)
                        },
                        onOpenSettings = {
                            val intent = Intent(
                                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                Uri.fromParts("package", packageName, null)
                            )
                            startActivity(intent)
                        },
                        onRecheck = {
                            hasLocalNetworkPermission = checkLocalNetworkPermission(context)
                        }
                    )
                    return@DropLanTheme
                }

                if (uiState.pairing == null) {
                    PairingScreen(
                        pairingUiState = uiState.pairingUiState,
                        forgottenNotice = uiState.forgottenNotice,
                        onScanUri = repository::startPairing,
                        onCancelWaiting = repository::cancelPairing,
                        onRetryScan = repository::resetPairingPrompt,
                        onDismissForgottenNotice = repository::dismissForgottenNotice
                    )
                } else {
                    ConnectedMainScaffold(
                        uiState = uiState,
                        snackbarHostState = snackbarHostState,
                        onPickPhotos = {
                            photoPickerLauncher.launch(
                                PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo)
                            )
                        },
                        onPickFiles = {
                            filePickerLauncher.launch(arrayOf("*/*"))
                        },
                        onPasteFromClipboard = { readClipboardText(context) },
                        onSendText = repository::sendText,
                        onRetryText = repository::retryText,
                        onCopyText = { value -> copyTextToClipboard(context, value) },
                        onCancelUpload = repository::cancelUpload,
                        onRetryUpload = repository::retryUpload,
                        onSavePush = repository::savePushOffer,
                        onSaveAllPushes = repository::saveAllOffers,
                        onOpenSaved = { key ->
                            uiState.savedDownloadUris[key]?.let { savedUri ->
                                openDownloadUri(context, savedUri)
                            }
                        },
                        onRefreshMacFiles = repository::refreshMacFiles,
                        onSaveMacFile = repository::saveMacFile,
                        onRetryNow = repository::retryReconnectNow
                    )
                }
            }
        }
    }
}

private fun checkLocalNetworkPermission(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < 37) return true
    return ContextCompat.checkSelfPermission(context, PERMISSION_ACCESS_LOCAL_NETWORK) ==
        PackageManager.PERMISSION_GRANTED
}

private fun readClipboardText(context: Context): String? {
    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return null
    val clip = cm.primaryClip ?: return null
    if (clip.itemCount <= 0) return null
    return clip.getItemAt(0).coerceToText(context)?.toString()
}

private fun copyTextToClipboard(context: Context, text: String) {
    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
    cm.setPrimaryClip(ClipData.newPlainText("DropLAN text", text))
}

private fun openDownloadUri(context: Context, uri: Uri) {
    val mime = context.contentResolver.getType(uri) ?: "*/*"
    val intent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(uri, mime)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    runCatching { context.startActivity(intent) }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ConnectedMainScaffold(
    uiState: com.droplan.android.data.DropLanUiState,
    snackbarHostState: SnackbarHostState,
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
    onOpenSaved: (String) -> Unit,
    onRefreshMacFiles: () -> Unit,
    onSaveMacFile: (com.droplan.android.data.RemoteFileDto) -> Unit,
    onRetryNow: () -> Unit
) {
    var selectedTab by rememberSaveable { mutableIntStateOf(0) }

    Scaffold(
        containerColor = DropLanColors.Background,
        snackbarHost = { SnackbarHost(snackbarHostState) },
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
                            text = "Paired with ${uiState.macName}",
                            style = MaterialTheme.typography.labelMedium,
                            color = DropLanColors.TextSecondary
                        )
                    }
                },
                actions = {
                    Row(modifier = Modifier.padding(end = 12.dp)) {
                        ConnectionStatusPill(uiState.connectionState)
                    }
                }
            )
        },
        bottomBar = {
            NavigationBar(containerColor = DropLanColors.Surface) {
                NavigationBarItem(
                    selected = selectedTab == 0,
                    onClick = { selectedTab = 0 },
                    icon = { Icon(Icons.Default.SwapVert, contentDescription = null) },
                    label = { Text("Transfers") }
                )
                NavigationBarItem(
                    selected = selectedTab == 1,
                    onClick = { selectedTab = 1 },
                    icon = { Icon(Icons.Default.Folder, contentDescription = null) },
                    label = { Text("Mac files") }
                )
            }
        }
    ) { innerPadding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
        ) {
            if (selectedTab == 0) {
                TransfersScreen(
                    uiState = uiState,
                    onPickPhotos = onPickPhotos,
                    onPickFiles = onPickFiles,
                    onPasteFromClipboard = onPasteFromClipboard,
                    onSendText = onSendText,
                    onRetryText = onRetryText,
                    onCopyText = onCopyText,
                    onCancelUpload = onCancelUpload,
                    onRetryUpload = onRetryUpload,
                    onSavePush = onSavePush,
                    onSaveAllPushes = onSaveAllPushes,
                    onOpenSavedPush = onOpenSaved,
                    onRetryNow = onRetryNow
                )
            } else {
                MacFilesScreen(
                    uiState = uiState,
                    onRefresh = onRefreshMacFiles,
                    onSaveFile = onSaveMacFile,
                    onOpenSavedFile = onOpenSaved
                )
            }
        }
    }
}

@Composable
private fun LocalNetworkPermissionScreen(
    onRequest: () -> Unit,
    onOpenSettings: () -> Unit,
    onRecheck: () -> Unit
) {
    Surface(
        modifier = Modifier.fillMaxSize(),
        color = DropLanColors.Background
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(24.dp),
            contentAlignment = Alignment.Center
        ) {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                color = DropLanColors.Surface,
                shape = RoundedCornerShape(16.dp),
                border = BorderStroke(1.dp, DropLanColors.Border)
            ) {
                Column(
                    modifier = Modifier.padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    Icon(
                        imageVector = Icons.Default.WifiOff,
                        contentDescription = null,
                        tint = DropLanColors.Amber,
                        modifier = Modifier.size(44.dp)
                    )
                    Text(
                        text = "Local network access required",
                        style = MaterialTheme.typography.titleMedium,
                        color = DropLanColors.TextPrimary,
                        textAlign = TextAlign.Center
                    )
                    Text(
                        text = "Android requires local network permission so DropLAN can find and connect to your Mac over Wi-Fi.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = DropLanColors.TextSecondary,
                        textAlign = TextAlign.Center
                    )
                    Button(
                        onClick = onRequest,
                        modifier = Modifier.fillMaxWidth(),
                        colors = ButtonDefaults.buttonColors(containerColor = DropLanColors.Purple)
                    ) {
                        Text("Allow local network")
                    }
                    OutlinedButton(
                        onClick = onOpenSettings,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text("Open settings")
                    }
                    OutlinedButton(
                        onClick = onRecheck,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text("I enabled it")
                    }
                }
            }
        }
    }
}
