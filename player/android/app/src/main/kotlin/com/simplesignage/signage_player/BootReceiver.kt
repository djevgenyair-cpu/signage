package com.simplesignage.signage_player

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper

/**
 * Запускает плеер после включения приставки и после обновления APK.
 * На Android 10+ запуск из фона разрешён только владельцу устройства — см. Kiosk.kt.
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
        val intent = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
    }

    private companion object {
        const val UPDATE_RELAUNCH_DELAY_MS = 3000L
    }
}
