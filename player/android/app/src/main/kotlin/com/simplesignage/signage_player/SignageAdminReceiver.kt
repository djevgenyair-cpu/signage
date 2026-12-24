package com.simplesignage.signage_player

import android.app.admin.DeviceAdminReceiver
import android.content.Context
import android.content.Intent

/**
 * Администратор устройства. Назначается владельцем устройства командой
 *   adb shell dpm set-device-owner com.simplesignage.signage_player/.SignageAdminReceiver
 */
class SignageAdminReceiver : DeviceAdminReceiver() {
    override fun onEnabled(context: Context, intent: Intent) {
        Kiosk.configure(context)
        ReturnService.update(context)
    }
}
