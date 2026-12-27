package com.droplan.android

import android.app.Application
import com.droplan.android.data.DropLanRepository

class DropLanApp : Application() {
    val repository: DropLanRepository by lazy {
        DropLanRepository(this).apply { initialize() }
    }

    override fun onTerminate() {
        super.onTerminate()
        repository.destroy()
    }
}
