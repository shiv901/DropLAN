package com.droplan.android

import android.Manifest
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.rule.GrantPermissionRule
import org.junit.rules.RuleChain
import com.droplan.android.security.KeystoreTokenStore
import com.droplan.android.security.SpkiPinningTls
import java.security.MessageDigest
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@Serializable
private data class MintQrResponse(val uri: String, val token: String)

@Serializable
private data class UploadedFilesSnapshot(val files: List<UploadedFileEntry>)

@Serializable
private data class UploadedFileEntry(val name: String, val size: Long, val sha256: String)

@RunWith(AndroidJUnit4::class)
class DropLanE2ETest {
    private val composeRule = createAndroidComposeRule<MainActivity>()

    @get:Rule
    val ruleChain: RuleChain = run {
        val perms = buildList {
            add(Manifest.permission.CAMERA)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                add(Manifest.permission.POST_NOTIFICATIONS)
            }
            if (Build.VERSION.SDK_INT >= 37) {
                add("android.permission.ACCESS_LOCAL_NETWORK")
            }
        }.toTypedArray()
        RuleChain.outerRule(GrantPermissionRule.grant(*perms)).around(composeRule)
    }

    private val json = Json { ignoreUnknownKeys = true }
    private val createdMediaUris = mutableListOf<Uri>()

    private lateinit var host: String
    private var ctrlPort: Int = 0
    private lateinit var fingerprint: String
    private lateinit var ctrlSecret: String
    private lateinit var targetContext: Context

    @Before
    fun setupArgsAndPermissions() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        targetContext = instrumentation.targetContext
        val args = InstrumentationRegistry.getArguments()
        host = args.getString("droplanHost") ?: "10.0.2.2"
        ctrlPort = (args.getString("droplanCtrlPort") ?: "3499").toInt()
        fingerprint = args.getString("droplanFingerprint")
            ?: error("Missing instrumentation arg droplanFingerprint")
        ctrlSecret = args.getString("droplanCtrlSecret") ?: ""

        // Ensure clean state before test
        KeystoreTokenStore(targetContext).clearPairing()

        if (Build.VERSION.SDK_INT >= 37) {
            instrumentation.uiAutomation.grantRuntimePermission(
                targetContext.packageName,
                "android.permission.ACCESS_LOCAL_NETWORK"
            )
        }
        instrumentation.uiAutomation.grantRuntimePermission(
            targetContext.packageName,
            Manifest.permission.CAMERA
        )
    }

    @After
    fun cleanupTempMedia() {
        for (uri in createdMediaUris) {
            runCatching { targetContext.contentResolver.delete(uri, null, null) }
        }
        createdMediaUris.clear()
    }

    private val ctrlHttp by lazy {
        SpkiPinningTls.buildPinnedOkHttpClient(
            expectedHost = host,
            pinnedFpBase64Url = fingerprint,
            followRedirects = false
        )
    }

    private fun callCtrlPost(path: String, jsonBody: String = "{}"): String {
        val req = Request.Builder()
            .url("https://$host:$ctrlPort$path")
            .header("x-test-secret", ctrlSecret)
            .post(jsonBody.toRequestBody("application/json; charset=utf-8".toMediaType()))
            .build()
        ctrlHttp.newCall(req).execute().use { res ->
            check(res.isSuccessful) { "Ctrl POST $path failed: ${res.code} ${res.body.string()}" }
            return res.body.string()
        }
    }

    private fun callCtrlGet(path: String): String {
        val req = Request.Builder()
            .url("https://$host:$ctrlPort$path")
            .header("x-test-secret", ctrlSecret)
            .get()
            .build()
        ctrlHttp.newCall(req).execute().use { res ->
            check(res.isSuccessful) { "Ctrl GET $path failed: ${res.code} ${res.body.string()}" }
            return res.body.string()
        }
    }

    private fun waitUntilNodeExists(text: String, timeoutMs: Long = 15_000L) {
        composeRule.waitUntil(timeoutMs) {
            composeRule.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty()
        }
    }

    private fun createDownloadsTestFile(name: String, totalBytes: Int): Pair<Uri, String> {
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, name)
            put(MediaStore.Downloads.MIME_TYPE, "application/octet-stream")
            put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
            put(MediaStore.Downloads.IS_PENDING, 1)
        }
        val uri = targetContext.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            ?: error("Could not insert temp MediaStore test file")
        createdMediaUris.add(uri)

        val md = MessageDigest.getInstance("SHA-256")
        val block = ByteArray(64 * 1024) { idx -> ((idx * 31 + 7) and 0xFF).toByte() }
        targetContext.contentResolver.openOutputStream(uri, "w")!!.use { out ->
            var remaining = totalBytes
            while (remaining > 0) {
                val writeLen = minOf(block.size, remaining)
                out.write(block, 0, writeLen)
                md.update(block, 0, writeLen)
                remaining -= writeLen
            }
            out.flush()
        }
        val done = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
        targetContext.contentResolver.update(uri, done, null, null)
        val shaHex = md.digest().joinToString("") { "%02x".format(it) }
        return uri to shaHex
    }

    @Test
    fun fullPairingTransfersWrongPinAndForgetFlow() {
        try {
            runFullE2eFlow()
        } catch (t: Throwable) {
            android.util.Log.e("DropLanE2E", "Test body failed", t)
            throw t
        }
    }

    private fun runFullE2eFlow() {
        // 1. Cold launch with 0 saved Macs lands on Home (no camera scanner auto-open)
        waitUntilNodeExists("Send between this phone and your Mac")
        waitUntilNodeExists("Before you connect")
        waitUntilNodeExists("What you can do")
        composeRule.onNodeWithText("About DropLAN").performScrollTo().assertIsDisplayed()

        // Tap Add a Mac -> opens Scanner
        composeRule.onNodeWithText("Add a Mac").performScrollTo().performClick()
        waitUntilNodeExists("Scan the Android app code")
        waitUntilNodeExists("Paste pairing link")

        // 1b. Pasting Browser QR shows clear Android app direction
        composeRule.onNodeWithText("Paste pairing link").performClick()
        composeRule.onNodeWithText("droplan://pair?...").performTextInput("http://192.168.1.5:3000/?q=browser1234567890")
        composeRule.onNodeWithText("Continue").performClick()
        waitUntilNodeExists("That's the browser code. Choose Android app on your Mac.")
        composeRule.onNodeWithText("Cancel").performClick()

        // 2. Wrong SPKI fingerprint: Paste confirmation displays Mac name/address, fails TLS cleanly
        val wrongFp = "B".repeat(43)
        val mintedBad = json.decodeFromString(MintQrResponse.serializer(), callCtrlPost("/test/mint-qr"))
        val badUri = mintedBad.uri.replace(fingerprint, wrongFp)

        composeRule.onNodeWithText("Paste pairing link").performClick()
        composeRule.onNodeWithText("droplan://pair?...").performTextInput(badUri)
        composeRule.onNodeWithText("Continue").performClick()
        waitUntilNodeExists("Pair with Test Mac?")
        waitUntilNodeExists("127.0.0.1:")
        composeRule.onNodeWithText("Pair").performClick()

        waitUntilNodeExists("Could not pair")
        assertNull(KeystoreTokenStore(targetContext).loadPairing())
        composeRule.onNodeWithText("Scan again").performClick()

        // 3. Real QR pairing -> Confirm -> Waiting -> Approved by host
        val mintedGood = json.decodeFromString(MintQrResponse.serializer(), callCtrlPost("/test/mint-qr"))
        waitUntilNodeExists("Paste pairing link")
        composeRule.onNodeWithText("Paste pairing link").performClick()
        composeRule.onNodeWithText("droplan://pair?...").performTextInput(mintedGood.uri)
        composeRule.onNodeWithText("Continue").performClick()
        waitUntilNodeExists("Pair with Test Mac?")
        composeRule.onNodeWithText("Pair").performClick()

        waitUntilNodeExists("Approve on ")
        callCtrlPost("/test/approve-latest")

        waitUntilNodeExists("Connected")
        assertNotNull(KeystoreTokenStore(targetContext).loadPairing())

        // 4. Activity recreate preserves encrypted Keystore pairing & stays connected
        composeRule.activityRule.scenario.recreate()
        waitUntilNodeExists("Connected")

        // 5. Upload non-ASCII & emoji filename matching server decodeURIComponent rules
        val emojiName = "résumé 🎉 test.txt"
        val (emojiUri, emojiSha) = createDownloadsTestFile(emojiName, 2048)
        val repo = (targetContext.applicationContext as DropLanApp).repository
        composeRule.runOnIdle {
            repo.sendFiles(listOf(emojiUri))
        }
        waitUntilNodeExists(emojiName)
        composeRule.waitUntil(15_000L) {
            val snap = json.decodeFromString(UploadedFilesSnapshot.serializer(), callCtrlGet("/test/uploaded-files"))
            snap.files.any { it.name == emojiName && it.size == 2048L && it.sha256 == emojiSha }
        }

        // 6. Upload 17 MiB chunked file (> 16 MiB server threshold)
        val bigName = "android-17mb.bin"
        val bigBytes = 17 * 1024 * 1024
        val (bigUri, bigSha) = createDownloadsTestFile(bigName, bigBytes)
        composeRule.runOnIdle {
            repo.sendFiles(listOf(bigUri))
        }
        waitUntilNodeExists(bigName)
        composeRule.waitUntil(60_000L) {
            val snap = json.decodeFromString(UploadedFilesSnapshot.serializer(), callCtrlGet("/test/uploaded-files"))
            snap.files.any { it.name == bigName && it.size == bigBytes.toLong() && it.sha256 == bigSha }
        }

        // 7. Disconnect during active transfer shows confirmation dialog; Cancel keeps upload going, then Cancel upload
        val cancelName = "slow-cancel-17mb.bin"
        val (cancelUri, _) = createDownloadsTestFile(cancelName, bigBytes)
        composeRule.runOnIdle {
            repo.sendFiles(listOf(cancelUri))
        }
        composeRule.waitUntil(10_000L) {
            composeRule.onAllNodesWithContentDescription("Cancel").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithContentDescription("Disconnect").performClick()
        waitUntilNodeExists("Disconnect during transfer?")
        composeRule.onNodeWithText("Cancel").performClick()

        composeRule.onNodeWithContentDescription("Cancel").performClick()
        waitUntilNodeExists("Cancelled")

        // 8. Bidirectional text exchange
        val sentText = "From Android 🧪"
        composeRule.onNodeWithText("Paste a link or text for Mac").performTextInput(sentText)
        runCatching { Espresso.closeSoftKeyboard() }
        composeRule.waitForIdle()
        composeRule.onNodeWithContentDescription("Send").performClick()
        waitUntilNodeExists(sentText)
        composeRule.waitUntil(10_000L) {
            callCtrlGet("/test/messages").contains(sentText)
        }

        val incomingText = "From Mac 👋"
        callCtrlPost("/test/send-text", """{"text":"$incomingText"}""")
        waitUntilNodeExists(incomingText)

        // 9. Receive Mac Send-to-Phone push offer and Save to Downloads/DropLAN
        val pushName = "from-mac-offer.txt"
        callCtrlPost("/test/push-file", """{"name":"$pushName","content":"hello from mac push"}""")
        waitUntilNodeExists(pushName)
        composeRule.onNodeWithText("Save").performScrollTo().performClick()
        waitUntilNodeExists("Saved to Downloads/DropLAN")

        // 10. Mac files tab shows uploaded files; system Back switches back to Transfers first
        composeRule.onNodeWithText("Mac files").performClick()
        waitUntilNodeExists(emojiName)
        composeRule.activityRule.scenario.onActivity { act ->
            act.onBackPressedDispatcher.onBackPressed()
        }
        waitUntilNodeExists("Photos")
        composeRule.onNodeWithText("Mac files").performClick()
        waitUntilNodeExists(emojiName)

        // 10a. Verify AndroidManifest resolves ACTION_SEND & ACTION_SEND_MULTIPLE to MainActivity
        val pm = targetContext.packageManager
        val sendResolve = pm.queryIntentActivities(
            Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                `package` = targetContext.packageName
            },
            PackageManager.MATCH_DEFAULT_ONLY
        )
        assertTrue(sendResolve.any { it.activityInfo.name == MainActivity::class.java.name })
        val multiResolve = pm.queryIntentActivities(
            Intent(Intent.ACTION_SEND_MULTIPLE).apply {
                type = "*/*"
                `package` = targetContext.packageName
            },
            PackageManager.MATCH_DEFAULT_ONLY
        )
        assertTrue(multiResolve.any { it.activityInfo.name == MainActivity::class.java.name })

        // 10b. Share Sheet ACTION_SEND text while on Mac files switches to Transfers and sends to Mac
        val sharedSheetText = "https://droplan.local/shared-from-sheet"
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        composeRule.activityRule.scenario.onActivity { act ->
            val sendTextIntent = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_TEXT, sharedSheetText)
            }
            instrumentation.callActivityOnNewIntent(act, sendTextIntent)
            assertEquals(Intent.ACTION_MAIN, sendTextIntent.action)
        }
        waitUntilNodeExists(sharedSheetText)
        composeRule.waitUntil(10_000L) {
            callCtrlGet("/test/messages").contains(sharedSheetText)
        }

        // 10c. Share Sheet ACTION_SEND_MULTIPLE uploads content:// files & rejects file:// URIs
        val (shareA, shareASha) = createDownloadsTestFile("sheet-a.txt", 512)
        val (shareB, shareBSha) = createDownloadsTestFile("sheet-b.txt", 768)
        val badFileUri = Uri.parse("file:///data/local/tmp/blocked.txt")
        composeRule.activityRule.scenario.onActivity { act ->
            val sendMultiIntent = Intent(Intent.ACTION_SEND_MULTIPLE).apply {
                type = "*/*"
                putParcelableArrayListExtra(
                    Intent.EXTRA_STREAM,
                    arrayListOf(badFileUri, shareA, shareB)
                )
            }
            instrumentation.callActivityOnNewIntent(act, sendMultiIntent)
            assertEquals(Intent.ACTION_MAIN, sendMultiIntent.action)
        }
        waitUntilNodeExists("sheet-a.txt")
        waitUntilNodeExists("sheet-b.txt")
        composeRule.waitUntil(15_000L) {
            val snap = json.decodeFromString(UploadedFilesSnapshot.serializer(), callCtrlGet("/test/uploaded-files"))
            snap.files.any { it.name == "sheet-a.txt" && it.sha256 == shareASha } &&
                snap.files.any { it.name == "sheet-b.txt" && it.sha256 == shareBSha } &&
                snap.files.none { it.name == "blocked.txt" }
        }

        // 10d. Idle Disconnect skips prompt and goes straight to Saved Macs Home
        composeRule.onNodeWithContentDescription("Disconnect").performClick()
        waitUntilNodeExists("Send between this phone and your Mac")
        waitUntilNodeExists("Reconnect")
        assertNotNull(KeystoreTokenStore(targetContext).loadPairing())

        // 11. Recreate preserves saved Mac on Home; test ⋮ -> Forget confirmation (Cancel) & queued Share Sheet
        composeRule.activityRule.scenario.recreate()
        waitUntilNodeExists("Send between this phone and your Mac")

        composeRule.onNodeWithContentDescription("More actions for Test Mac").performClick()
        waitUntilNodeExists("Forget")
        composeRule.onNodeWithText("Forget").performClick()
        waitUntilNodeExists("Forget Test Mac?")
        composeRule.onNodeWithText("Cancel").performClick()

        val queuedShareText = "Queued while disconnected"
        composeRule.activityRule.scenario.onActivity { act ->
            val queuedIntent = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_TEXT, queuedShareText)
            }
            instrumentation.callActivityOnNewIntent(act, queuedIntent)
        }
        waitUntilNodeExists("Ready to send to Mac")

        composeRule.onNodeWithText("Reconnect").performClick()
        waitUntilNodeExists("Connected")
        waitUntilNodeExists(queuedShareText)
        composeRule.waitUntil(10_000L) {
            callCtrlGet("/test/messages").contains(queuedShareText)
        }

        // 12. Forget from Mac revokes Bearer token, clears stored pairing & returns to Home ("Add a Mac")
        callCtrlPost("/test/forget-all")
        waitUntilNodeExists("Pairing removed")
        composeRule.onNodeWithText("Add a Mac").assertIsDisplayed()
        assertNull(KeystoreTokenStore(targetContext).loadPairing())
    }
}
