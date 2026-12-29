package com.droplan.android.network

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PairUriParserTest {
    private val validFp = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    private val validToken = "tok1234567890abcdef"
    private val validServerId = "server-uuid-1234"

    @Test
    fun parsesValidPairingUri() {
        val raw =
            "droplan://pair?host=192.168.1.10&port=3443&fp=$validFp&token=$validToken&name=My%20Mac&sid=$validServerId"
        val parsed = PairUriParser.parse(raw).getOrThrow()
        assertEquals("192.168.1.10", parsed.host)
        assertEquals(3443, parsed.port)
        assertEquals(validFp, parsed.fingerprintBase64Url)
        assertEquals(validToken, parsed.token)
        assertEquals("My Mac", parsed.macName)
        assertEquals(validServerId, parsed.serverId)
    }

    @Test
    fun trimsWhitespaceAndRejectsNonPairingSchemes() {
        assertTrue(PairUriParser.parse("https://192.168.1.10:3000/?c=123456").isFailure)
        assertTrue(PairUriParser.parse("droplan://other?host=192.168.1.1&port=3443&fp=$validFp&token=$validToken").isFailure)
    }

    @Test
    fun rejectsMalformedFingerprintLengthOrInvalidChars() {
        val badLength = "droplan://pair?host=192.168.1.10&port=3443&fp=abc&token=$validToken"
        assertTrue(PairUriParser.parse(badLength).isFailure)

        val paddedWithPlus = "droplan://pair?host=192.168.1.10&port=3443&fp=${"A".repeat(42)}+&token=$validToken"
        assertTrue(PairUriParser.parse(paddedWithPlus).isFailure)
    }

    @Test
    fun rejectsOutOfRangePortsAndMissingFields() {
        assertTrue(
            PairUriParser.parse("droplan://pair?host=192.168.1.10&port=0&fp=$validFp&token=$validToken")
                .isFailure
        )
        assertTrue(
            PairUriParser.parse("droplan://pair?host=192.168.1.10&port=70000&fp=$validFp&token=$validToken")
                .isFailure
        )
        assertTrue(
            PairUriParser.parse("droplan://pair?host=&port=3443&fp=$validFp&token=$validToken")
                .isFailure
        )
        assertTrue(
            PairUriParser.parse("droplan://pair?host=192.168.1.10&port=3443&fp=$validFp")
                .isFailure
        )
    }

    @Test
    fun classifiesBrowserQrWrongQrAndInvalidPairingQr() {
        val valid =
            "droplan://pair?host=192.168.1.10&port=3443&fp=$validFp&token=$validToken&name=Mac&sid=$validServerId"
        assertTrue(PairUriParser.classify(valid) is QrScanClassification.Valid)

        assertTrue(
            PairUriParser.classify("http://192.168.1.5:3000/?q=abc123token")
                is QrScanClassification.BrowserQr
        )
        assertTrue(
            PairUriParser.classify("http://192.168.1.5:3000/")
                is QrScanClassification.BrowserQr
        )
        assertTrue(
            PairUriParser.classify("http://devbox.local:3000/?c=9141")
                is QrScanClassification.BrowserQr
        )
        assertTrue(
            PairUriParser.classify("droplan://pair?host=192.168.1.5&port=3443")
                is QrScanClassification.InvalidPairing
        )
        assertTrue(
            PairUriParser.classify("WIFI:T:WPA;S:Home;P:secret;;")
                is QrScanClassification.WrongQr
        )
        assertTrue(
            PairUriParser.classify("https://example.com/menu")
                is QrScanClassification.WrongQr
        )
    }
}
