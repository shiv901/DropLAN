package com.droplan.android.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.AttachFile
import androidx.compose.material.icons.filled.ContentPaste
import androidx.compose.material.icons.filled.PhotoLibrary
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.droplan.android.data.ConnectionState
import com.droplan.android.data.DropLanUiState
import com.droplan.android.data.TimelineEntry
import com.droplan.android.ui.theme.DropLanColors

@Composable
fun TransfersScreen(
    uiState: DropLanUiState,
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
    onRetryNow: () -> Unit
) {
    var draftText by rememberSaveable { mutableStateOf("") }
    val entries = uiState.timeline

    Column(modifier = Modifier.fillMaxSize()) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            if (!uiState.pinMismatchWarning.isNullOrBlank()) {
                BannerAlertCard(
                    title = "Security check blocked connection",
                    body = uiState.pinMismatchWarning,
                    isError = true
                )
            } else if (uiState.connectionState == ConnectionState.RECONNECTING ||
                uiState.connectionState == ConnectionState.UNREACHABLE
            ) {
                BannerAlertCard(
                    title = "Can't reach ${uiState.macName}",
                    body = "Uploads pause until the Mac is back on the same Wi-Fi.",
                    isError = false,
                    actionLabel = "Retry now",
                    onAction = onRetryNow
                )
            }

            Surface(
                modifier = Modifier.fillMaxWidth(),
                color = DropLanColors.Surface,
                shape = RoundedCornerShape(14.dp),
                border = BorderStroke(1.dp, DropLanColors.Border)
            ) {
                Column(
                    modifier = Modifier.padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Button(
                            onClick = onPickPhotos,
                            modifier = Modifier.weight(1f),
                            colors = ButtonDefaults.buttonColors(containerColor = DropLanColors.Purple)
                        ) {
                            Icon(Icons.Default.PhotoLibrary, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text("Photos")
                        }
                        OutlinedButton(
                            onClick = onPickFiles,
                            modifier = Modifier.weight(1f)
                        ) {
                            Icon(Icons.Default.AttachFile, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text("Files")
                        }
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        OutlinedTextField(
                            value = draftText,
                            onValueChange = { draftText = it },
                            placeholder = { Text("Paste a link or text for Mac") },
                            maxLines = 3,
                            modifier = Modifier.weight(1f),
                            colors = OutlinedTextFieldDefaults.colors(
                                focusedBorderColor = DropLanColors.Purple,
                                unfocusedBorderColor = DropLanColors.Border,
                                focusedTextColor = DropLanColors.TextPrimary,
                                unfocusedTextColor = DropLanColors.TextPrimary
                            )
                        )
                        OutlinedButton(
                            onClick = {
                                val pasted = onPasteFromClipboard()?.trim()
                                if (!pasted.isNullOrEmpty()) {
                                    draftText = if (draftText.isEmpty()) pasted else "$draftText $pasted"
                                }
                            },
                            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 10.dp)
                        ) {
                            Icon(Icons.Default.ContentPaste, contentDescription = "Paste", modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(4.dp))
                            Text("Paste")
                        }
                        IconButton(
                            onClick = {
                                val toSend = draftText.trim()
                                if (toSend.isNotEmpty()) {
                                    draftText = ""
                                    onSendText(toSend)
                                }
                            },
                            enabled = draftText.isNotBlank()
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Filled.Send,
                                contentDescription = "Send",
                                tint = if (draftText.isNotBlank()) DropLanColors.Purple else DropLanColors.TextMuted
                            )
                        }
                    }
                }
            }
        }

        if (entries.isEmpty()) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(32.dp),
                verticalArrangement = Arrangement.Center,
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
        } else {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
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
    }
}
