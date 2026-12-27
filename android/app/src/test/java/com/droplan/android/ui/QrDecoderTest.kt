package com.droplan.android.ui

import com.google.zxing.BarcodeFormat
import com.google.zxing.DecodeHintType
import com.google.zxing.MultiFormatReader
import com.google.zxing.qrcode.QRCodeWriter
import org.junit.Assert.assertEquals
import org.junit.Test

class QrDecoderTest {
    private val sampleUri =
        "droplan://pair?host=192.168.1.5&port=3443&fp=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&token=tok1234567890abcdef&name=Studio%20Mac&sid=srv-uuid-1234"

    private fun newReader() = MultiFormatReader().apply {
        setHints(
            mapOf(
                DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
                DecodeHintType.TRY_HARDER to true,
                DecodeHintType.ALSO_INVERTED to true
            )
        )
    }

    private fun renderYPlane(
        size: Int,
        rowStride: Int,
        inverted: Boolean
    ): ByteArray {
        val matrix = QRCodeWriter().encode(sampleUri, BarcodeFormat.QR_CODE, size, size)
        // Last row in Android YUV_420_888 intentionally omits trailing stride padding
        val buf = ByteArray((size - 1) * rowStride + size)
        for (y in 0 until size) {
            val rowBase = y * rowStride
            for (x in 0 until size) {
                val isModule = matrix.get(x, y)
                val luma = if (inverted) {
                    if (isModule) 245.toByte() else 20.toByte()
                } else {
                    if (isModule) 15.toByte() else 245.toByte()
                }
                buf[rowBase + x] = luma
            }
        }
        return buf
    }

    @Test
    fun decodesStandardAndInvertedQrWithPaddedRowStride() {
        val width = 320
        val paddedStride = 384

        val normalY = renderYPlane(width, paddedStride, inverted = false)
        assertEquals(sampleUri, decodeQrFromYPlane(newReader(), normalY, width, width, paddedStride))

        val invertedY = renderYPlane(width, paddedStride, inverted = true)
        assertEquals(sampleUri, decodeQrFromYPlane(newReader(), invertedY, width, width, paddedStride))
    }
}
