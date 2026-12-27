package com.droplan.android.network

import android.util.Log
import com.droplan.android.data.MessageDto
import com.droplan.android.data.PushOfferDto
import com.droplan.android.data.RemoteFileDto
import com.droplan.android.security.SpkiPinningTls
import io.socket.client.IO
import io.socket.client.Socket
import java.net.URI
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.OkHttpClient
import org.json.JSONObject

sealed interface SocketEvent {
    data object Connected : SocketEvent
    data class Disconnected(val reason: String) : SocketEvent
    data class ConnectError(val message: String, val isPinOrTlsMismatch: Boolean) : SocketEvent
    data class FilePush(val offer: PushOfferDto) : SocketEvent
    data class PushStatus(val token: String, val status: String) : SocketEvent
    data class MessageReceived(val message: MessageDto) : SocketEvent
    data object MessagesCleared : SocketEvent
    data class FileReceived(val file: RemoteFileDto) : SocketEvent
    data class FileDeleted(val fileId: String) : SocketEvent
    data class SessionExpired(val reason: String?) : SocketEvent
}

@Serializable
private data class PushStatusDto(
    val token: String = "",
    val status: String = ""
)

@Serializable
private data class FileDeletedDto(
    val id: String = ""
)

@Serializable
private data class SessionExpiredDto(
    val reason: String? = null
)

class DropLanSocketClient {
    private val json = Json {
        ignoreUnknownKeys = true
        explicitNulls = false
    }

    private val _events = MutableSharedFlow<SocketEvent>(
        replay = 0,
        extraBufferCapacity = 128,
        onBufferOverflow = BufferOverflow.DROP_OLDEST
    )
    val events: SharedFlow<SocketEvent> = _events.asSharedFlow()

    @Volatile
    private var socket: Socket? = null

    fun connect(
        host: String,
        port: Int,
        deviceToken: String,
        pinnedOkHttpClient: OkHttpClient
    ) {
        disconnect()

        val formattedHost = if (host.contains(':') && !host.startsWith("[")) "[$host]" else host
        val uri = URI.create("https://$formattedHost:$port")

        val options = IO.Options.builder()
            .setAuth(mapOf("token" to deviceToken))
            .setReconnection(false)
            .setTransports(arrayOf("websocket", "polling"))
            .setTimeout(10_000L)
            .build().apply {
                callFactory = pinnedOkHttpClient
                webSocketFactory = pinnedOkHttpClient
            }

        val sock = IO.socket(uri, options)

        sock.on(Socket.EVENT_CONNECT) {
            Log.i(TAG, "Socket connected (${sock.id()})")
            _events.tryEmit(SocketEvent.Connected)
        }

        sock.on(Socket.EVENT_DISCONNECT) { args ->
            val reason = args.firstOrNull()?.toString().orEmpty()
            Log.i(TAG, "Socket disconnected: reason=$reason")
            _events.tryEmit(SocketEvent.Disconnected(reason))
        }

        sock.on(Socket.EVENT_CONNECT_ERROR) { args ->
            val errObj = args.firstOrNull()
            val throwable = errObj as? Throwable
            val msg = throwable?.message ?: errObj?.toString() ?: "Connection error"
            val isPinMismatch = throwable?.let { SpkiPinningTls.isPinOrTlsRejection(it) } == true
            Log.w(TAG, "Socket connect error (pinMismatch=$isPinMismatch): $msg")
            _events.tryEmit(SocketEvent.ConnectError(msg, isPinMismatch))
        }

        sock.on("file:push") { args ->
            decodePayload(args.firstOrNull(), PushOfferDto.serializer())?.let {
                _events.tryEmit(SocketEvent.FilePush(it))
            }
        }

        sock.on("push:status") { args ->
            decodePayload(args.firstOrNull(), PushStatusDto.serializer())?.let {
                if (it.token.isNotBlank()) {
                    _events.tryEmit(SocketEvent.PushStatus(it.token, it.status))
                }
            }
        }

        sock.on("message:received") { args ->
            decodePayload(args.firstOrNull(), MessageDto.serializer())?.let {
                _events.tryEmit(SocketEvent.MessageReceived(it))
            }
        }

        sock.on("messages:cleared") {
            _events.tryEmit(SocketEvent.MessagesCleared)
        }

        sock.on("file:received") { args ->
            decodePayload(args.firstOrNull(), RemoteFileDto.serializer())?.let {
                _events.tryEmit(SocketEvent.FileReceived(it))
            }
        }

        sock.on("file:deleted") { args ->
            decodePayload(args.firstOrNull(), FileDeletedDto.serializer())?.let {
                if (it.id.isNotBlank()) {
                    _events.tryEmit(SocketEvent.FileDeleted(it.id))
                }
            }
        }

        sock.on("session:expired") { args ->
            val parsed = decodePayload(args.firstOrNull(), SessionExpiredDto.serializer())
            _events.tryEmit(SocketEvent.SessionExpired(parsed?.reason))
        }

        socket = sock
        sock.connect()
    }

    fun disconnect() {
        val current = socket ?: return
        socket = null
        runCatching {
            current.off()
            current.disconnect()
            current.close()
        }
    }

    private fun <T> decodePayload(
        raw: Any?,
        serializer: kotlinx.serialization.KSerializer<T>
    ): T? {
        val str = when (raw) {
            is JSONObject -> raw.toString()
            is String -> raw
            else -> return null
        }
        return runCatching { json.decodeFromString(serializer, str) }.getOrNull()
    }

    companion object {
        private const val TAG = "DropLanSocket"
    }
}
