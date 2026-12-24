package com.simplesignage.signage_player

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper

/**
 * Запускает плеер после включения приставки и после обновления APK.
 * На Android 10+ запуск из фона разрешён владельцу устройства (Kiosk.kt) или с разрешением
 * «Поверх других приложений» (AutoStart.kt).
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED, "android.intent.action.QUICKBOOT_POWERON" -> launch(context)
            Intent.ACTION_MY_PACKAGE_REPLACED -> {
                // Если обновление прервало закреплённый плеер, система после выхода из
                // Lock Task сама открывает лаунчер — запускаемся после этого.
                val pending = goAsync()
                Handler(Looper.getMainLooper()).postDelayed({
                    try {
                        launch(context)
                    } finally {
                        pending.finish()
                    }
                }, UPDATE_RELAUNCH_DELAY_MS)
            }
        }
    }

    private fun launch(context: Context) {
        Kiosk.configure(context)
        AutoStart.onBoot(context)
    }

    private companion object {
        const val UPDATE_RELAUNCH_DELAY_MS = 3000L
    }
}
