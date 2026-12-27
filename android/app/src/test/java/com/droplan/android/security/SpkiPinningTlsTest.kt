package com.droplan.android.security

import java.net.InetAddress
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.Request
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class SpkiPinningTlsTest {
    @Test
    fun acceptsMatchingSpkiPinWithoutSanOnIpHostAndComputesExpectedFingerprint() {
        val heldCert = HeldCertificate.Builder()
            .ecdsa256()
            .commonName("DropLAN")
            .build()
        val expectedFp = SpkiPinningTls.computeSpkiSha256Base64Url(heldCert.certificate)
        val serverCerts = HandshakeCertificates.Builder()
            .heldCertificate(heldCert)
            .build()

        MockWebServer().use { server ->
            server.useHttps(serverCerts.sslSocketFactory())
            server.enqueue(MockResponse(code = 200, body = "{\"status\":\"ok\"}"))
            server.start()

            val client = SpkiPinningTls.buildPinnedOkHttpClient(
                expectedHost = server.hostName,
                pinnedFpBase64Url = expectedFp,
                followRedirects = false
            )
            val response = client.newCall(
                Request.Builder().url("https://${server.hostName}:${server.port}/api/health").get().build()
            ).execute()

            response.use {
                assertEquals(200, it.code)
            }
        }
    }

    @Test
    fun rejectsWrongSpkiFingerprintEvenWhenValidCertPresented() {
        val serverCert = HeldCertificate.Builder()
            .ecdsa256()
            .commonName("DropLAN")
            .addSubjectAlternativeName("127.0.0.1")
            .build()
        val otherCert = HeldCertificate.Builder()
            .ecdsa256()
            .commonName("Other")
            .build()
        val wrongFp = SpkiPinningTls.computeSpkiSha256Base64Url(otherCert.certificate)

        val serverCerts = HandshakeCertificates.Builder()
            .heldCertificate(serverCert)
            .build()

        MockWebServer().use { server ->
            server.useHttps(serverCerts.sslSocketFactory())
            server.enqueue(MockResponse(code = 200, body = "ok"))
            server.start(InetAddress.getByName("127.0.0.1"), 0)

            val client = SpkiPinningTls.buildPinnedOkHttpClient(
                expectedHost = "127.0.0.1",
                pinnedFpBase64Url = wrongFp,
                followRedirects = false
            )
            try {
                client.newCall(
                    Request.Builder().url("https://127.0.0.1:${server.port}/api/health").get().build()
                ).execute()
                fail("Expected TLS pinning failure for mismatched SPKI")
            } catch (t: Throwable) {
                assertTrue("Expected isPinOrTlsRejection=true, got $t", SpkiPinningTls.isPinOrTlsRejection(t))
            }
        }
    }

    @Test
    fun rejectsCleartextHttpAndMalformedPins() {
        val client = SpkiPinningTls.buildPinnedOkHttpClient(
            expectedHost = "127.0.0.1",
            pinnedFpBase64Url = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
        )
        assertEquals(1, client.connectionSpecs.size)
        assertTrue(client.connectionSpecs.all { it.isTls })

        assertNull(SpkiPinningTls.decodePinnedSha256Base64Url("not-valid-32-bytes"))
        val badClient = runCatching { SpkiPinningTls.buildPinnedOkHttpClient("127.0.0.1", "not-valid-32-bytes") }
        assertTrue(badClient.isFailure)
    }
}
