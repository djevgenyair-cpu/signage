package com.simplesignage.signage_player

import android.app.Activity
import android.app.ActivityManager
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.os.BatteryManager
import android.provider.Settings
import android.util.Log

/**
 * Режим киоска на основе Device Owner:
 *  - плеер становится «рабочим столом» (persistent preferred HOME) — Android сам
 *    открывает его после загрузки, независимо от приоритета системного лаунчера;
 *  - Lock Task: кнопки «Домой»/«Назад» и системные панели не выводят из плеера;
 *  - экран не гаснет, пока приставка подключена к питанию.
 * Без прав владельца устройства все методы ничего не делают.
 */
object Kiosk {
    private const val TAG = "SignageKiosk"
    private const val PREFS = "kiosk"
    private const val KEY_ENABLED = "enabled"

    private fun dpm(ctx: Context) = ctx.getSystemService(DevicePolicyManager::class.java)
    private fun admin(ctx: Context) = ComponentName(ctx, SignageAdminReceiver::class.java)
    private fun homeAlias(ctx: Context) = ComponentName(ctx.packageName, "${ctx.packageName}.HomeAlias")
    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun isOwner(ctx: Context): Boolean = dpm(ctx).isDeviceOwnerApp(ctx.packageName)

    /** Киоск включён по умолчанию, как только приложение стало владельцем устройства. */
    fun isEnabled(ctx: Context): Boolean = isOwner(ctx) && prefs(ctx).getBoolean(KEY_ENABLED, true)

    fun isLocked(ctx: Context): Boolean =
        ctx.getSystemService(ActivityManager::class.java).lockTaskModeState != ActivityManager.LOCK_TASK_MODE_NONE

    /** Системная часть: HOME, разрешение на Lock Task, экран без сна. Можно вызывать без Activity. */
    fun configure(ctx: Context) {
        if (!isEnabled(ctx)) return
        try {
            val dpm = dpm(ctx)
            val admin = admin(ctx)
            ctx.packageManager.setComponentEnabledSetting(
                homeAlias(ctx),
                PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
                PackageManager.DONT_KILL_APP,
            )
            val home = IntentFilter(Intent.ACTION_MAIN).apply {
                addCategory(Intent.CATEGORY_HOME)
                addCategory(Intent.CATEGORY_DEFAULT)
            }
            dpm.addPersistentPreferredActivity(admin, home, homeAlias(ctx))
            dpm.setLockTaskPackages(admin, arrayOf(ctx.packageName))
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                dpm.setLockTaskFeatures(admin, DevicePolicyManager.LOCK_TASK_FEATURE_NONE)
            }
            val plugged = BatteryManager.BATTERY_PLUGGED_AC or BatteryManager.BATTERY_PLUGGED_USB or
                BatteryManager.BATTERY_PLUGGED_WIRELESS
            dpm.setGlobalSetting(admin, Settings.Global.STAY_ON_WHILE_PLUGGED_IN, plugged.toString())
        } catch (e: Exception) {
            Log.e(TAG, "configure failed", e)
        }
    }

    /** Вызывается из onResume: настраивает систему и закрепляет плеер на экране. */
    fun enterIfEnabled(activity: Activity) {
        if (!isEnabled(activity)) return
        configure(activity)
        if (!isLocked(activity)) {
            try {
                activity.startLockTask()
            } catch (e: Exception) {
                Log.e(TAG, "startLockTask failed", e)
            }
        }
    }

    fun enable(activity: Activity) {
        prefs(activity).edit().putBoolean(KEY_ENABLED, true).apply()
        enterIfEnabled(activity)
    }

    /** Выключает киоск для обслуживания; права владельца устройства сохраняются. */
    fun disable(activity: Activity) {
        prefs(activity).edit().putBoolean(KEY_ENABLED, false).apply()
        if (!isOwner(activity)) return
        val dpm = dpm(activity)
        val admin = admin(activity)
        try {
            if (isLocked(activity)) activity.stopLockTask()
        } catch (e: Exception) {
            Log.e(TAG, "stopLockTask failed", e)
        }
        dpm.clearPackagePersistentPreferredActivities(admin, activity.packageName)
        dpm.setLockTaskPackages(admin, arrayOf())
        activity.packageManager.setComponentEnabledSetting(
            homeAlias(activity),
            PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
            PackageManager.DONT_KILL_APP,
        )
    }

    /** Полностью снимает права владельца устройства (после этого плеер можно удалить). */
    @Suppress("DEPRECATION")
    fun removeOwner(activity: Activity) {
        disable(activity)
        if (isOwner(activity)) dpm(activity).clearDeviceOwnerApp(activity.packageName)
    }
}
