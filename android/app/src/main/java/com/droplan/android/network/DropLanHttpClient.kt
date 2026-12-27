package com.droplan.android.network

import com.droplan.android.data.ChunkStatusResponse
import com.droplan.android.data.FilesListResponse
import com.droplan.android.data.MessageDto
import com.droplan.android.data.MessagesListResponse
import com.droplan.android.data.PairStatusRequest
import com.droplan.android.data.PairStatusResponse
import com.droplan.android.data.PairSubmitRequest
import com.droplan.android.data.PairSubmitResponse
import com.droplan.android.data.PendingPushesResponse
import com.droplan.android.data.SendMessageRequest
import com.droplan.android.data.SendMessageResponse
import com.droplan.android.data.ServerInfoResponse
import com.droplan.android.data.ServerStatusResponse
import com.droplan.android.data.UploadCompleteRequest
import com.droplan.android.data.UploadResponse
import com.droplan.android.data.UploadedFileSummary
import com.droplan.android.security.FilenameSanitizer
import com.droplan.android.security.SpkiPinningTls
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.TimeUnit
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okio.BufferedSink

sealed interface ApiResult<out T> {
    data class Success<T>(val value: T) : ApiResult<T>
    /** Returned strictly when a validly pinned TLS response yields HTTP 401. */
    data class Unauthorized(val code: Int, val message: String? = null) : ApiResult<Nothing>
    data class HttpError(
        val code: Int,
        val message: String,
        val errorCode: String? = null,
        val retryAfterSec: Int? = null
    ) : ApiResult<Nothing>
    data class PinOrTlsMismatch(val cause: Throwable) : ApiResult<Nothing>
    data class NetworkFailure(val cause: Throwable) : ApiResult<Nothing>
}

@Serializable
private data class ServerErrorBody(
    val error: String? = null,
    val code: String? = null,
    val retryAfter: Int? = null
)

@Serializable
private data class ChunkPostOk(
    val ok: Boolean = false,
    val receivedBytes: Long? = null
)

interface UploadChunkSource {
    val size: Long
    fun openStreamAt(offset: Long): InputStream
}

