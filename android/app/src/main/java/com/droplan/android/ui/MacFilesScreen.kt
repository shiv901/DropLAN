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
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.droplan.android.data.DropLanUiState
import com.droplan.android.data.RemoteFileDto
import com.droplan.android.ui.theme.DropLanColors

@Composable
fun MacFilesScreen(
    uiState: DropLanUiState,
    onRefresh: () -> Unit,
    onSaveFile: (RemoteFileDto) -> Unit,
    onOpenSavedFile: (String) -> Unit
) {
    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = "Files in DropLAN folder",
                style = MaterialTheme.typography.bodyMedium,
                color = DropLanColors.TextSecondary
            )
            OutlinedButton(
                onClick = onRefresh,
                enabled = !uiState.macFilesLoading
            ) {
                Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(4.dp))
                Text("Refresh")
            }
        }

        if (!uiState.macFilesError.isNullOrBlank()) {
            Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) {
                BannerAlertCard(
                    title = "Could not load Mac files",
                    body = uiState.macFilesError,
                    isError = false,
                    actionLabel = "Retry now",
                    onAction = onRefresh
                )
            }
        }

        if (uiState.macFilesLoading && uiState.macFiles.isEmpty()) {
            Column(
                modifier = Modifier.fillMaxSize(),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                CircularProgressIndicator(color = DropLanColors.Purple)
            }
        } else if (uiState.macFiles.isEmpty()) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(32.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Text(
                    text = "No files in Mac DropLAN folder",
                    style = MaterialTheme.typography.titleMedium,
                    color = DropLanColors.TextPrimary
                )
            }
        } else {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                items(uiState.macFiles, key = { it.id }) { file ->
                    val isSaving = file.id in uiState.savingMacFileIds
                    val isSaved = "file:${file.id}" in uiState.savedDownloadUris
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        color = DropLanColors.Surface,
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(1.dp, DropLanColors.Border)
                    ) {
                        Row(
                            modifier = Modifier.padding(12.dp),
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
                                    text = file.name,
                                    style = MaterialTheme.typography.bodyLarge,
                                    color = DropLanColors.TextPrimary,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis
                                )
                                Text(
                                    text = formatByteSize(file.size),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = DropLanColors.TextSecondary
                                )
                            }
                            if (isSaving) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(22.dp),
                                    strokeWidth = 2.dp,
                                    color = DropLanColors.Purple
                                )
                            } else if (isSaved) {
                                OutlinedButton(onClick = { onOpenSavedFile("file:${file.id}") }) {
                                    Text("Open")
                                }
                            } else {
                                Button(
                                    onClick = { onSaveFile(file) },
                                    colors = ButtonDefaults.buttonColors(containerColor = DropLanColors.Purple)
                                ) {
                                    Icon(Icons.Default.Download, contentDescription = null, modifier = Modifier.size(16.dp))
                                    Spacer(Modifier.width(4.dp))
                                    Text("Save")
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
