package com.droplan.android

import android.Manifest
import android.annotation.SuppressLint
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
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.PowerSettingsNew
import androidx.compose.material.icons.filled.SwapVert
import androidx.compose.material.icons.filled.WifiOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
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
import androidx.compose.runtime.DisposableEffect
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
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.droplan.android.data.ConnectionState
import com.droplan.android.data.DropLanRepository
import com.droplan.android.data.ShareIntentParser
import com.droplan.android.data.UploadStatus
import com.droplan.android.ui.ConnectionStatusPill
import com.droplan.android.ui.MacFilesScreen
import com.droplan.android.ui.PairingScreen
import com.droplan.android.ui.SavedMacsScreen
import com.droplan.android.ui.TransfersScreen
import com.droplan.android.ui.theme.DropLanColors
import com.droplan.android.ui.theme.DropLanTheme

private const val PERMISSION_ACCESS_LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK"

class MainActivity : ComponentActivity() {
    private lateinit var repository: DropLanRepository

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        repository = (application as DropLanApp).repository
        if (savedInstanceState == null) {
            handleShareIntent(intent)
        }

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

                var hasNotificationPermission by remember {
                    mutableStateOf(checkNotificationPermission(context))
                }
                var askedNotifications by rememberSaveable { mutableStateOf(false) }
                val notificationLauncher = rememberLauncherForActivityResult(
                    ActivityResultContracts.RequestPermission()
                ) { granted ->
                    hasNotificationPermission = granted || checkNotificationPermission(context)
                }

                val lifecycleOwner = LocalLifecycleOwner.current
                DisposableEffect(lifecycleOwner) {
                    val observer = LifecycleEventObserver { _, event ->
                        if (event == Lifecycle.Event.ON_RESUME) {
                            hasNotificationPermission = checkNotificationPermission(context)
                            repository.refreshBatteryOptimizationStatus()
                            repository.setScreenUiVisible(true)
                        } else if (event == Lifecycle.Event.ON_PAUSE) {
                            repository.setScreenUiVisible(false)
                        }
                    }
                    lifecycleOwner.lifecycle.addObserver(observer)
                    onDispose {
                        repository.setScreenUiVisible(false)
                        lifecycleOwner.lifecycle.removeObserver(observer)
                    }
                }

                LaunchedEffect(Unit) {
                    if (Build.VERSION.SDK_INT >= 37 && !hasLocalNetworkPermission) {
                        localNetworkLauncher.launch(PERMISSION_ACCESS_LOCAL_NETWORK)
                    }
                }

                LaunchedEffect(uiState.pairing != null) {
                    if (uiState.pairing != null &&
                        Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                        !hasNotificationPermission &&
                        !askedNotifications
                    ) {
                        askedNotifications = true
                        notificationLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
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

                val showDisconnectedHome =
                    uiState.pairing == null ||
                        uiState.connectionState == ConnectionState.DISCONNECTED_BY_MAC ||
                        uiState.connectionState == ConnectionState.DISCONNECTED_BY_USER

                if (uiState.showQrScanner || (uiState.pairing == null && uiState.savedPairings.isEmpty())) {
                    PairingScreen(
                        pairingUiState = uiState.pairingUiState,
                        forgottenNotice = uiState.forgottenNotice,
                        pendingShare = uiState.pendingShare,
                        canGoBack = uiState.savedPairings.isNotEmpty(),
                        onBack = repository::closeQrScanner,
                        onScanUri = repository::startPairing,
                        onCancelWaiting = repository::cancelPairing,
                        onRetryScan = repository::resetPairingPrompt,
                        onDismissForgottenNotice = repository::dismissForgottenNotice,
                        onDismissPendingShare = repository::dismissPendingShare
                    )
                } else if (showDisconnectedHome) {
                    SavedMacsScreen(
                        uiState = uiState,
                        onReconnectMac = repository::reconnectToSavedMac,
                        onRemoveSavedMac = repository::removeSavedMac,
                        onScanNewMac = repository::openQrScanner,
                        onDismissForgottenNotice = repository::dismissForgottenNotice,
                        onDismissPendingShare = repository::dismissPendingShare
                    )
                } else {
                    ConnectedMainScaffold(
                        uiState = uiState,
                        hasNotificationPermission = hasNotificationPermission,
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
                        onRetryNow = repository::retryReconnectNow,
                        onDisconnect = repository::disconnectByUser,
                        onReconnect = repository::reconnectManually,
                        onPairNewMac = repository::pairNewMac,
                        onRequestNotifications = {
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                                if (!askedNotifications ||
                                    shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)
                                ) {
                                    askedNotifications = true
                                    notificationLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                                } else {
                                    openNotificationSettings(context)
                                }
                            }
                        },
                        onRequestBatteryOptimization = {
                            openBatteryOptimizationPrompt(context)
                        },
                        onDismissBatteryPrompt = repository::dismissBatteryPrompt
                    )
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleShareIntent(intent)
    }

