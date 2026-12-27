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

    @Test
    fun persistsDisconnectOriginAndClearsWhenUnpaired() {
        val store = KeystoreTokenStore(tempDir, xorCipher)
        assertEquals(DisconnectOrigin.NONE, store.loadDisconnectOrigin())

        store.saveDisconnectOrigin(DisconnectOrigin.MAC)
        assertEquals(DisconnectOrigin.MAC, KeystoreTokenStore(tempDir, xorCipher).loadDisconnectOrigin())

        store.saveDisconnectOrigin(DisconnectOrigin.USER)
        assertEquals(DisconnectOrigin.USER, KeystoreTokenStore(tempDir, xorCipher).loadDisconnectOrigin())

        store.clearPairing()
        assertEquals(DisconnectOrigin.NONE, store.loadDisconnectOrigin())
    }

    @Test
    fun tracksMultipleSavedMacsDeduplicatesByServerIdAndRemovesCleanly() {
        val store = KeystoreTokenStore(tempDir, xorCipher)
        val mac1 = StoredPairing("192.168.1.5", 3443, "fp1", "srv-1", "Home Mac", "dev-1", "tok-1")
        val mac2 = StoredPairing("10.0.0.8", 3443, "fp2", "srv-2", "Office Mac", "dev-2", "tok-2")
        val mac1Updated = mac1.copy(host = "192.168.1.9", deviceToken = "tok-1-new")

        store.savePairing(mac1)
        store.savePairing(mac2)
        store.savePairing(mac1Updated)

        val saved = store.loadSavedPairings()
        assertEquals(listOf(mac1Updated, mac2), saved)

        val remaining = store.removeSavedPairing("srv-1")
        assertEquals(listOf(mac2), remaining)
        assertNull(store.loadPairing())
    }
}
