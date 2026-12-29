package com.droplan.android.ui

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import android.util.Size
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.filled.CameraAlt
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ContentPaste
import androidx.compose.material.icons.filled.FlashOff
import androidx.compose.material.icons.filled.FlashOn
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size as ComposeSize
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.droplan.android.data.PairUriData
import com.droplan.android.data.PairingUiState
import com.droplan.android.data.ParsedSharePayload
import com.droplan.android.data.StoredPairing
import com.droplan.android.network.PairUriParser
import com.droplan.android.network.QrScanClassification
import com.droplan.android.ui.theme.DropLanColors
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.MultiFormatReader
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.HybridBinarizer
import java.util.concurrent.Executors
import kotlinx.coroutines.delay

private data class PendingPairConfirmation(
    val data: PairUriData,
    val fromPaste: Boolean,
    val replacingMac: StoredPairing?
)

private data class ScanPromptFeedback(
    val title: String,
    val body: String,
    val isBrowserQr: Boolean
)

@Composable
fun PairingScreen(
    pairingUiState: PairingUiState,
    savedPairings: List<StoredPairing>,
    forgottenNotice: String?,
    pendingShare: ParsedSharePayload? = null,
    onBack: () -> Unit,
    onStartPairing: (PairUriData) -> Unit,
    onCancelWaiting: () -> Unit,
    onRetryScan: () -> Unit,
    onDismissForgottenNotice: () -> Unit,
    onDismissPendingShare: () -> Unit = {}
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current

    var hasCameraPermission by remember {
        mutableStateOf(
            ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                PackageManager.PERMISSION_GRANTED
        )
    }
    var cameraPermissionRequested by remember { mutableStateOf(false) }
    var showPasteDialog by remember { mutableStateOf(false) }
    var pendingConfirm by remember { mutableStateOf<PendingPairConfirmation?>(null) }
    var scanFeedback by remember { mutableStateOf<ScanPromptFeedback?>(null) }
    var torchEnabled by remember { mutableStateOf(false) }
    var hasFlashUnit by remember { mutableStateOf(false) }
    var scannerSessionNonce by remember { mutableLongStateOf(0L) }

    val cameraPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        cameraPermissionRequested = true
        hasCameraPermission = granted
    }

    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                hasCameraPermission = ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.CAMERA
                ) == PackageManager.PERMISSION_GRANTED
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    LaunchedEffect(Unit) {
        if (!hasCameraPermission) {
            cameraPermissionRequested = true
            cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
        }
    }

    val handleClassifiedQr: (QrScanClassification, Boolean) -> Unit = { result, fromPaste ->
        when (result) {
            is QrScanClassification.Valid -> {
                val existing = savedPairings.firstOrNull { it.serverId == result.data.serverId }
                if (fromPaste || existing != null) {
                    pendingConfirm = PendingPairConfirmation(
                        data = result.data,
                        fromPaste = fromPaste,
                        replacingMac = existing
                    )
                } else {
                    onStartPairing(result.data)
                }
            }
            is QrScanClassification.BrowserQr -> {
                scanFeedback = ScanPromptFeedback(
                    title = "That's the browser code",
                    body = "That's the browser code. Choose Android app on your Mac.",
                    isBrowserQr = true
                )
            }
            is QrScanClassification.InvalidPairing -> {
                scanFeedback = ScanPromptFeedback(
                    title = "That pairing QR isn't right",
                    body = "${result.message}. Generate a fresh Android app code on your Mac.",
                    isBrowserQr = false
                )
            }
            is QrScanClassification.WrongQr -> {
                scanFeedback = ScanPromptFeedback(
                    title = "That QR code isn't right",
                    body = "Open DropLAN on your Mac, click the QR icon, and choose Android app.",
                    isBrowserQr = false
                )
            }
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black)
    ) {
        // Camera background when idle and permitted
        if (pairingUiState == PairingUiState.IdleScan && hasCameraPermission) {
            QrCameraScanner(
                modifier = Modifier.fillMaxSize(),
                torchEnabled = torchEnabled,
                scanPaused = scanFeedback != null || pendingConfirm != null || showPasteDialog,
                resetNonce = scannerSessionNonce,
                onFlashAvailabilityChanged = { available ->
                    hasFlashUnit = available
                    if (!available) torchEnabled = false
                },
                onDecoded = { raw ->
                    handleClassifiedQr(PairUriParser.classify(raw), false)
                }
            )
        }

        Column(modifier = Modifier.fillMaxSize()) {
            // Top overlay bar below system status bar
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .statusBarsPadding()
                    .padding(horizontal = 8.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                IconButton(
                    onClick = onBack,
                    modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                        contentDescription = "Back",
                        tint = DropLanColors.TextPrimary
                    )
                }
                Spacer(Modifier.width(4.dp))
                Text(
                    text = "Add a Mac",
                    style = MaterialTheme.typography.titleLarge,
                    color = DropLanColors.TextPrimary,
                    modifier = Modifier.weight(1f)
                )
                if (pairingUiState == PairingUiState.IdleScan && hasCameraPermission && hasFlashUnit) {
                    IconButton(
                        onClick = { torchEnabled = !torchEnabled },
                        modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                    ) {
                        Icon(
                            imageVector = if (torchEnabled) Icons.Default.FlashOff else Icons.Default.FlashOn,
                            contentDescription = if (torchEnabled) "Turn off flashlight" else "Turn on flashlight",
                            tint = DropLanColors.TextPrimary
                        )
                    }
                }
            }

            // Center viewfinder / state region
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp),
                contentAlignment = Alignment.Center
            ) {
                if (pairingUiState == PairingUiState.IdleScan) {
                    val feedback = scanFeedback
                    if (feedback != null) {
                        BannerAlertCard(
                            title = feedback.title,
                            body = feedback.body,
                            isError = true,
                            actionLabel = "Scan again",
                            actionIcon = Icons.Default.Refresh,
                            onAction = {
                                scanFeedback = null
                                scannerSessionNonce += 1L
                            }
                        )
                    } else if (!hasCameraPermission) {
                        CameraPermissionCard(
                            showSettingsFirst = cameraPermissionRequested,
                            onRequestCamera = {
                                cameraPermissionRequested = true
                                cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
                            },
                            onOpenSettings = {
                                val intent = Intent(
                                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                    Uri.fromParts("package", context.packageName, null)
                                )
                                runCatching { context.startActivity(intent) }
                            }
                        )
                    }
                } else {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .verticalScroll(rememberScrollState()),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        when (pairingUiState) {
                            is PairingUiState.WaitingForMac -> WaitingForMacCard(
                                state = pairingUiState,
                                onCancel = onCancelWaiting
                            )
                            PairingUiState.Denied -> StatusResultCard(
                                title = "Declined on Mac",
                                body = "The pairing request was declined on your Mac.",
                                isError = true,
                                onRetry = {
                                    scannerSessionNonce += 1L
                                    onRetryScan()
                                }
                            )
                            PairingUiState.Expired -> StatusResultCard(
                                title = "Pairing expired",
                                body = "The pairing code or approval timed out. Generate a fresh code on your Mac.",
                                isError = false,
                                onRetry = {
                                    scannerSessionNonce += 1L
                                    onRetryScan()
                                }
                            )
                            is PairingUiState.Error -> StatusResultCard(
                                title = "Could not pair",
                                body = pairingUiState.message,
                                isError = true,
                                onRetry = {
                                    scannerSessionNonce += 1L
                                    onRetryScan()
                                }
                            )
                            PairingUiState.IdleScan -> Unit
                        }
                    }
                }
            }

            // Bottom guidance panel
            Surface(
                modifier = Modifier.fillMaxWidth(),
                color = DropLanColors.Surface,
                shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp)
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .verticalScroll(rememberScrollState())
                        .navigationBarsPadding()
                        .padding(horizontal = 20.dp, vertical = 18.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp)
                ) {
                    if (pendingShare != null && !pendingShare.isEmpty) {
                        BannerAlertCard(
                            title = "Ready to send to Mac",
                            body = "${pendingShare.describe()} queued — pair a Mac to send.",
                            isError = false,
                            actionLabel = "Cancel",
                            actionIcon = Icons.Default.Close,
                            onAction = onDismissPendingShare
                        )
                    }

                    if (!forgottenNotice.isNullOrBlank()) {
                        BannerAlertCard(
                            title = "Pairing removed",
                            body = forgottenNotice,
                            isError = false,
                            actionLabel = "Dismiss",
                            actionIcon = Icons.Default.Close,
                            onAction = onDismissForgottenNotice
                        )
                    }

                    Text(
                        text = "Scan the Android app code",
                        style = MaterialTheme.typography.titleLarge,
                        color = DropLanColors.TextPrimary
                    )

                    ScannerStepRow(number = 1, text = "Join the same Wi-Fi as your Mac")
                    ScannerStepRow(number = 2, text = "On your Mac, click the QR icon in DropLAN")
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        StepNumberBadge(3)
                        Text(
                            text = buildAnnotatedString {
                                append("Choose ")
                                withStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = DropLanColors.TextPrimary)) {
                                    append("Android app")
                                }
                                append(", not Browser")
                            },
                            style = MaterialTheme.typography.bodyMedium,
                            color = DropLanColors.TextSecondary
                        )
                    }

                    OutlinedButton(
                        onClick = { showPasteDialog = true },
                        shape = RoundedCornerShape(999.dp),
                        border = BorderStroke(1.dp, DropLanColors.Border),
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 50.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.ContentPaste,
                            contentDescription = null,
                            tint = DropLanColors.TextPrimary,
                            modifier = Modifier.size(18.dp)
                        )
                        Spacer(Modifier.width(8.dp))
                        Text(
                            text = "Paste pairing link",
                            style = MaterialTheme.typography.labelLarge,
                            color = DropLanColors.TextPrimary
                        )
                    }
                }
            }
        }
    }

    if (showPasteDialog) {
        PastePairingDialog(
            savedPairings = savedPairings,
            onDismiss = { showPasteDialog = false },
            onParsedValid = { data, replacing ->
                showPasteDialog = false
                pendingConfirm = PendingPairConfirmation(
                    data = data,
                    fromPaste = true,
                    replacingMac = replacing
                )
            }
        )
    }

    val confirm = pendingConfirm
    if (confirm != null) {
        val isReplace = confirm.replacingMac != null
        AlertDialog(
            onDismissRequest = {
                pendingConfirm = null
                scannerSessionNonce += 1L
            },
            containerColor = DropLanColors.Surface,
            titleContentColor = DropLanColors.TextPrimary,
            textContentColor = DropLanColors.TextSecondary,
            title = {
                Text(
                    if (isReplace) {
                        "Replace ${confirm.replacingMac?.macName ?: confirm.data.macName}?"
                    } else {
                        "Pair with ${confirm.data.macName}?"
                    }
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Mac: ${confirm.data.macName}")
                    Text("Address: ${confirm.data.host}:${confirm.data.port}")
                    if (isReplace) {
                        Text(
                            text = "This Mac is already saved. Confirm to replace its stored pairing.",
                            color = DropLanColors.Amber
                        )
                    }
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        val chosen = confirm.data
                        pendingConfirm = null
                        onStartPairing(chosen)
                    },
                    colors = ButtonDefaults.buttonColors(
                        containerColor = DropLanColors.Purple,
                        contentColor = DropLanColors.TextPrimary
                    ),
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                ) {
                    Icon(
                        imageVector = Icons.Default.Check,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(Modifier.width(6.dp))
                    Text(if (isReplace) "Replace & pair" else "Pair")
                }
            },
            dismissButton = {
                OutlinedButton(
                    onClick = {
                        pendingConfirm = null
                        scannerSessionNonce += 1L
                    },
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
}

@Composable
private fun StepNumberBadge(number: Int) {
    Box(
        modifier = Modifier
            .size(26.dp)
            .clip(CircleShape)
            .background(DropLanColors.SurfaceSentTint),
        contentAlignment = Alignment.Center
    ) {
        Text(
            text = number.toString(),
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.SemiBold,
            color = DropLanColors.Purple
        )
    }
}

@Composable
private fun ScannerStepRow(number: Int, text: String) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        StepNumberBadge(number)
        Text(
            text = text,
            style = MaterialTheme.typography.bodyMedium,
            color = DropLanColors.TextSecondary
        )
    }
}

@Composable
private fun CameraPermissionCard(
    showSettingsFirst: Boolean,
    onRequestCamera: () -> Unit,
    onOpenSettings: () -> Unit
) {
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = DropLanColors.Surface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, DropLanColors.Border)
    ) {
        Column(
            modifier = Modifier
                .padding(24.dp)
                .verticalScroll(rememberScrollState()),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Icon(
                imageVector = Icons.Default.QrCodeScanner,
                contentDescription = null,
                tint = DropLanColors.Purple,
                modifier = Modifier.size(44.dp)
            )
            Text(
                text = "Camera permission needed",
                style = MaterialTheme.typography.titleMedium,
                color = DropLanColors.TextPrimary,
                textAlign = TextAlign.Center
            )
            Text(
                text = "Allow camera access to scan your Mac's QR code, or use Paste pairing link below.",
                style = MaterialTheme.typography.bodyMedium,
                color = DropLanColors.TextSecondary,
                textAlign = TextAlign.Center
            )
            Button(
                onClick = onRequestCamera,
                colors = ButtonDefaults.buttonColors(
                    containerColor = DropLanColors.Purple,
                    contentColor = DropLanColors.TextPrimary
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .defaultMinSize(minHeight = 48.dp)
            ) {
                Icon(Icons.Default.CameraAlt, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text("Allow camera")
            }
            if (showSettingsFirst) {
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
            }
        }
    }
}

@Composable
private fun WaitingForMacCard(
    state: PairingUiState.WaitingForMac,
    onCancel: () -> Unit
) {
    var secondsLeft by remember(state.expiresAtMs) {
        mutableLongStateOf(maxOf(0L, (state.expiresAtMs - System.currentTimeMillis()) / 1000L))
    }

    LaunchedEffect(state.expiresAtMs) {
        while (true) {
            secondsLeft = maxOf(0L, (state.expiresAtMs - System.currentTimeMillis()) / 1000L)
            if (secondsLeft == 0L) break
            delay(500L)
        }
    }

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
            CircularProgressIndicator(color = DropLanColors.Purple)
            Text(
                text = "Approve on ${state.macName}",
                style = MaterialTheme.typography.titleMedium,
                color = DropLanColors.TextPrimary
            )
            Text(
                text = "Confirm the pairing prompt on your Mac (${secondsLeft}s remaining).",
                style = MaterialTheme.typography.bodyMedium,
                color = DropLanColors.TextSecondary,
                textAlign = TextAlign.Center
            )
            OutlinedButton(
                onClick = onCancel,
                modifier = Modifier.defaultMinSize(minHeight = 48.dp)
            ) {
                Icon(Icons.Default.Close, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text("Cancel")
            }
        }
    }
}

