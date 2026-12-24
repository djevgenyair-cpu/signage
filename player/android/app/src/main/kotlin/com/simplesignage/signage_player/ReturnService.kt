package com.simplesignage.signage_player

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log

/**
 * Возвращает плеер на экран, если он не виден дольше RETURN_DELAY_MS.
 * После сбоя процесса Android сам перезапускает службу (START_STICKY), и она открывает плеер.
 */
class ReturnService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private val check = Runnable { returnToPlayer() }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        goForeground()
        if (!AutoStart.shouldReturn(this)) {
            stopSelf()
            return START_NOT_STICKY
        }
        running = this
        // intent == null — система перезапустила службу после сбоя: возвращаемся сразу.
        schedule(if (intent == null) CRASH_DELAY_MS else RETURN_DELAY_MS)
        return START_STICKY
    }

    private fun schedule(delayMs: Long) {
        handler.removeCallbacks(check)
        if (!AutoStart.visible) handler.postDelayed(check, delayMs)
    }

    override fun onDestroy() {
        running = null
        handler.removeCallbacks(check)
        super.onDestroy()
    }

    private fun returnToPlayer() {
        if (AutoStart.visible) return
        if (!AutoStart.shouldReturn(this)) {
            stopSelf()
            return
        }
        // Приставка спит — не мешаем, вернёмся после пробуждения.
        if (getSystemService(PowerManager::class.java).isInteractive) {
            Log.i(TAG, "returning to player")
            AutoStart.launch(this)
        }
        handler.postDelayed(check, RETURN_DELAY_MS)
    }

    private fun goForeground() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(CHANNEL, "Работа плеера", NotificationManager.IMPORTANCE_LOW)
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
        @Suppress("DEPRECATION")
        val builder =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(this, CHANNEL) else Notification.Builder(this)
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE,
        )
        val notification = builder
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("TVIZION Player")
            .setContentText("Плеер вернётся на экран автоматически")
            .setContentIntent(open)
            .setOngoing(true)
            .build()
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } catch (e: Exception) {
            // После сбоя система может не разрешить это из фона. Плеер всё равно откроется
            // и запустит службу заново, уже с видимого экрана.
            Log.w(TAG, "startForeground failed", e)
        }
    }

    companion object {
        private const val TAG = "SignageReturn"
        private const val CHANNEL = "player"
        private const val NOTIFICATION_ID = 1
        private const val RETURN_DELAY_MS = 30_000L
        private const val CRASH_DELAY_MS = 2_000L

        /** Работающая служба (все вызовы — в главном потоке). */
        private var running: ReturnService? = null

        /** Запускает службу или, если возврат не нужен, останавливает. */
        fun update(ctx: Context) {
            try {
                if (!AutoStart.shouldReturn(ctx)) {
                    // Не stopService: если служба ещё запускается, остановка до startForeground
                    // роняет приложение. Такая служба остановится сама в onStartCommand.
                    running?.stopSelf()
                    return
                }
                // Экран уже скрыт — новый запуск службы из фона система может не разрешить.
                running?.let {
                    it.schedule(RETURN_DELAY_MS)
                    return
                }
                val intent = Intent(ctx, ReturnService::class.java)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    ctx.startForegroundService(intent)
                } else {
                    ctx.startService(intent)
                }
            } catch (e: Exception) {
                Log.w(TAG, "update failed", e)
            }
        }
    }
}