    private fun handleShareIntent(intent: Intent?) {
        val parsed = ShareIntentParser.parse(intent)
        if (!parsed.isEmpty) {
            repository.enqueueShare(parsed)
            ShareIntentParser.consumeShareExtras(intent)
        }
    }
}

private fun checkLocalNetworkPermission(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < 37) return true
    return ContextCompat.checkSelfPermission(context, PERMISSION_ACCESS_LOCAL_NETWORK) ==
        PackageManager.PERMISSION_GRANTED
}

private fun checkNotificationPermission(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true
    return ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
        PackageManager.PERMISSION_GRANTED
}

private fun openNotificationSettings(context: Context) {
    val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
        putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
    }
    runCatching { context.startActivity(intent) }.onFailure {
        val fallback = Intent(
            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.fromParts("package", context.packageName, null)
        )
        runCatching { context.startActivity(fallback) }
    }
}

@SuppressLint("BatteryLife")
private fun openBatteryOptimizationPrompt(context: Context) {
    val direct = Intent(
        Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
        Uri.parse("package:${context.packageName}")
    )
    runCatching { context.startActivity(direct) }.onFailure {
        val fallback = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
        runCatching { context.startActivity(fallback) }.onFailure {
            val details = Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.fromParts("package", context.packageName, null)
            )
            runCatching { context.startActivity(details) }
        }
    }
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
    hasNotificationPermission: Boolean,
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
    onRetryNow: () -> Unit,
    onDisconnect: () -> Unit,
    onReconnect: () -> Unit,
    onPairNewMac: () -> Unit,
    onRequestNotifications: () -> Unit,
    onRequestBatteryOptimization: () -> Unit,
    onDismissBatteryPrompt: () -> Unit
) {
    var selectedTab by rememberSaveable { mutableIntStateOf(0) }
    var showDisconnectConfirm by remember { mutableStateOf(false) }

    LaunchedEffect(uiState.shareNavigationTick) {
        if (uiState.shareNavigationTick > 0) {
            selectedTab = 0
        }
    }
    val isManuallyDisconnected =
        uiState.connectionState == ConnectionState.DISCONNECTED_BY_MAC ||
            uiState.connectionState == ConnectionState.DISCONNECTED_BY_USER
    val activeSendCount = uiState.uploads.count {
        it.status == UploadStatus.UPLOADING || it.status == UploadStatus.WAITING_FOR_CONNECTION
    }

    if (showDisconnectConfirm) {
        AlertDialog(
            onDismissRequest = { showDisconnectConfirm = false },
            containerColor = DropLanColors.Surface,
            titleContentColor = DropLanColors.TextPrimary,
            textContentColor = DropLanColors.TextSecondary,
            title = { Text("Disconnect from ${uiState.macName}?") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("You can reconnect anytime without scanning the QR code again.")
                    if (activeSendCount > 0) {
                        Surface(
                            color = DropLanColors.RedContainer,
                            shape = RoundedCornerShape(10.dp),
                            border = BorderStroke(1.dp, DropLanColors.Red.copy(alpha = 0.6f))
                        ) {
                            Text(
                                text = if (activeSendCount == 1) {
                                    "1 active transfer will be interrupted and cancelled."
                                } else {
                                    "$activeSendCount active transfers will be interrupted and cancelled."
                                },
                                color = DropLanColors.Red,
                                style = MaterialTheme.typography.bodyMedium,
                                modifier = Modifier.padding(10.dp)
                            )
                        }
                    }
                    OutlinedButton(
                        onClick = {
                            showDisconnectConfirm = false
                            onPairNewMac()
                        },
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text("Disconnect & pair new Mac")
                    }
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        showDisconnectConfirm = false
                        onDisconnect()
                    },
                    colors = ButtonDefaults.buttonColors(
                        containerColor = DropLanColors.Red,
                        contentColor = DropLanColors.TextPrimary
                    )
                ) {
                    Text("Disconnect")
                }
            },
            dismissButton = {
                OutlinedButton(onClick = { showDisconnectConfirm = false }) {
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
                    Row(
                        modifier = Modifier.padding(end = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        ConnectionStatusPill(uiState.connectionState)
                        if (!isManuallyDisconnected) {
                            IconButton(onClick = { showDisconnectConfirm = true }) {
                                Icon(
                                    imageVector = Icons.Default.PowerSettingsNew,
                                    contentDescription = "Disconnect",
                                    tint = DropLanColors.TextSecondary
                                )
                            }
                        }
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
                .consumeWindowInsets(innerPadding)
        ) {
            if (selectedTab == 0) {
                TransfersScreen(
                    uiState = uiState,
                    hasNotificationPermission = hasNotificationPermission,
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
                    onRetryNow = onRetryNow,
                    onReconnect = onReconnect,
                    onSwitchMac = onDisconnect,
                    onRequestNotifications = onRequestNotifications,
                    onRequestBatteryOptimization = onRequestBatteryOptimization,
                    onDismissBatteryPrompt = onDismissBatteryPrompt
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