@Composable
private fun StatusResultCard(
    title: String,
    body: String,
    isError: Boolean,
    onRetry: () -> Unit
) {
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = if (isError) DropLanColors.RedContainer else DropLanColors.Surface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, if (isError) DropLanColors.Red else DropLanColors.Border)
    ) {
        Column(
            modifier = Modifier.padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleMedium,
                color = DropLanColors.TextPrimary
            )
            Text(
                text = body,
                style = MaterialTheme.typography.bodyMedium,
                color = DropLanColors.TextSecondary,
                textAlign = TextAlign.Center
            )
            Button(
                onClick = onRetry,
                colors = ButtonDefaults.buttonColors(
                    containerColor = DropLanColors.Purple,
                    contentColor = DropLanColors.TextPrimary
                ),
                modifier = Modifier.defaultMinSize(minHeight = 48.dp)
            ) {
                Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text("Scan again")
            }
        }
    }
}

@Composable
private fun PastePairingDialog(
    savedPairings: List<StoredPairing>,
    onDismiss: () -> Unit,
    onParsedValid: (PairUriData, StoredPairing?) -> Unit
) {
    var input by remember { mutableStateOf("") }
    var inlineError by remember { mutableStateOf<String?>(null) }

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = DropLanColors.Surface,
        titleContentColor = DropLanColors.TextPrimary,
        textContentColor = DropLanColors.TextSecondary,
        title = { Text("Paste pairing link") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    value = input,
                    onValueChange = {
                        input = it
                        inlineError = null
                    },
                    placeholder = { Text("droplan://pair?...") },
                    singleLine = false,
                    isError = inlineError != null,
                    modifier = Modifier.fillMaxWidth()
                )
                val err = inlineError
                if (!err.isNullOrBlank()) {
                    Text(
                        text = err,
                        style = MaterialTheme.typography.bodyMedium,
                        color = DropLanColors.Red
                    )
                }
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    when (val classified = PairUriParser.classify(input)) {
                        is QrScanClassification.Valid -> {
                            val replacing = savedPairings.firstOrNull { it.serverId == classified.data.serverId }
                            onParsedValid(classified.data, replacing)
                        }
                        is QrScanClassification.BrowserQr -> {
                            inlineError = "That's the browser code. Choose Android app on your Mac."
                        }
                        is QrScanClassification.InvalidPairing -> {
                            inlineError = classified.message
                        }
                        is QrScanClassification.WrongQr -> {
                            inlineError = "That link isn't right. Copy the link from Android app on your Mac."
                        }
                    }
                },
                enabled = input.isNotBlank(),
                colors = ButtonDefaults.buttonColors(
                    containerColor = DropLanColors.Purple,
                    contentColor = DropLanColors.TextPrimary
                ),
                modifier = Modifier.defaultMinSize(minHeight = 48.dp)
            ) {
                Icon(Icons.AutoMirrored.Filled.ArrowForward, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text("Continue")
            }
        },
        dismissButton = {
            OutlinedButton(
                onClick = onDismiss,
                modifier = Modifier.defaultMinSize(minHeight = 48.dp)
            ) {
                Icon(Icons.Default.Close, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text("Cancel")
            }
        }
    )
}

