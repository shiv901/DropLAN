package com.droplan.android.data

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.core.content.IntentCompat

data class ParsedSharePayload(
    val uris: List<Uri> = emptyList(),
    val text: String? = null
) {
    val isEmpty: Boolean
        get() = uris.isEmpty() && text.isNullOrBlank()

    fun describe(): String {
        val fileCount = uris.size
        val hasText = !text.isNullOrBlank()
        val fileLabel = when (fileCount) {
            0 -> null
            1 -> "1 file"
            else -> "$fileCount files"
        }
        return when {
            fileLabel != null && hasText -> "$fileLabel and text"
            fileLabel != null -> fileLabel
            hasText -> "Text"
            else -> "Transfer"
        }
    }
}

internal data class PureShareResult(
    val allowedUriStrings: List<String> = emptyList(),
    val text: String? = null
) {
    val isEmpty: Boolean
        get() = allowedUriStrings.isEmpty() && text.isNullOrBlank()

    fun describe(): String {
        val fileCount = allowedUriStrings.size
        val hasText = !text.isNullOrBlank()
        val fileLabel = when (fileCount) {
            0 -> null
            1 -> "1 file"
            else -> "$fileCount files"
        }
        return when {
            fileLabel != null && hasText -> "$fileLabel and text"
            fileLabel != null -> fileLabel
            hasText -> "Text"
            else -> "Transfer"
        }
    }
}

object ShareIntentParser {
    private const val ALLOWED_STREAM_SCHEME = "content"
    const val ACTION_SEND = Intent.ACTION_SEND
    const val ACTION_SEND_MULTIPLE = Intent.ACTION_SEND_MULTIPLE
    const val MAX_SHARED_TEXT_CHARS = 32_768

    fun isAllowedStreamScheme(scheme: String?): Boolean {
        if (scheme == null) return false
        return scheme.equals(ALLOWED_STREAM_SCHEME, ignoreCase = true)
    }

    fun isAllowedStreamUri(uri: Uri?): Boolean = isAllowedStreamScheme(uri?.scheme)

    internal fun isAllowedRawStreamUri(raw: String?): Boolean {
        val trimmed = raw?.trim() ?: return false
        val colonIdx = trimmed.indexOf(':')
        if (colonIdx <= 0) return false
        val scheme = trimmed.substring(0, colonIdx)
        return isAllowedStreamScheme(scheme)
    }

    internal fun parseRaw(
        action: String?,
        streamUris: List<String>,
        extraText: String?,
        clipUris: List<String> = emptyList(),
        clipTexts: List<String> = emptyList()
    ): PureShareResult {
        if (action != ACTION_SEND && action != ACTION_SEND_MULTIPLE) {
            return PureShareResult()
        }

        val collected = LinkedHashSet<String>()
        for (raw in streamUris) {
            if (isAllowedRawStreamUri(raw)) {
                collected.add(raw.trim())
            }
        }
        for (raw in clipUris) {
            if (isAllowedRawStreamUri(raw)) {
                collected.add(raw.trim())
            }
        }

        val trimmedExtra = extraText?.trim()?.takeIf { it.isNotEmpty() }
        val clipFallback = clipTexts.asSequence()
            .map { it.trim() }
            .firstOrNull { it.isNotEmpty() }

        val resolvedText = when {
            trimmedExtra != null -> trimmedExtra.take(MAX_SHARED_TEXT_CHARS)
            collected.isEmpty() && clipFallback != null -> clipFallback.take(MAX_SHARED_TEXT_CHARS)
            else -> null
        }

        return PureShareResult(
            allowedUriStrings = collected.toList(),
            text = resolvedText
        )
    }

    fun parse(intent: Intent?): ParsedSharePayload {
        if (intent == null) return ParsedSharePayload()
        val action = intent.action ?: return ParsedSharePayload()
        if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) {
            return ParsedSharePayload()
        }

        val uriByRaw = LinkedHashMap<String, Uri>()
        val streamStrings = mutableListOf<String>()
        if (action == Intent.ACTION_SEND) {
            val single = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
            if (single != null) {
                val str = single.toString()
                streamStrings.add(str)
                uriByRaw[str] = single
            }
        } else {
            val multiple = IntentCompat.getParcelableArrayListExtra(
                intent,
                Intent.EXTRA_STREAM,
                Uri::class.java
            )
            if (multiple != null) {
                for (uri in multiple) {
                    val str = uri.toString()
                    streamStrings.add(str)
                    uriByRaw[str] = uri
                }
            }
        }

        val clipStrings = mutableListOf<String>()
        val clipTexts = mutableListOf<String>()
        val clip = intent.clipData
        if (clip != null) {
            for (i in 0 until clip.itemCount) {
                val item = clip.getItemAt(i)
                val itemUri = item.uri
                if (itemUri != null) {
                    val str = itemUri.toString()
                    clipStrings.add(str)
                    uriByRaw.putIfAbsent(str, itemUri)
                }
                val itemText = item.text?.toString()
                if (!itemText.isNullOrBlank()) {
                    clipTexts.add(itemText)
                }
            }
        }

        val pure = parseRaw(
            action = action,
            streamUris = streamStrings,
            extraText = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString(),
            clipUris = clipStrings,
            clipTexts = clipTexts
        )

        val validUris = pure.allowedUriStrings.mapNotNull { uriByRaw[it] }.filter { isAllowedStreamUri(it) }
        return ParsedSharePayload(
            uris = validUris,
            text = pure.text
        )
    }

    fun consumeShareExtras(intent: Intent?) {
        if (intent == null) return
        val action = intent.action
        if (action == Intent.ACTION_SEND || action == Intent.ACTION_SEND_MULTIPLE) {
            intent.action = Intent.ACTION_MAIN
            intent.removeExtra(Intent.EXTRA_STREAM)
            intent.removeExtra(Intent.EXTRA_TEXT)
            intent.replaceExtras(Bundle())
            intent.clipData = null
        }
    }
}
