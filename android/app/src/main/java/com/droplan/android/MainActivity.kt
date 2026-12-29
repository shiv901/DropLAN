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
import android.view.HapticFeedbackConstants
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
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
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.NotificationsActive
import androidx.compose.material.icons.filled.PowerSettingsNew
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Wifi
import androidx.compose.material.icons.filled.WifiOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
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
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.droplan.android.data.ConnectionState
import com.droplan.android.data.DropLanRepository
import com.droplan.android.data.OfferSaveState
import com.droplan.android.data.ShareIntentParser
import com.droplan.android.data.UploadStatus
import com.droplan.android.ui.ConnectionStatusPill
import com.droplan.android.ui.DoubleBackExitTracker
import com.droplan.android.ui.MacFilesScreen
import com.droplan.android.ui.PairingScreen
import com.droplan.android.ui.SavedMacsScreen
import com.droplan.android.ui.TransfersScreen
import com.droplan.android.ui.theme.DropLanColors
import com.droplan.android.ui.theme.DropLanTheme

private const val PERMISSION_ACCESS_LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK"

class MainActivity : ComponentActivity() {
    private lateinit var repository: DropLanRepository
    private val backExitTracker = DoubleBackExitTracker()

    override fun onCreate(savedInstanceState: Bundle?) {
        setTheme(R.style.Theme_DropLAN)
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        repository = (application as DropLanApp).repository
        if (savedInstanceState == null) {
            handleShareIntent(intent)
        }

        setContent {
            DropLanTheme {
                val context = LocalContext.current
                val view = LocalView.current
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
                var askedNotificationsOnBoot by rememberSaveable { mutableStateOf(false) }
                var showNotificationRationale by rememberSaveable { mutableStateOf(false) }
                val notificationLauncher = rememberLauncherForActivityResult(
                    ActivityResultContracts.RequestPermission()
                ) { granted ->
                    hasNotificationPermission = granted || checkNotificationPermission(context)
                }

                val lifecycleOwner = LocalLifecycleOwner.current
                DisposableEffect(lifecycleOwner) {
                    val observer = LifecycleEventObserver { _, event ->
                        if (event == Lifecycle.Event.ON_RESUME) {
                            hasLocalNetworkPermission = checkLocalNetworkPermission(context)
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

                // Light haptic feedback when Mac approves pairing
                LaunchedEffect(uiState.pairingSucceededTick) {
                    if (uiState.pairingSucceededTick > 0) {
                        val feedback = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                            HapticFeedbackConstants.CONFIRM
                        } else {
                            HapticFeedbackConstants.VIRTUAL_KEY
                        }
                        view.performHapticFeedback(feedback)
                    }
                }

                // Permission explanation + request on boot (local network -> notifications)
                LaunchedEffect(hasLocalNetworkPermission) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                        hasLocalNetworkPermission &&
                        !hasNotificationPermission &&
                        !askedNotificationsOnBoot
                    ) {
                        askedNotificationsOnBoot = true
                        showNotificationRationale = true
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
                            val settingsIntent = Intent(
                                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                Uri.fromParts("package", packageName, null)
                            )
                            runCatching { startActivity(settingsIntent) }
                        },
                        onRecheck = {
                            hasLocalNetworkPermission = checkLocalNetworkPermission(context)
                        }
                    )
                    return@DropLanTheme
                }

                if (showNotificationRationale &&
                    Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                    !hasNotificationPermission
                ) {
                    AlertDialog(
                        onDismissRequest = { showNotificationRationale = false },
                        containerColor = DropLanColors.Surface,
                        titleContentColor = DropLanColors.TextPrimary,
                        textContentColor = DropLanColors.TextSecondary,
                        title = { Text("Allow transfer notifications?") },
                        text = {
                            Text(
                                "DropLAN uses notifications to keep background transfers alive and alert you when files or texts arrive while your screen is locked."
                            )
                        },
                        confirmButton = {
                            Button(
                                onClick = {
                                    showNotificationRationale = false
                                    notificationLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                                },
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = DropLanColors.Purple,
                                    contentColor = DropLanColors.TextPrimary
                                ),
                                modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                            ) {
                                Icon(
                                    imageVector = Icons.Default.NotificationsActive,
                                    contentDescription = null,
                                    modifier = Modifier.size(18.dp)
                                )
                                Spacer(Modifier.width(6.dp))
                                Text("Allow notifications")
                            }
                        },
                        dismissButton = {
                            OutlinedButton(
                                onClick = { showNotificationRationale = false },
                                modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                            ) {
                                Icon(
                                    imageVector = Icons.Default.Close,
                                    contentDescription = null,
                                    modifier = Modifier.size(18.dp)
                                )
                                Spacer(Modifier.width(6.dp))
                                Text("Not now")
                            }
                        }
                    )
                }

                val requestNotificationsWithRecovery: () -> Unit = {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        if (shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)) {
                            notificationLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                        } else {
                            openNotificationSettings(context)
                        }
                    }
                }

                val handleTopLevelBack: () -> Unit = {
                    if (backExitTracker.onBackPressed()) {
                        finish()
                    } else {
                        Toast.makeText(context, "Press back again to exit", Toast.LENGTH_SHORT).show()
                    }
                }

                val showDisconnectedHome =
                    uiState.pairing == null ||
                        uiState.connectionState == ConnectionState.DISCONNECTED_BY_MAC ||
                        uiState.connectionState == ConnectionState.DISCONNECTED_BY_USER

                if (uiState.showQrScanner) {
                    BackHandler {
                        repository.closeQrScanner()
                    }
                    PairingScreen(
                        pairingUiState = uiState.pairingUiState,
                        savedPairings = uiState.savedPairings,
                        forgottenNotice = uiState.forgottenNotice,
                        pendingShare = uiState.pendingShare,
                        onBack = repository::closeQrScanner,
                        onStartPairing = repository::startPairing,
                        onCancelWaiting = repository::cancelPairing,
                        onRetryScan = repository::resetPairingPrompt,
                        onDismissForgottenNotice = repository::dismissForgottenNotice,
                        onDismissPendingShare = repository::dismissPendingShare
                    )
                } else if (showDisconnectedHome) {
                    BackHandler {
                        handleTopLevelBack()
                    }
                    SavedMacsScreen(
                        uiState = uiState,
                        hasNotificationPermission = hasNotificationPermission,
                        snackbarHostState = snackbarHostState,
                        onReconnectMac = repository::reconnectToSavedMac,
                        onRemoveSavedMac = repository::removeSavedMac,
                        onScanNewMac = repository::openQrScanner,
                        onRequestNotifications = requestNotificationsWithRecovery,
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
                        onRequestNotifications = requestNotificationsWithRecovery,
                        onRequestBatteryOptimization = {
                            openBatteryOptimizationPrompt(context)
                        },
                        onDismissBatteryPrompt = repository::dismissBatteryPrompt,
                        onTopLevelBack = handleTopLevelBack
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
    onDismissBatteryPrompt: () -> Unit,
    onTopLevelBack: () -> Unit
) {
    var selectedTab by rememberSaveable { mutableIntStateOf(0) }
    var showDisconnectConfirm by remember { mutableStateOf(false) }

    LaunchedEffect(uiState.shareNavigationTick) {
        if (uiState.shareNavigationTick > 0) {
            selectedTab = 0
        }
    }

    // Back on Mac files switches to Transfers first; Back on Transfers triggers 2s double-back exit
    BackHandler {
        if (selectedTab == 1) {
            selectedTab = 0
        } else {
            onTopLevelBack()
        }
    }

    val isManuallyDisconnected =
        uiState.connectionState == ConnectionState.DISCONNECTED_BY_MAC ||
            uiState.connectionState == ConnectionState.DISCONNECTED_BY_USER
    val activeSendCount = uiState.uploads.count {
        it.status == UploadStatus.UPLOADING || it.status == UploadStatus.WAITING_FOR_CONNECTION
    }
    val activeReceiveCount =
        uiState.pushOffers.count { it.saveState == OfferSaveState.SAVING } +
            uiState.savingMacFileIds.size
    val activeTransferCount = activeSendCount + activeReceiveCount

    if (showDisconnectConfirm) {
        AlertDialog(
            onDismissRequest = { showDisconnectConfirm = false },
            containerColor = DropLanColors.Surface,
            titleContentColor = DropLanColors.TextPrimary,
            textContentColor = DropLanColors.TextSecondary,
            title = { Text("Disconnect during transfer?") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Surface(
                        color = DropLanColors.RedContainer,
                        shape = RoundedCornerShape(10.dp),
                        border = BorderStroke(1.dp, DropLanColors.Red.copy(alpha = 0.6f))
                    ) {
                        Text(
                            text = if (activeTransferCount == 1) {
                                "1 active transfer will be interrupted and cancelled."
                            } else {
                                "$activeTransferCount active transfers will be interrupted and cancelled."
                            },
                            color = DropLanColors.Red,
                            style = MaterialTheme.typography.bodyMedium,
                            modifier = Modifier.padding(10.dp)
                        )
                    }
                    OutlinedButton(
                        onClick = {
                            showDisconnectConfirm = false
                            onPairNewMac()
                        },
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 48.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.QrCodeScanner,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                        Spacer(Modifier.width(6.dp))
                        Text("Disconnect & add a Mac")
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
                    ),
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                ) {
                    Icon(
                        imageVector = Icons.Default.PowerSettingsNew,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(Modifier.width(6.dp))
                    Text("Disconnect")
                }
            },
            dismissButton = {
                OutlinedButton(
                    onClick = { showDisconnectConfirm = false },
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

    val navColors = NavigationBarItemDefaults.colors(
        selectedIconColor = DropLanColors.Purple,
        selectedTextColor = DropLanColors.Purple,
        indicatorColor = DropLanColors.SurfaceSentTint,
        unselectedIconColor = DropLanColors.TextSecondary,
        unselectedTextColor = DropLanColors.TextSecondary
    )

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
                            text = uiState.macName,
                            style = MaterialTheme.typography.labelMedium,
                            color = DropLanColors.TextSecondary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                },
                actions = {
                    Row(
                        modifier = Modifier.padding(end = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(2.dp)
                    ) {
                        ConnectionStatusPill(uiState.connectionState)
                        if (!isManuallyDisconnected) {
                            IconButton(
                                onClick = {
                                    if (activeTransferCount > 0) {
                                        showDisconnectConfirm = true
                                    } else {
                                        onDisconnect()
                                    }
                                },
                                modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                            ) {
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
                    icon = { Icon(Icons.Default.ArrowUpward, contentDescription = null) },
                    label = { Text("Transfers") },
                    colors = navColors
                )
                NavigationBarItem(
                    selected = selectedTab == 1,
                    onClick = { selectedTab = 1 },
                    icon = { Icon(Icons.Default.Folder, contentDescription = null) },
                    label = { Text("Mac files") },
                    colors = navColors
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
                .statusBarsPadding()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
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
                        text = "Android requires local network permission so DropLAN can find and connect to your Mac over Wi-Fi without cloud servers.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = DropLanColors.TextSecondary,
                        textAlign = TextAlign.Center
                    )
                    Button(
                        onClick = onRequest,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = DropLanColors.Purple,
                            contentColor = DropLanColors.TextPrimary
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 48.dp)
                    ) {
                        Icon(Icons.Default.Wifi, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(8.dp))
                        Text("Allow local network")
                    }
                    OutlinedButton(
                        onClick = onOpenSettings,
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 48.dp)
                    ) {
                        Icon(Icons.Default.Settings, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(8.dp))
                        Text("Open settings")
                    }
                    OutlinedButton(
                        onClick = onRecheck,
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 48.dp)
                    ) {
                        Icon(Icons.Default.Check, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(8.dp))
                        Text("I enabled it")
                    }
                }
            }
        }
    }
}
