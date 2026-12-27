package com.droplan.android.security

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.droplan.android.data.StoredPairing
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

interface AeadCipher {
    fun encrypt(plaintext: ByteArray): ByteArray
    fun decrypt(ciphertextWithIv: ByteArray): ByteArray
}

/**
 * Hardware-backed AndroidKeyStore AES-256-GCM cipher.
 * Key never leaves Keystore; files live under `context.noBackupFilesDir`.
 */
class AndroidKeystoreAeadCipher(
    private val keyAlias: String = "droplan_pairing_aes_v1"
) : AeadCipher {
    private val gcmTagBits = 128
    private val ivBytes = 12

    private fun getOrCreateKey(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = ks.getKey(keyAlias, null) as? SecretKey
        if (existing != null) return existing

        val generator = KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES,
            "AndroidKeyStore"
        )
        val spec = KeyGenParameterSpec.Builder(
            keyAlias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setUserAuthenticationRequired(false)
            .setRandomizedEncryptionRequired(true)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    override fun encrypt(plaintext: ByteArray): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val iv = cipher.iv
        require(iv.size == ivBytes) { "Unexpected GCM IV length: ${iv.size}" }
        val encrypted = cipher.doFinal(plaintext)
        return ByteArray(iv.size + encrypted.size).also { out ->
            System.arraycopy(iv, 0, out, 0, iv.size)
            System.arraycopy(encrypted, 0, out, iv.size, encrypted.size)
        }
    }

    override fun decrypt(ciphertextWithIv: ByteArray): ByteArray {
        require(ciphertextWithIv.size > ivBytes + 16) { "Ciphertext truncated" }
        val iv = ciphertextWithIv.copyOfRange(0, ivBytes)
        val payload = ciphertextWithIv.copyOfRange(ivBytes, ciphertextWithIv.size)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(gcmTagBits, iv))
        return cipher.doFinal(payload)
    }
}

enum class DisconnectOrigin(val storedValue: String) {
    NONE("none"),
    USER("user"),
    MAC("mac");

    companion object {
        fun fromStoredValue(raw: String?): DisconnectOrigin = when (raw?.trim()) {
            USER.storedValue -> USER
            MAC.storedValue -> MAC
            else -> NONE
        }
    }
}

/**
 * Encrypted local store for paired device token & stable `installId`, excluded from Android backups.
 */
