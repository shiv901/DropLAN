package com.droplan.android.network

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.os.Handler
import android.os.Looper
import android.util.Log
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Listens for Android network availability / Wi-Fi IP changes via `ConnectivityManager`
 * so Drops / Wi-Fi transitions wake reconnect immediately.
 */
class NetworkMonitor(
    context: Context,
    private val onNetworkAvailable: () -> Unit,
    private val onNetworkLost: () -> Unit = {}
) {
    private val cm =
        context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
    private val mainHandler = Handler(Looper.getMainLooper())
    private val registered = AtomicBoolean(false)
    @Volatile
    private var initialCallbackSkipped = false
    private var callback: ConnectivityManager.NetworkCallback? = null

    private val triggerRunnable = Runnable {
        if (registered.get()) {
            onNetworkAvailable()
        }
    }

    fun start() {
        val manager = cm ?: return
        if (!registered.compareAndSet(false, true)) return
        initialCallbackSkipped = false

        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                if (!initialCallbackSkipped) {
                    initialCallbackSkipped = true
                    return
                }
                Log.i(TAG, "Network available: $network")
                scheduleAvailable()
            }

            override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) {
                if (!initialCallbackSkipped) {
                    initialCallbackSkipped = true
                    return
                }
                scheduleAvailable()
            }

            override fun onLost(network: Network) {
                Log.i(TAG, "Network lost: $network")
                mainHandler.post {
                    if (registered.get()) {
                        onNetworkLost()
                    }
                }
            }
        }
        callback = cb
        runCatching {
            manager.registerDefaultNetworkCallback(cb)
        }.onFailure { err ->
            Log.w(TAG, "Failed to register network callback: ${err.message}")
            registered.set(false)
            callback = null
        }
    }

    private fun scheduleAvailable() {
        mainHandler.removeCallbacks(triggerRunnable)
        mainHandler.postDelayed(triggerRunnable, DEBOUNCE_MS)
    }

    fun stop() {
        if (!registered.compareAndSet(true, false)) return
        mainHandler.removeCallbacks(triggerRunnable)
        val cb = callback
        callback = null
        val manager = cm
        if (cb != null && manager != null) {
            runCatching { manager.unregisterNetworkCallback(cb) }
        }
    }

    companion object {
        private const val TAG = "DropLanNet"
        private const val DEBOUNCE_MS = 350L
    }
}
