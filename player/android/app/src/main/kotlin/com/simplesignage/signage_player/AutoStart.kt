package com.simplesignage.signage_player

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log

/**
 * Автозапуск без режима киоска: плеер открывается после включения приставки и сам
 * возвращается на экран, если его закрыли кнопкой «Домой» или он упал (см. ReturnService).
 *
 * На Android 10+ открыть экран из фона можно только с разрешением «Поверх других
 * приложений» — его один раз выдаёт пользователь.
 * Если плеер назначен владельцем устройства, всем управляет Kiosk, а возврат отключён.
 */
object AutoStart {
    private const val TAG = "SignageAutoStart"
    private const val PREFS = "autostart"
    private const val KEY_ENABLED = "enabled"
    private const val KEY_EXITED = "exited"
    private const val KEY_ASKED = "asked"

    /** Экран плеера сейчас виден (между onStart и onStop). */
    @Volatile
    var visible = false
        private set

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun isEnabled(ctx: Context): Boolean = prefs(ctx).getBoolean(KEY_ENABLED, true)

    /** Разрешит ли система открыть плеер из фона. */
    fun hasPermission(ctx: Context): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || Settings.canDrawOverlays(ctx)

    /** Возвращать ли плеер на экран: включено, разрешено, и пользователь не вышел сам. */
    fun shouldReturn(ctx: Context): Boolean =
        !Kiosk.isOwner(ctx) && isEnabled(ctx) && hasPermission(ctx) && !prefs(ctx).getBoolean(KEY_EXITED, false)

    /** Приставка включилась или плеер обновлён: прежний выход больше не действует. */
    fun onBoot(ctx: Context) {
        if (!Kiosk.isOwner(ctx) && !isEnabled(ctx)) return
        setExited(ctx, false)
        launch(ctx)
        // Лаунчер может открыться поверх плеера уже после запуска — служба это исправит.
        ReturnService.update(ctx)
    }

    fun launch(ctx: Context) {
        try {
            ctx.startActivity(Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: Exception) {
            Log.e(TAG, "launch failed", e)
        }
    }

    fun onVisible(activity: Activity) {
        visible = true
        setExited(activity, false)
        ReturnService.update(activity)
    }

    fun onHidden(activity: Activity) {
        visible = false
        ReturnService.update(activity)
    }

    fun setEnabled(ctx: Context, value: Boolean) {
        prefs(ctx).edit().putBoolean(KEY_ENABLED, value).apply()
        ReturnService.update(ctx)
    }

    /** Намеренный выход: плеер не вернётся, пока его не откроют или не перезагрузят приставку. */
    fun exit(activity: Activity) {
        setExited(activity, true)
        ReturnService.update(activity)
        activity.finishAndRemoveTask()
    }

    /** Один раз после установки плеер сам предлагает выдать разрешение. */
    fun takeFirstAsk(ctx: Context): Boolean {
        if (Kiosk.isOwner(ctx) || !isEnabled(ctx) || hasPermission(ctx)) return false
        if (prefs(ctx).getBoolean(KEY_ASKED, false)) return false
        prefs(ctx).edit().putBoolean(KEY_ASKED, true).apply()
        return true
    }

    /** Открывает системный экран разрешения. false — на этой приставке его нет, нужен adb. */
    fun openPermissionSettings(activity: Activity): Boolean {
        val action = Settings.ACTION_MANAGE_OVERLAY_PERMISSION
        val intents = listOf(Intent(action, Uri.parse("package:${activity.packageName}")), Intent(action))
        for (intent in intents) {
            // На части ТВ-прошивок вместо экрана стоит пустая заглушка, которая сразу закрывается.
            val target = intent.resolveActivity(activity.packageManager) ?: continue
            if (target.className.contains("Stub")) continue
            try {
                activity.startActivity(intent)
                return true
            } catch (e: Exception) {
                Log.w(TAG, "permission screen unavailable: $target", e)
            }
        }
        return false
    }

    // commit, а не apply: процесс может завершиться сразу после записи.
    private fun setExited(ctx: Context, value: Boolean) {
        if (prefs(ctx).getBoolean(KEY_EXITED, false) != value) prefs(ctx).edit().putBoolean(KEY_EXITED, value).commit()
    }
}