class KeystoreTokenStore(
    private val noBackupDir: File,
    private val cipher: AeadCipher
) {
    constructor(context: Context) : this(
        context.noBackupFilesDir,
        AndroidKeystoreAeadCipher()
    )

    private val json = Json { ignoreUnknownKeys = true }
    private val pairingFile = File(noBackupDir, "pairing.enc")
    private val savedPairingsFile = File(noBackupDir, "saved_pairings.enc")
    private val installIdFile = File(noBackupDir, "install_id.txt")
    private val disconnectFile = File(noBackupDir, "disconnect_state.txt")
    private val lock = Any()

    fun getOrCreateInstallId(): String = synchronized(lock) {
        if (!noBackupDir.exists()) noBackupDir.mkdirs()
        if (installIdFile.exists()) {
            val existing = installIdFile.readText(Charsets.UTF_8).trim()
            if (existing.matches(Regex("^[A-Za-z0-9_-]{8,128}$"))) {
                return existing
            }
        }
        val fresh = UUID.randomUUID().toString()
        val tmp = File(noBackupDir, "install_id.txt.tmp")
        tmp.writeText("$fresh\n", Charsets.UTF_8)
        if (!tmp.renameTo(installIdFile)) {
            installIdFile.writeText("$fresh\n", Charsets.UTF_8)
            tmp.delete()
        }
        return fresh
    }

    fun loadPairing(): StoredPairing? = synchronized(lock) {
        if (!pairingFile.exists()) return null
        return try {
            val blob = pairingFile.readBytes()
            val plain = cipher.decrypt(blob).toString(Charsets.UTF_8)
            json.decodeFromString<StoredPairing>(plain)
        } catch (_: Exception) {
            null
        }
    }

    fun savePairing(pairing: StoredPairing) = synchronized(lock) {
        if (!noBackupDir.exists()) noBackupDir.mkdirs()
        writeEncryptedBlob(pairingFile, File(noBackupDir, "pairing.enc.tmp"), json.encodeToString(pairing))
        val updatedList = listOf(pairing) + loadSavedPairingsInternal().filterNot { it.serverId == pairing.serverId }
        writeEncryptedBlob(
            savedPairingsFile,
            File(noBackupDir, "saved_pairings.enc.tmp"),
            json.encodeToString(updatedList)
        )
    }

    fun loadSavedPairings(): List<StoredPairing> = synchronized(lock) {
        loadSavedPairingsInternal()
    }

    fun removeSavedPairing(serverId: String): List<StoredPairing> = synchronized(lock) {
        val next = loadSavedPairingsInternal().filterNot { it.serverId == serverId }
        if (next.isEmpty()) {
            if (savedPairingsFile.exists()) savedPairingsFile.delete()
            File(noBackupDir, "saved_pairings.enc.tmp").takeIf { it.exists() }?.delete()
        } else {
            if (!noBackupDir.exists()) noBackupDir.mkdirs()
            writeEncryptedBlob(
                savedPairingsFile,
                File(noBackupDir, "saved_pairings.enc.tmp"),
                json.encodeToString(next)
            )
        }
        val active = loadPairing()
        if (active?.serverId == serverId) {
            clearPairing()
        }
        next
    }

    private fun loadSavedPairingsInternal(): List<StoredPairing> {
        if (savedPairingsFile.exists()) {
            val decoded = try {
                val blob = savedPairingsFile.readBytes()
                val plain = cipher.decrypt(blob).toString(Charsets.UTF_8)
                json.decodeFromString<List<StoredPairing>>(plain)
            } catch (_: Exception) {
                emptyList()
            }
            if (decoded.isNotEmpty()) return decoded
        }
        return loadPairing()?.let { listOf(it) } ?: emptyList()
    }

    private fun writeEncryptedBlob(target: File, tmp: File, plainText: String) {
        val encrypted = cipher.encrypt(plainText.toByteArray(Charsets.UTF_8))
        tmp.writeBytes(encrypted)
        if (!tmp.renameTo(target)) {
            target.writeBytes(encrypted)
            tmp.delete()
        }
    }

    fun loadDisconnectOrigin(): DisconnectOrigin = synchronized(lock) {
        if (!disconnectFile.exists()) return DisconnectOrigin.NONE
        return runCatching {
            DisconnectOrigin.fromStoredValue(disconnectFile.readText(Charsets.UTF_8))
        }.getOrDefault(DisconnectOrigin.NONE)
    }

    fun saveDisconnectOrigin(origin: DisconnectOrigin) = synchronized(lock) {
        if (origin == DisconnectOrigin.NONE) {
            if (disconnectFile.exists()) disconnectFile.delete()
            return@synchronized
        }
        if (!noBackupDir.exists()) noBackupDir.mkdirs()
        val tmp = File(noBackupDir, "disconnect_state.txt.tmp")
        tmp.writeText("${origin.storedValue}\n", Charsets.UTF_8)
        if (!tmp.renameTo(disconnectFile)) {
            disconnectFile.writeText("${origin.storedValue}\n", Charsets.UTF_8)
            tmp.delete()
        }
    }

    fun clearPairing() = synchronized(lock) {
        if (pairingFile.exists()) pairingFile.delete()
        val tmp = File(noBackupDir, "pairing.enc.tmp")
        if (tmp.exists()) tmp.delete()
        if (disconnectFile.exists()) disconnectFile.delete()
        val discTmp = File(noBackupDir, "disconnect_state.txt.tmp")
        if (discTmp.exists()) discTmp.delete()
    }
}
