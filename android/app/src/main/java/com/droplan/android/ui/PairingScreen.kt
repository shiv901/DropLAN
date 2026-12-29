package com.droplan.android.ui

import android.Manifest
import android.content.pm.PackageManager
import android.util.Size
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.droplan.android.BuildConfig
import com.droplan.android.data.PairingUiState
import com.droplan.android.data.ParsedSharePayload
import com.droplan.android.ui.theme.DropLanColors
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.MultiFormatReader
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.HybridBinarizer
import java.util.concurrent.Executors
import kotlinx.coroutines.delay

@Composable
fun PairingScreen(
    pairingUiState: PairingUiState,
    forgottenNotice: String?,
    pendingShare: ParsedSharePayload? = null,
    canGoBack: Boolean = false,
    onBack: () -> Unit = {},
    onScanUri: (String) -> Unit,
    onCancelWaiting: () -> Unit,
    onRetryScan: () -> Unit,
    onDismissForgottenNotice: () -> Unit,
    onDismissPendingShare: () -> Unit = {}
) {
    val context = LocalContext.current
    var hasCameraPermission by remember {
        mutableStateOf(
            ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                PackageManager.PERMISSION_GRANTED
        )
    }
    var showDebugPasteDialog by remember { mutableStateOf(false) }

    val cameraPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        hasCameraPermission = granted
    }

    LaunchedEffect(Unit) {
        if (!hasCameraPermission) {
            cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
        }
    }

    Surface(
        modifier = Modifier.fillMaxSize(),
        color = DropLanColors.Background
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            if (canGoBack && pairingUiState == PairingUiState.IdleScan) {
                Box(modifier = Modifier.fillMaxWidth()) {
                    TextButton(
                        onClick = onBack,
                        modifier = Modifier.align(Alignment.CenterStart)
                    ) {
                        Text("Back to saved Macs")
                    }
                }
            }

            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(
                    text = "DropLAN",
                    style = MaterialTheme.typography.titleLarge,
                    color = DropLanColors.TextPrimary
                )
                Spacer(Modifier.height(4.dp))
                Text(
                    text = "Scan the pairing QR code shown on your Mac",
                    style = MaterialTheme.typography.bodyMedium,
                    color = DropLanColors.TextSecondary,
                    textAlign = TextAlign.Center
                )
            }

            if (pendingShare != null && !pendingShare.isEmpty) {
                BannerAlertCard(
                    title = "Ready to send to Mac",
                    body = "${pendingShare.describe()} queued — pair a Mac to send.",
                    isError = false,
                    actionLabel = "Cancel",
                    onAction = onDismissPendingShare
                )
            }

            if (!forgottenNotice.isNullOrBlank()) {
                BannerAlertCard(
                    title = "Pairing removed",
                    body = forgottenNotice,
                    isError = false,
                    actionLabel = "Dismiss",
                    onAction = onDismissForgottenNotice
                )
            }

            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f),
                contentAlignment = Alignment.Center
            ) {
                when (pairingUiState) {
                    PairingUiState.IdleScan -> {
                        if (hasCameraPermission) {
                            QrCameraScanner(
                                modifier = Modifier.fillMaxSize(),
                                onDecoded = onScanUri
                            )
                        } else {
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
                                        imageVector = Icons.Default.QrCodeScanner,
                                        contentDescription = null,
                                        tint = DropLanColors.Purple,
                                        modifier = Modifier.size(44.dp)
                                    )
                                    Text(
                                        text = "Camera access needed to scan the Mac QR code",
                                        style = MaterialTheme.typography.bodyLarge,
                                        color = DropLanColors.TextPrimary,
                                        textAlign = TextAlign.Center
                                    )
                                    Button(
                                        onClick = {
                                            cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
                                        },
                                        colors = ButtonDefaults.buttonColors(containerColor = DropLanColors.Purple)
                                    ) {
                                        Text("Allow camera")
                                    }
                                }
                            }
                        }
                    }

                    is PairingUiState.WaitingForMac -> {
                        WaitingForMacCard(
                            state = pairingUiState,
                            onCancel = onCancelWaiting
                        )
                    }

                    PairingUiState.Denied -> {
                        StatusResultCard(
                            title = "Declined on Mac",
                            body = "The pairing request was declined on your Mac.",
                            isError = true,
                            onRetry = onRetryScan
                        )
                    }

                    PairingUiState.Expired -> {
                        StatusResultCard(
                            title = "Pairing expired",
                            body = "The pairing code or approval timed out. Generate a fresh code on your Mac.",
                            isError = false,
                            onRetry = onRetryScan
                        )
                    }

                    is PairingUiState.Error -> {
                        StatusResultCard(
                            title = "Could not pair",
                            body = pairingUiState.message,
                            isError = true,
                            onRetry = onRetryScan
                        )
                    }
                }
            }

            if (BuildConfig.DEBUG && pairingUiState == PairingUiState.IdleScan) {
                OutlinedButton(
                    onClick = { showDebugPasteDialog = true },
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text("Paste pairing link")
                }
            }
        }
    }

    if (BuildConfig.DEBUG && showDebugPasteDialog) {
        DebugPastePairingDialog(
            onDismiss = { showDebugPasteDialog = false },
            onSubmit = { link ->
                showDebugPasteDialog = false
                onScanUri(link)
            }
        )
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
            OutlinedButton(onClick = onCancel) {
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
                colors = ButtonDefaults.buttonColors(containerColor = DropLanColors.Purple)
            ) {
                Text("Scan again")
            }
        }
    }
}

