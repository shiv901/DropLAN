package com.droplan.android.data

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import com.droplan.android.security.FilenameSanitizer
import java.io.IOException
import java.io.OutputStream

object DownloadsSaver {
    private const val RELATIVE_SUBDIR = "DropLAN"

    fun <T> saveToDownloads(
        context: Context,
        rawFileName: String,
        mimeType: String = "application/octet-stream",
        writer: (OutputStream) -> T
    ): Pair<Uri, T> {
        val safeName = FilenameSanitizer.sanitizeFileName(rawFileName, "download")
        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, safeName)
            put(MediaStore.Downloads.MIME_TYPE, mimeType.ifBlank { "application/octet-stream" })
            put(
                MediaStore.Downloads.RELATIVE_PATH,
                "${Environment.DIRECTORY_DOWNLOADS}/$RELATIVE_SUBDIR"
            )
            put(MediaStore.Downloads.IS_PENDING, 1)
        }

        val itemUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            ?: throw IOException("Could not create MediaStore Downloads entry")

        try {
            val result = resolver.openOutputStream(itemUri, "w")?.use { out ->
                writer(out)
            } ?: throw IOException("Could not open Downloads output stream")

            val commit = ContentValues().apply {
                put(MediaStore.Downloads.IS_PENDING, 0)
            }
            resolver.update(itemUri, commit, null, null)
            return itemUri to result
        } catch (t: Throwable) {
            runCatching { resolver.delete(itemUri, null, null) }
            throw t
        }
    }
}
