package com.droplan.android.security

import com.droplan.android.data.StoredPairing
import java.io.File
import java.nio.file.Files
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class KeystoreTokenStoreTest {
    private val tempDir = Files.createTempDirectory("droplan-token-test").toFile()

    @After
    fun tearDown() {
        tempDir.deleteRecursively()
    }

    private val xorCipher = object : AeadCipher {
        override fun encrypt(plaintext: ByteArray): ByteArray {
            val out = ByteArray(plaintext.size + 4)
            "TEST".toByteArray().copyInto(out, 0)
            for (i in plaintext.indices) {
                out[i + 4] = (plaintext[i].toInt() xor 0x5A).toByte()
            }
            return out
        }

        override fun decrypt(ciphertextWithIv: ByteArray): ByteArray {
            require(ciphertextWithIv.size >= 4 && ciphertextWithIv.copyOfRange(0, 4).decodeToString() == "TEST")
            val out = ByteArray(ciphertextWithIv.size - 4)
            for (i in out.indices) {
                out[i] = (ciphertextWithIv[i + 4].toInt() xor 0x5A).toByte()
            }
            return out
        }
    }

    @Test
    fun installIdIsStableAndValid() {
        val store = KeystoreTokenStore(tempDir, xorCipher)
        val id1 = store.getOrCreateInstallId()
        val id2 = store.getOrCreateInstallId()
        assertEquals(id1, id2)
        assertNotEquals("", id1)
        assertTrueMatchesInstallRegex(id1)
    }

    private fun assertTrueMatchesInstallRegex(id: String) {
        assert(id.matches(Regex("^[a-zA-Z0-9_-]{8,128}$")))
    }

    @Test
    fun savesLoadsClearsAndHandlesCorruptBlobSafely() {
        val store = KeystoreTokenStore(tempDir, xorCipher)
        assertNull(store.loadPairing())

        val pairing = StoredPairing(
            host = "192.168.1.5",
            port = 3443,
            fingerprintBase64Url = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
            serverId = "srv-1",
            macName = "MacBook Pro",
            deviceId = "dev-123",
            deviceToken = "secret-bearer-token"
        )
        store.savePairing(pairing)

        val blobFile = File(tempDir, "pairing.enc")
        assert(blobFile.exists())
        // Must not contain raw secret token in plaintext on disk
        assertFalse(blobFile.readText(Charsets.ISO_8859_1).contains("secret-bearer-token"))

        val loaded = store.loadPairing()
        assertNotNull(loaded)
        assertEquals(pairing, loaded)

        store.clearPairing()
        assertNull(store.loadPairing())

        blobFile.writeText("corrupt-data")
        assertNull(store.loadPairing())
    }
}
