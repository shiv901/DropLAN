package com.droplan.android.security

import okhttp3.ConnectionSpec
import okhttp3.OkHttpClient
import java.security.MessageDigest
import java.security.cert.Certificate
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.Base64
import java.util.concurrent.TimeUnit
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLPeerUnverifiedException
import javax.net.ssl.SSLSession
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.X509TrustManager

/**
 * SPKI SHA-256 pinning TLS factory for HTTPS and Socket.IO WSS.
 * Self-signed Mac LAN certs omit IP SANs (because DHCP changes IPs), so validation
 * checks X.509 validity + constant-time SubjectPublicKeyInfo SHA-256 pin + expected host.
 * Cleartext fallback or trust-all is never allowed.
 */
object SpkiPinningTls {
    private val BASE64URL_PIN_RE = Regex("^[A-Za-z0-9_-]{43}$")

    fun decodePinnedSha256Base64Url(pin: String): ByteArray? {
        if (!BASE64URL_PIN_RE.matches(pin)) return null
        return try {
            val decoded = Base64.getUrlDecoder().decode(pin)
            if (decoded.size == 32) decoded else null
        } catch (_: IllegalArgumentException) {
            null
        }
    }

    fun computeSpkiSha256Bytes(cert: Certificate): ByteArray {
        val spkiDer = cert.publicKey?.encoded
            ?: throw CertificateException("Certificate missing public key SPKI")
        if (spkiDer.isEmpty()) {
            throw CertificateException("Certificate SPKI is empty")
        }
        return MessageDigest.getInstance("SHA-256").digest(spkiDer)
    }

    fun computeSpkiSha256Base64Url(cert: Certificate): String {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(computeSpkiSha256Bytes(cert))
    }

    fun buildPinnedOkHttpClient(
        expectedHost: String,
        pinnedFpBase64Url: String,
        followRedirects: Boolean = false
    ): OkHttpClient {
        val trustManager = SpkiPinningTrustManager(pinnedFpBase64Url)
        val sslContext = SSLContext.getInstance("TLS")
        sslContext.init(null, arrayOf(trustManager), null)
        val socketFactory: SSLSocketFactory = sslContext.socketFactory
        val hostnameVerifier = PinnedHostnameVerifier(trustManager, expectedHost)

        return OkHttpClient.Builder()
            .connectionSpecs(listOf(ConnectionSpec.MODERN_TLS))
            .sslSocketFactory(socketFactory, trustManager)
            .hostnameVerifier(hostnameVerifier)
            .followRedirects(followRedirects)
            .followSslRedirects(followRedirects)
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .writeTimeout(60, TimeUnit.SECONDS)
            .pingInterval(20, TimeUnit.SECONDS)
            .build()
    }

    /** Classify exceptions caused by SPKI mismatch or TLS certificate verification rejection. */
    fun isPinOrTlsRejection(throwable: Throwable?): Boolean {
        var cur: Throwable? = throwable
        var depth = 0
        while (cur != null && depth < 12) {
            if (cur is CertificateException || cur is SSLPeerUnverifiedException) {
                return true
            }
            val msg = cur.message.orEmpty()
            if (msg.contains("SPKI", ignoreCase = true) ||
                msg.contains("Trust anchor", ignoreCase = true)
            ) {
                return true
            }
            cur = cur.cause
            depth++
        }
        return false
    }
}

class SpkiPinningTrustManager(
    pinnedFpBase64Url: String
) : X509TrustManager {
    private val expectedDigest: ByteArray = SpkiPinningTls.decodePinnedSha256Base64Url(pinnedFpBase64Url)
        ?: throw IllegalArgumentException("Invalid base64url SHA-256 SPKI pin")

    override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
        throw CertificateException("Client authentication is not supported")
    }

    override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
        if (chain.isNullOrEmpty()) {
            throw CertificateException("Server presented empty certificate chain")
        }
        val leaf = chain[0]
        verifyLeafCertificate(leaf)
    }

    fun verifyLeafCertificate(cert: Certificate) {
        if (cert !is X509Certificate) {
            throw CertificateException("Expected X509Certificate")
        }
        cert.checkValidity()
        val actualDigest = SpkiPinningTls.computeSpkiSha256Bytes(cert)
        if (!MessageDigest.isEqual(actualDigest, expectedDigest)) {
            throw CertificateException("Server SPKI pin mismatch")
        }
    }

    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
}

class PinnedHostnameVerifier(
    private val trustManager: SpkiPinningTrustManager,
    private val expectedHost: String
) : HostnameVerifier {
    override fun verify(hostname: String?, session: SSLSession?): Boolean {
        if (hostname.isNullOrBlank() || session == null) return false
        if (!hostname.equals(expectedHost, ignoreCase = true)) return false
        val certs = try {
            session.peerCertificates
        } catch (_: Exception) {
            return false
        }
        if (certs.isEmpty()) return false
        return try {
            trustManager.verifyLeafCertificate(certs[0])
            true
        } catch (_: Exception) {
            false
        }
    }
}