class DropLanHttpClient(
    val host: String,
    val port: Int,
    val fingerprintBase64Url: String,
    connectTimeoutSec: Long = 8L,
    readTimeoutSec: Long = 60L,
    writeTimeoutSec: Long = 60L
) {
    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
        explicitNulls = false
    }

    val okHttpClient: OkHttpClient = SpkiPinningTls.buildPinnedOkHttpClient(
        expectedHost = host,
        pinnedFpBase64Url = fingerprintBase64Url,
        followRedirects = false
    ).newBuilder()
        .connectTimeout(connectTimeoutSec, TimeUnit.SECONDS)
        .readTimeout(readTimeoutSec, TimeUnit.SECONDS)
        .writeTimeout(writeTimeoutSec, TimeUnit.SECONDS)
        .retryOnConnectionFailure(false)
        .build()

    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()
    private val octetStreamType = "application/octet-stream".toMediaType()

    private fun urlFor(path: String): String {
        val formattedHost = if (host.contains(':') && !host.startsWith("[")) "[$host]" else host
        val cleanPath = if (path.startsWith('/')) path else "/$path"
        return "https://$formattedHost:$port$cleanPath"
    }

    suspend fun getHealth(): ApiResult<Boolean> = withContext(Dispatchers.IO) {
        val request = Request.Builder()
            .url(urlFor("/api/health"))
            .get()
            .build()
        execute(request) { response ->
            response.isSuccessful
        }
    }

    suspend fun submitPairing(
        token: String,
        installId: String,
        deviceName: String
    ): ApiResult<PairSubmitResponse> = withContext(Dispatchers.IO) {
        val payload = json.encodeToString(
            PairSubmitRequest.serializer(),
            PairSubmitRequest(token = token, installId = installId, deviceName = deviceName)
        )
        val request = Request.Builder()
            .url(urlFor("/api/pair"))
            .post(payload.toRequestBody(jsonMediaType))
            .build()
        executeJson(request, PairSubmitResponse.serializer())
    }

    suspend fun pollPairingStatus(pollToken: String): ApiResult<PairStatusResponse> =
        withContext(Dispatchers.IO) {
            val payload = json.encodeToString(
                PairStatusRequest.serializer(),
                PairStatusRequest(pollToken = pollToken)
            )
            val request = Request.Builder()
                .url(urlFor("/api/pair/status"))
                .post(payload.toRequestBody(jsonMediaType))
                .build()
            executeJson(request, PairStatusResponse.serializer())
        }

    suspend fun getStatus(deviceToken: String): ApiResult<ServerStatusResponse> =
        withContext(Dispatchers.IO) {
            val request = Request.Builder()
                .url(urlFor("/api/status"))
                .header("Authorization", "Bearer $deviceToken")
                .get()
                .build()
            executeJson(request, ServerStatusResponse.serializer())
        }

    suspend fun getInfo(deviceToken: String): ApiResult<ServerInfoResponse> =
        withContext(Dispatchers.IO) {
            val request = Request.Builder()
                .url(urlFor("/api/info"))
                .header("Authorization", "Bearer $deviceToken")
                .get()
                .build()
            executeJson(request, ServerInfoResponse.serializer())
        }

    suspend fun getFiles(deviceToken: String): ApiResult<FilesListResponse> =
        withContext(Dispatchers.IO) {
            val request = Request.Builder()
                .url(urlFor("/api/files"))
                .header("Authorization", "Bearer $deviceToken")
                .get()
                .build()
            executeJson(request, FilesListResponse.serializer())
        }

    suspend fun getPendingPushes(deviceToken: String): ApiResult<PendingPushesResponse> =
        withContext(Dispatchers.IO) {
            val request = Request.Builder()
                .url(urlFor("/api/push/pending"))
                .header("Authorization", "Bearer $deviceToken")
                .get()
                .build()
            executeJson(request, PendingPushesResponse.serializer())
        }

    suspend fun getMessages(deviceToken: String): ApiResult<MessagesListResponse> =
        withContext(Dispatchers.IO) {
            val request = Request.Builder()
                .url(urlFor("/api/messages"))
                .header("Authorization", "Bearer $deviceToken")
                .get()
                .build()
            executeJson(request, MessagesListResponse.serializer())
        }

    suspend fun sendMessage(
        deviceToken: String,
        id: String,
        text: String
    ): ApiResult<MessageDto> = withContext(Dispatchers.IO) {
        val payload = json.encodeToString(
            SendMessageRequest.serializer(),
            SendMessageRequest(id = id, text = text)
        )
        val request = Request.Builder()
            .url(urlFor("/api/messages"))
            .header("Authorization", "Bearer $deviceToken")
            .post(payload.toRequestBody(jsonMediaType))
            .build()
        when (val result = executeJson(request, SendMessageResponse.serializer())) {
            is ApiResult.Success -> ApiResult.Success(result.value.message)
            is ApiResult.Unauthorized -> result
            is ApiResult.HttpError -> result
            is ApiResult.PinOrTlsMismatch -> result
            is ApiResult.NetworkFailure -> result
        }
    }

    suspend fun probeChunkStatus(
        deviceToken: String,
        uploadId: String
    ): ApiResult<ChunkStatusResponse> = withContext(Dispatchers.IO) {
        val request = Request.Builder()
            .url(urlFor("/api/upload/chunk/$uploadId"))
            .header("Authorization", "Bearer $deviceToken")
            .get()
            .build()
        executeJson(request, ChunkStatusResponse.serializer())
    }

    suspend fun cancelChunkUpload(deviceToken: String, uploadId: String): ApiResult<Boolean> =
        withContext(Dispatchers.IO) {
            val request = Request.Builder()
                .url(urlFor("/api/upload/chunk/$uploadId"))
                .header("Authorization", "Bearer $deviceToken")
                .delete()
                .build()
            execute(request) { it.isSuccessful || it.code == 404 }
        }

    suspend fun uploadFileChunked(
        deviceToken: String,
        uploadId: String,
        rawFileName: String,
        source: UploadChunkSource,
        probeExisting: Boolean,
        onCallCreated: (Call) -> Unit = {},
        onProgress: (sentBytes: Long, totalBytes: Long) -> Unit = { _, _ -> }
    ): ApiResult<UploadedFileSummary> = withContext(Dispatchers.IO) {
        val totalSize = source.size
        val encodedName = FilenameSanitizer.encodeUriComponent(
            FilenameSanitizer.sanitizeFileName(rawFileName, "upload")
        )

        var offset = 0L
        if (probeExisting) {
            when (val status = probeChunkStatus(deviceToken, uploadId)) {
                is ApiResult.Success -> {
                    if (status.value.completed && status.value.uploaded != null) {
                        onProgress(totalSize, totalSize)
                        return@withContext ApiResult.Success(status.value.uploaded)
                    }
                    if (totalSize > 0L && status.value.exists && status.value.receivedBytes in 0L..totalSize) {
                        offset = status.value.receivedBytes
                        onProgress(offset, totalSize)
                    }
                }
                is ApiResult.Unauthorized -> return@withContext status
                is ApiResult.PinOrTlsMismatch -> return@withContext status
                is ApiResult.NetworkFailure -> return@withContext status
                is ApiResult.HttpError -> offset = 0L
            }
        }

        if (totalSize == 0L) {
            val res = postSingleChunk(
                deviceToken = deviceToken,
                uploadId = uploadId,
                encodedName = encodedName,
                totalSize = 0L,
                offset = 0L,
                chunkLength = 0L,
                source = source,
                onCallCreated = onCallCreated,
                onProgress = onProgress
            )
            if (res !is ApiResult.Success) {
                @Suppress("UNCHECKED_CAST")
                return@withContext res as ApiResult<UploadedFileSummary>
            }
        } else {
            while (offset < totalSize) {
                val chunkLen = minOf(DEFAULT_CHUNK_BYTES, totalSize - offset)
                val res = postSingleChunk(
                    deviceToken = deviceToken,
                    uploadId = uploadId,
                    encodedName = encodedName,
                    totalSize = totalSize,
                    offset = offset,
                    chunkLength = chunkLen,
                    source = source,
                    onCallCreated = onCallCreated,
                    onProgress = onProgress
                )
                when (res) {
                    is ApiResult.Success -> {
                        offset = maxOf(offset + chunkLen, res.value)
                        onProgress(offset, totalSize)
                    }
                    is ApiResult.HttpError -> {
                        // Server tells us expectedOffset on 409 mismatch; handle conservatively
                        if (res.errorCode == "SESSION_NOT_FOUND") {
                            return@withContext res
                        }
                        return@withContext res
                    }
                    is ApiResult.Unauthorized -> return@withContext res
                    is ApiResult.PinOrTlsMismatch -> return@withContext res
                    is ApiResult.NetworkFailure -> return@withContext res
                }
            }
        }

        completeChunkUpload(deviceToken, uploadId)
    }

    private fun postSingleChunk(
        deviceToken: String,
        uploadId: String,
        encodedName: String,
        totalSize: Long,
        offset: Long,
        chunkLength: Long,
        source: UploadChunkSource,
        onCallCreated: (Call) -> Unit,
        onProgress: (sentBytes: Long, totalBytes: Long) -> Unit
    ): ApiResult<Long> {
        val body = object : RequestBody() {
            override fun contentType() = octetStreamType
            override fun contentLength(): Long = chunkLength

            override fun writeTo(sink: BufferedSink) {
                if (chunkLength == 0L) return
                source.openStreamAt(offset).use { input ->
                    val buffer = ByteArray(STREAM_BUFFER_SIZE)
                    var remaining = chunkLength
                    var sentInChunk = 0L
                    while (remaining > 0L) {
                        val toRead = minOf(buffer.size.toLong(), remaining).toInt()
                        val read = input.read(buffer, 0, toRead)
                        if (read < 0) {
                            throw IOException("Unexpected EOF while reading upload chunk at offset $offset")
                        }
                        sink.write(buffer, 0, read)
                        remaining -= read
                        sentInChunk += read
                        onProgress(offset + sentInChunk, totalSize)
                    }
                }
            }
        }

        val request = Request.Builder()
            .url(urlFor("/api/upload/chunk"))
            .header("Authorization", "Bearer $deviceToken")
            .header("x-upload-id", uploadId)
            .header("x-file-name", encodedName)
            .header("x-file-size", totalSize.toString())
            .header("x-chunk-offset", offset.toString())
            .post(body)
            .build()

        val call = okHttpClient.newCall(request)
        onCallCreated(call)
        return executeCall(call) { response ->
            val raw = response.body.string()
            val parsed = runCatching { json.decodeFromString(ChunkPostOk.serializer(), raw) }.getOrNull()
            parsed?.receivedBytes ?: (offset + chunkLength)
        }
    }

    private fun completeChunkUpload(
        deviceToken: String,
        uploadId: String
    ): ApiResult<UploadedFileSummary> {
        val payload = json.encodeToString(
            UploadCompleteRequest.serializer(),
            UploadCompleteRequest(uploadId = uploadId)
        )
        val request = Request.Builder()
            .url(urlFor("/api/upload/complete"))
            .header("Authorization", "Bearer $deviceToken")
            .post(payload.toRequestBody(jsonMediaType))
            .build()
        return when (val result = executeJson(request, UploadResponse.serializer())) {
            is ApiResult.Success -> {
                val item = result.value.uploaded.firstOrNull()
                if (item != null) {
                    ApiResult.Success(item)
                } else {
                    ApiResult.HttpError(500, "Server returned empty upload summary")
                }
            }
            is ApiResult.Unauthorized -> result
            is ApiResult.HttpError -> result
            is ApiResult.PinOrTlsMismatch -> result
            is ApiResult.NetworkFailure -> result
        }
    }

    suspend fun downloadToStream(
        deviceToken: String,
        relativePath: String,
        output: OutputStream,
        expectedSize: Long = -1L,
        onProgress: (downloadedBytes: Long, totalBytes: Long) -> Unit = { _, _ -> }
    ): ApiResult<Long> = withContext(Dispatchers.IO) {
        if (!relativePath.startsWith('/')) {
            return@withContext ApiResult.HttpError(400, "Invalid relative download path")
        }
        val request = Request.Builder()
            .url(urlFor(relativePath))
            .header("Authorization", "Bearer $deviceToken")
            .get()
            .build()
        execute(request) { response ->
            val contentLen = response.body.contentLength().takeIf { it > 0L } ?: expectedSize
            var total = 0L
            val buffer = ByteArray(STREAM_BUFFER_SIZE)
            response.body.byteStream().use { input ->
                while (true) {
                    val read = input.read(buffer)
                    if (read < 0) break
                    output.write(buffer, 0, read)
                    total += read
                    if (contentLen > 0L) {
                        onProgress(total, contentLen)
                    }
                }
            }
            output.flush()
            total
        }
    }

    private fun <T> executeJson(
        request: Request,
        serializer: kotlinx.serialization.KSerializer<T>
    ): ApiResult<T> {
        return execute(request) { response ->
            val bodyStr = response.body.string()
            json.decodeFromString(serializer, bodyStr)
        }
    }

    private fun <T> execute(request: Request, decode: (Response) -> T): ApiResult<T> {
        return executeCall(okHttpClient.newCall(request), decode)
    }

    private fun <T> executeCall(call: Call, decode: (Response) -> T): ApiResult<T> {
        return try {
            call.execute().use { response ->
                if (response.isSuccessful) {
                    ApiResult.Success(decode(response))
                } else {
                    val bodyStr = runCatching { response.body.string() }.getOrNull().orEmpty()
                    val parsed = runCatching {
                        if (bodyStr.isNotBlank()) json.decodeFromString(ServerErrorBody.serializer(), bodyStr) else null
                    }.getOrNull()
                    val retryAfter = response.header("Retry-After")?.toIntOrNull() ?: parsed?.retryAfter
                    if (response.code == 401) {
                        ApiResult.Unauthorized(response.code, parsed?.error)
                    } else {
                        ApiResult.HttpError(
                            code = response.code,
                            message = parsed?.error ?: "HTTP ${response.code}",
                            errorCode = parsed?.code,
                            retryAfterSec = retryAfter
                        )
                    }
                }
            }
        } catch (ce: CancellationException) {
            throw ce
        } catch (se: SerializationException) {
            ApiResult.HttpError(500, "Malformed server response: ${se.message}")
        } catch (t: Throwable) {
            if (SpkiPinningTls.isPinOrTlsRejection(t)) {
                ApiResult.PinOrTlsMismatch(t)
            } else {
                ApiResult.NetworkFailure(t)
            }
        }
    }

    companion object {
        /** 8 MiB chunk size stays safely under server MAX_CHUNK_BYTES (16 MiB). */
        const val DEFAULT_CHUNK_BYTES = 8 * 1024 * 1024L
        private const val STREAM_BUFFER_SIZE = 64 * 1024
    }
}
