package com.droplan.android.security

import java.text.Normalizer

/**
 * Filename sanitization and UTF-8 URI encoding helpers mirroring `packages/types/src/safety.ts`.
 * Ensures saved downloads cannot traverse directories, inject bidi/control spoofing characters,
 * or exceed 255 UTF-8 bytes, and ensures `x-file-name` matches JS `decodeURIComponent`.
 */
object FilenameSanitizer {
    const val MAX_FILENAME_BYTES = 255

    private val BIDI_AND_CONTROL_RE = Regex("[\\u0000-\\u001F\\u007F\\u202A-\\u202E\\u2066-\\u2069]")

    fun sanitizeFileName(raw: String?, fallback: String = "download"): String {
        val nfc = Normalizer.normalize(raw.orEmpty(), Normalizer.Form.NFC)
        val noCtrl = BIDI_AND_CONTROL_RE.replace(nfc, "")
        val replacedSeparators = noCtrl.replace('/', '_').replace('\\', '_')
        val trimmed = replacedSeparators.trim { it == '.' || it == ' ' }

        val candidate = if (trimmed.isEmpty() || trimmed == "." || trimmed == "..") {
            fallback
        } else {
            trimmed
        }
        return truncateUtf8PreservingExtension(candidate, MAX_FILENAME_BYTES)
    }

    /**
     * Percent-encode UTF-8 bytes matching JS `encodeURIComponent` / server `decodeURIComponent`
     * (space encoded as `%20`, never `+`).
     */
    fun encodeUriComponent(value: String): String {
        val bytes = value.toByteArray(Charsets.UTF_8)
        val sb = StringBuilder(bytes.size * 2)
        for (b in bytes) {
            val code = b.toInt() and 0xFF
            val ch = code.toChar()
            val isUnescaped = (code in 'a'.code..'z'.code) ||
                (code in 'A'.code..'Z'.code) ||
                (code in '0'.code..'9'.code) ||
                ch == '-' || ch == '_' || ch == '.' || ch == '!' ||
                ch == '~' || ch == '*' || ch == '\'' || ch == '(' || ch == ')'
            if (isUnescaped) {
                sb.append(ch)
            } else {
                sb.append('%')
                val hex = code.toString(16).uppercase()
                if (hex.length < 2) sb.append('0')
                sb.append(hex)
            }
        }
        return sb.toString()
    }

    private fun truncateUtf8PreservingExtension(name: String, maxBytes: Int): String {
        if (name.toByteArray(Charsets.UTF_8).size <= maxBytes) return name

        val lastDot = name.lastIndexOf('.')
        val ext = if (lastDot > 0 && lastDot < name.length - 1) name.substring(lastDot) else ""
        val extBytes = ext.toByteArray(Charsets.UTF_8).size

        return if (ext.isNotEmpty() && extBytes <= 32 && extBytes < maxBytes) {
            val stemMax = maxBytes - extBytes
            val stem = truncateUtf8ByCodePoints(name.substring(0, lastDot), stemMax)
            val combined = stem + ext
            if (combined.toByteArray(Charsets.UTF_8).size <= maxBytes) combined
            else truncateUtf8ByCodePoints(name, maxBytes)
        } else {
            truncateUtf8ByCodePoints(name, maxBytes)
        }
    }

    private fun truncateUtf8ByCodePoints(text: String, maxBytes: Int): String {
        val sb = StringBuilder()
        var used = 0
        var idx = 0
        while (idx < text.length) {
            val cp = text.codePointAt(idx)
            val chars = Character.toChars(cp)
            val str = String(chars)
            val bytes = str.toByteArray(Charsets.UTF_8).size
            if (used + bytes > maxBytes) break
            sb.append(str)
            used += bytes
            idx += chars.size
        }
        return sb.toString()
    }
}
