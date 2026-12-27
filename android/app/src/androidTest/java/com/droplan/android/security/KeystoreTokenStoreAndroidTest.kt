package com.droplan.android.security

import android.content.pm.ApplicationInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.droplan.android.data.StoredPairing
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class KeystoreTokenStoreAndroidTest {
    @Test
    fun androidKeystoreEncryptsTokenInNoBackupFilesDirAndDisablesBackup() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val appFlags = context.applicationInfo.flags
        assertEquals(0, appFlags and ApplicationInfo.FLAG_ALLOW_BACKUP)

        val store = KeystoreTokenStore(context)
        store.clearPairing()
        assertNull(store.loadPairing())

        val pairing = StoredPairing(
            host = "10.0.2.2",
            port = 3443,
            fingerprintBase64Url = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
            serverId = "server-e2e-1",
            macName = "Test Mac",
            deviceId = "android-dev-1",
            deviceToken = "super-secret-device-token-123456"
        )
        store.savePairing(pairing)

        val blobFile = File(context.noBackupFilesDir, "pairing.enc")
        assert(blobFile.exists())
        assertFalse(blobFile.readText(Charsets.ISO_8859_1).contains("super-secret-device-token"))

        val reloaded = KeystoreTokenStore(context).loadPairing()
        assertNotNull(reloaded)
        assertEquals(pairing, reloaded)

        store.clearPairing()
        assertNull(store.loadPairing())
    }
}