@Composable
private fun DebugPastePairingDialog(
    onDismiss: () -> Unit,
    onSubmit: (String) -> Unit
) {
    var input by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Paste pairing link") },
        text = {
            OutlinedTextField(
                value = input,
                onValueChange = { input = it },
                placeholder = { Text("droplan://pair?...") },
                singleLine = false,
                modifier = Modifier.fillMaxWidth()
            )
        },
        confirmButton = {
            Button(
                onClick = { onSubmit(input.trim()) },
                enabled = input.isNotBlank()
            ) {
                Text("Pair")
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("Cancel")
            }
        }
    )
}

@Composable
private fun QrCameraScanner(
    modifier: Modifier = Modifier,
    onDecoded: (String) -> Unit
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val previewView = remember { PreviewView(context) }
    val executor = remember { Executors.newSingleThreadExecutor() }
    var triggered by remember { mutableStateOf(false) }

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
                if (!triggered) {
                    val decoded = decodeQrFromProxy(reader, imageProxy)
                    if (!decoded.isNullOrBlank() &&
                        decoded.trim().startsWith("droplan://pair", ignoreCase = true)
                    ) {
                        triggered = true
                        mainExecutor.execute { onDecoded(decoded) }
                    }
                }
                imageProxy.close()
            }

            runCatching {
                cameraProvider.unbindAll()
                cameraProvider.bindToLifecycle(
                    lifecycleOwner,
                    CameraSelector.DEFAULT_BACK_CAMERA,
                    preview,
                    analyzer
                )
            }
        }

        providerFuture.addListener(listener, mainExecutor)

        onDispose {
            runCatching { providerFuture.get().unbindAll() }
            executor.shutdownNow()
        }
    }

    Box(
        modifier = modifier
            .clip(RoundedCornerShape(16.dp))
            .background(Color.Black)
    ) {
        AndroidView(
            factory = { previewView },
            modifier = Modifier.fillMaxSize()
        )
        Box(
            modifier = Modifier
                .size(220.dp)
                .align(Alignment.Center)
                .border(2.dp, DropLanColors.Purple, RoundedCornerShape(18.dp))
        )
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

    val normal = runCatching {
        reader.decodeWithState(BinaryBitmap(HybridBinarizer(source))).text
    }.getOrNull()
    reader.reset()
    if (!normal.isNullOrBlank()) return normal

    return runCatching {
        reader.decodeWithState(BinaryBitmap(HybridBinarizer(source.invert()))).text
    }.getOrNull().also {
        reader.reset()
    }
}
