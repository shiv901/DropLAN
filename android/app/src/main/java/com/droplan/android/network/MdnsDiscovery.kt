package com.droplan.android.network

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Handler
import android.os.Looper
import java.net.Inet4Address
import java.util.concurrent.atomic.AtomicBoolean

data class DiscoveredDropLanServer(
    val host: String,
    val httpsPort: Int,
    val serverId: String
)

class MdnsDiscovery(
    context: Context,
    private val expectedServerId: String,
    private val onServerDiscovered: (DiscoveredDropLanServer) -> Unit
) {
    private val nsdManager = context.applicationContext.getSystemService(Context.NSD_SERVICE) as? NsdManager
    private val mainHandler = Handler(Looper.getMainLooper())
    private val active = AtomicBoolean(false)
    private var discoveryListener: NsdManager.DiscoveryListener? = null
    private val resolveQueue = ArrayDeque<NsdServiceInfo>()
    private var resolving = false

    fun start() {
        val mgr = nsdManager ?: return
        if (!active.compareAndSet(false, true)) return

        val listener = object : NsdManager.DiscoveryListener {
            override fun onStartDiscoveryFailed(serviceType: String?, errorCode: Int) {
                active.set(false)
            }

            override fun onStopDiscoveryFailed(serviceType: String?, errorCode: Int) {
                active.set(false)
            }

            override fun onDiscoveryStarted(serviceType: String?) = Unit

            override fun onDiscoveryStopped(serviceType: String?) {
                active.set(false)
            }

            override fun onServiceFound(serviceInfo: NsdServiceInfo) {
                if (!active.get()) return
                mainHandler.post {
                    if (!active.get()) return@post
                    resolveQueue.addLast(serviceInfo)
                    drainResolveQueue()
                }
            }

            override fun onServiceLost(serviceInfo: NsdServiceInfo) = Unit
        }

        discoveryListener = listener
        runCatching {
            mgr.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
        }.onFailure {
            active.set(false)
            discoveryListener = null
        }
    }

    fun stop() {
        if (!active.compareAndSet(true, false)) return
        mainHandler.post {
            resolveQueue.clear()
            resolving = false
        }
        val listener = discoveryListener
        discoveryListener = null
        val mgr = nsdManager
        if (listener != null && mgr != null) {
            runCatching { mgr.stopServiceDiscovery(listener) }
        }
    }

    private fun drainResolveQueue() {
        if (!active.get() || resolving || resolveQueue.isEmpty() || nsdManager == null) return
        val next = resolveQueue.removeFirst()
        resolving = true

        @Suppress("DEPRECATION")
        nsdManager.resolveService(
            next,
            object : NsdManager.ResolveListener {
                override fun onResolveFailed(serviceInfo: NsdServiceInfo?, errorCode: Int) {
                    mainHandler.post {
                        resolving = false
                        drainResolveQueue()
                    }
                }

                override fun onServiceResolved(serviceInfo: NsdServiceInfo) {
                    mainHandler.post {
                        resolving = false
                        handleResolved(serviceInfo)
                        drainResolveQueue()
                    }
                }
            }
        )
    }

    private fun handleResolved(info: NsdServiceInfo) {
        if (!active.get()) return
        val attrs = info.attributes ?: return
        val serverId = attrs["serverId"]?.decodeToString()?.trim().orEmpty()
        if (expectedServerId.isNotBlank() && serverId != expectedServerId) return

        val httpsPort = attrs["httpsPort"]?.decodeToString()?.trim()?.toIntOrNull() ?: return
        if (httpsPort !in 1..65535) return

        val addr = info.host ?: return
        val hostAddress = (addr as? Inet4Address)?.hostAddress ?: addr.hostAddress ?: return

        onServerDiscovered(
            DiscoveredDropLanServer(
                host = hostAddress,
                httpsPort = httpsPort,
                serverId = serverId
            )
        )
    }

    companion object {
        const val SERVICE_TYPE = "_droplan._tcp."
    }
}
