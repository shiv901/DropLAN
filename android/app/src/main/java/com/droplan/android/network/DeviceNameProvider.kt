package com.droplan.android.network

import android.content.Context
import android.os.Build
import android.provider.Settings

object DeviceNameProvider {
    private const val MAX_NAME_LEN = 48

    fun resolve(context: Context): String {
        val globalName = runCatching {
            Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME)?.trim()
        }.getOrNull()

        if (!globalName.isNullOrBlank()) {
            return globalName.take(MAX_NAME_LEN)
        }

        val manufacturer = Build.MANUFACTURER.orEmpty().trim()
        val model = Build.MODEL.orEmpty().trim()
        val combined = when {
            model.isBlank() -> manufacturer
            manufacturer.isBlank() -> model
            model.startsWith(manufacturer, ignoreCase = true) -> model
            else -> "$manufacturer $model"
        }
        return combined.ifBlank { "Android App" }.take(MAX_NAME_LEN)
    }
}
