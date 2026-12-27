package com.droplan.android.network

import com.droplan.android.data.PairUriData
import com.droplan.android.security.SpkiPinningTls
import java.net.URI
import java.net.URLDecoder

/**
 * Strict parser for DropLAN Android pairing QR payloads:
 * `droplan://pair?host=<lanIp>&port=<httpsPort>&fp=<base64url>&token=<token>&name=<hostname>&sid=<serverId>`
 */
object PairUriParser {
    private val TOKEN_RE = Regex("^[A-Za-z0-9_-]{16,256}$")
    private val SERVER_ID_RE = Regex("^[A-Za-z0-9-]{8,64}$")

    fun parse(raw: String): Result<PairUriData> {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return Result.failure(IllegalArgumentException("Empty QR payload"))

        val uri = try {
            URI(trimmed)
        } catch (err: Exception) {
            return Result.failure(IllegalArgumentException("Invalid pairing QR URI", err))
        }

        if (!uri.scheme.equals("droplan", ignoreCase = true) ||
            !uri.host.equals("pair", ignoreCase = true)
        ) {
            return Result.failure(IllegalArgumentException("Not a DropLAN pairing QR code"))
        }

        val query = uri.rawQuery
            ?: return Result.failure(IllegalArgumentException("Missing pairing parameters"))

        val params = parseQueryParams(query)
        val host = params["host"]?.trim().orEmpty()
        if (host.isEmpty() || host.contains('/') || host.contains('@') || host.any { it.isWhitespace() }) {
            return Result.failure(IllegalArgumentException("Invalid Mac host in pairing QR"))
        }

        val port = params["port"]?.toIntOrNull()
        if (port == null || port !in 1..65535) {
            return Result.failure(IllegalArgumentException("Invalid port in pairing QR"))
        }

        val fp = params["fp"]?.trim().orEmpty()
        if (SpkiPinningTls.decodePinnedSha256Base64Url(fp) == null) {
            return Result.failure(IllegalArgumentException("Invalid security key pin in pairing QR"))
        }

        val token = params["token"]?.trim().orEmpty()
        if (!TOKEN_RE.matches(token)) {
            return Result.failure(IllegalArgumentException("Invalid pairing token in QR"))
        }

        val sid = params["sid"]?.trim().orEmpty()
        if (!SERVER_ID_RE.matches(sid)) {
            return Result.failure(IllegalArgumentException("Invalid server ID in pairing QR"))
        }

        val macName = params["name"]?.trim()?.takeIf { it.isNotEmpty() }?.take(80) ?: "Mac"

        return Result.success(
            PairUriData(
                host = host,
                port = port,
                fingerprintBase64Url = fp,
                token = token,
                macName = macName,
                serverId = sid
            )
        )
    }

    private fun parseQueryParams(rawQuery: String): Map<String, String> {
        val out = LinkedHashMap<String, String>()
        for (pair in rawQuery.split('&')) {
            if (pair.isEmpty()) continue
            val eq = pair.indexOf('=')
            val key = decodeStrict(if (eq >= 0) pair.substring(0, eq) else pair)
            val value = if (eq >= 0) decodeStrict(pair.substring(eq + 1)) else ""
            if (key.isNotEmpty()) {
                out[key] = value
            }
        }
        return out
    }

    private fun decodeStrict(component: String): String {
        return try {
            URLDecoder.decode(component.replace("+", "%2B"), "UTF-8")
        } catch (_: Exception) {
            component
        }
    }
}