@Composable
private fun QrCameraScanner(
    modifier: Modifier = Modifier,
    torchEnabled: Boolean,
    scanPaused: Boolean,
    resetNonce: Long,
    onFlashAvailabilityChanged: (Boolean) -> Unit,
    onDecoded: (String) -> Unit
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val previewView = remember { PreviewView(context) }
    val executor = remember { Executors.newSingleThreadExecutor() }
    var triggered by remember(resetNonce) { mutableStateOf(false) }
    var boundCamera by remember { mutableStateOf<Camera?>(null) }

    LaunchedEffect(torchEnabled, boundCamera) {
        val cam = boundCamera ?: return@LaunchedEffect
        if (cam.cameraInfo.hasFlashUnit()) {
            runCatching { cam.cameraControl.enableTorch(torchEnabled) }
        }
    }

    DisposableEffect(lifecycleOwner) {
        val providerFuture = ProcessCameraProvider.getInstance(context)
        val mainExecutor = ContextCompat.getMainExecutor(context)

        val listener = Runnable {
            val cameraProvider = runCatching { providerFuture.get() }.getOrNull() ?: return@Runnable
            val preview = Preview.Builder().build().apply {
                surfaceProvider = previewView.surfaceProvider
            }

            val reader = MultiFormatReader().apply {
                setHints(
                    mapOf(
                        DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
                        DecodeHintType.TRY_HARDER to true,
                        DecodeHintType.ALSO_INVERTED to true
                    )
                )
            }

            val resolutionSelector = ResolutionSelector.Builder()
                .setResolutionStrategy(
                    ResolutionStrategy(
                        Size(1280, 720),
                        ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER
                    )
                )
                .build()

            val analyzer = ImageAnalysis.Builder()
                .setResolutionSelector(resolutionSelector)
                .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                .build()
            analyzer.setAnalyzer(executor) { imageProxy ->
                if (!triggered && !scanPaused) {
                    val decoded = decodeQrFromProxy(reader, imageProxy)
                    if (!decoded.isNullOrBlank()) {
                        triggered = true
                        mainExecutor.execute { onDecoded(decoded) }
                    }
                }
                imageProxy.close()
            }

            runCatching {
                cameraProvider.unbindAll()
                val cam = cameraProvider.bindToLifecycle(
                    lifecycleOwner,
                    CameraSelector.DEFAULT_BACK_CAMERA,
                    preview,
                    analyzer
                )
                boundCamera = cam
                mainExecutor.execute {
                    onFlashAvailabilityChanged(cam.cameraInfo.hasFlashUnit())
                }
            }
        }

        providerFuture.addListener(listener, mainExecutor)

        onDispose {
            boundCamera = null
            runCatching { providerFuture.get().unbindAll() }
            executor.shutdownNow()
        }
    }

    Box(modifier = modifier) {
        AndroidView(
            factory = { previewView },
            modifier = Modifier.fillMaxSize()
        )
        // Dimmed surroundings with clear central scan frame & 4 purple corner brackets
        Canvas(
            modifier = Modifier
                .fillMaxSize()
                .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
        ) {
            val frameSize = minOf(size.width * 0.68f, size.height * 0.36f, 260.dp.toPx())
            val left = (size.width - frameSize) / 2f
            val top = (size.height - frameSize) * 0.34f
            val cornerPx = 22.dp.toPx()

            drawRect(color = Color.Black.copy(alpha = 0.62f))
            drawRoundRect(
                color = Color.Transparent,
                topLeft = Offset(left, top),
                size = ComposeSize(frameSize, frameSize),
                cornerRadius = CornerRadius(cornerPx, cornerPx),
                blendMode = BlendMode.Clear
            )

            val bracketLen = 30.dp.toPx()
            val stroke = 4.dp.toPx()
            val rect = Rect(left, top, left + frameSize, top + frameSize)
            val r = cornerPx
            val bracketPath = Path().apply {
                // Top-left
                moveTo(rect.left, rect.top + bracketLen)
                lineTo(rect.left, rect.top + r)
                quadraticTo(rect.left, rect.top, rect.left + r, rect.top)
                lineTo(rect.left + bracketLen, rect.top)

                // Top-right
                moveTo(rect.right - bracketLen, rect.top)
                lineTo(rect.right - r, rect.top)
                quadraticTo(rect.right, rect.top, rect.right, rect.top + r)
                lineTo(rect.right, rect.top + bracketLen)

                // Bottom-right
                moveTo(rect.right, rect.bottom - bracketLen)
                lineTo(rect.right, rect.bottom - r)
                quadraticTo(rect.right, rect.bottom, rect.right - r, rect.bottom)
                lineTo(rect.right - bracketLen, rect.bottom)

                // Bottom-left
                moveTo(rect.left + bracketLen, rect.bottom)
                lineTo(rect.left + r, rect.bottom)
                quadraticTo(rect.left, rect.bottom, rect.left, rect.bottom - r)
                lineTo(rect.left, rect.bottom - bracketLen)
            }
            drawPath(
                path = bracketPath,
                color = DropLanColors.Purple,
                style = Stroke(width = stroke, cap = StrokeCap.Round, join = StrokeJoin.Round)
            )
        }
    }
}

