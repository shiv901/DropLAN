package com.droplan.android.security

import java.net.URLDecoder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FilenameSanitizerTest {
    @Test
    fun stripsPathTraversalAndControlAndBidiChars() {
        val evil = "../../evil\u202Egpj.exe\u0000"
        val clean = FilenameSanitizer.sanitizeFileName(evil, "fallback")
        assertFalse(clean.contains("/"))
        assertFalse(clean.contains("\\"))
        assertFalse(clean.contains("\u202E"))
        assertFalse(clean.contains("\u0000"))
        assertEquals("_.._evilgpj.exe", clean)
    }

    @Test
    fun rejectsReservedDotNamesAndTrailingDotsSpaces() {
        assertEquals("fallback", FilenameSanitizer.sanitizeFileName("..", "fallback"))
        assertEquals("fallback", FilenameSanitizer.sanitizeFileName(".", "fallback"))
        assertEquals("fallback", FilenameSanitizer.sanitizeFileName("   ", "fallback"))
        assertEquals("notes.txt", FilenameSanitizer.sanitizeFileName("notes.txt.  ", "fallback"))
    }

    @Test
    fun preservesNonAsciiAndEmojiWhileTruncatingAtUtf8255ByteBoundary() {
        val unicodeName = "résumé 🎉 café test.pdf"
        assertEquals(unicodeName, FilenameSanitizer.sanitizeFileName(unicodeName, "fallback"))

        val longEmoji = "🎉".repeat(80) + ".png"
        val truncated = FilenameSanitizer.sanitizeFileName(longEmoji, "fallback")
        assertTrue(truncated.toByteArray(Charsets.UTF_8).size <= 255)
        assertTrue(truncated.endsWith(".png"))
    }

    @Test
    fun encodeUriComponentEncodesSpacesAsPercent20AndDecodesViaNodeRules() {
        val original = "résumé 🎉 (100% done).txt"
        val encoded = FilenameSanitizer.encodeUriComponent(original)
        assertFalse(encoded.contains("+"))
        assertTrue(encoded.contains("%20"))
        assertEquals(original, URLDecoder.decode(encoded, "UTF-8"))
    }
}