private fun decodeQrFromProxy(reader: MultiFormatReader, image: ImageProxy): String? {
    val plane = image.planes.firstOrNull() ?: return null
    val width = image.width
    val height = image.height
    if (width <= 0 || height <= 0) return null

    val buffer = plane.buffer.duplicate()
    buffer.rewind()
    val raw = ByteArray(buffer.remaining())
    buffer.get(raw)
    return decodeQrFromYPlane(reader, raw, width, height, plane.rowStride)
}

internal fun decodeQrFromYPlane(
    reader: MultiFormatReader,
    rawY: ByteArray,
    width: Int,
    height: Int,
    rowStride: Int
): String? {
    if (width <= 0 || height <= 0 || rowStride < width) return null

    val tightY = if (rowStride == width && rawY.size >= width * height) {
        if (rawY.size == width * height) rawY else rawY.copyOf(width * height)
    } else {
        ByteArray(width * height).also { dst ->
            for (row in 0 until height) {
                val srcOffset = row * rowStride
                if (srcOffset + width > rawY.size) return null
                System.arraycopy(rawY, srcOffset, dst, row * width, width)
            }
        }
    }

    val source = PlanarYUVLuminanceSource(
        tightY,
        width,
        height,
        0,
        0,
        width,
        height,
        false
    )
    return runCatching {
        reader.decodeWithState(BinaryBitmap(HybridBinarizer(source))).text
    }.getOrNull()
}
