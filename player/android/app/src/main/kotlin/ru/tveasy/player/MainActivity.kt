package ru.tveasy.player

import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "tveasy/kiosk").setMethodCallHandler { call, result ->
            try {
                when (call.method) {
                    "status" -> result.success(
                        mapOf(
                            "deviceOwner" to Kiosk.isOwner(this),
                            "enabled" to Kiosk.isEnabled(this),
                            "locked" to Kiosk.isLocked(this),
                        ),
                    )
                    "enable" -> { Kiosk.enable(this); result.success(null) }
                    "disable" -> { Kiosk.disable(this); result.success(null) }
                    "removeOwner" -> { Kiosk.removeOwner(this); result.success(null) }
                    else -> result.notImplemented()
                }
            } catch (e: Exception) {
                result.error("kiosk", e.message, null)
            }
        }
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "tveasy/autostart").setMethodCallHandler { call, result ->
            when (call.method) {
                "status" -> result.success(
                    mapOf(
                        "available" to !Kiosk.isOwner(this),
                        "enabled" to AutoStart.isEnabled(this),
                        "permission" to AutoStart.hasPermission(this),
                    ),
                )
                "shouldAsk" -> result.success(AutoStart.shouldAsk(this))
                "setAsked" -> { AutoStart.setAsked(this); result.success(null) }
                "openPermissionSettings" -> result.success(AutoStart.openPermissionSettings(this))
                "enable" -> { AutoStart.setEnabled(this, true); result.success(null) }
                "disable" -> { AutoStart.setEnabled(this, false); result.success(null) }
                "exit" -> { result.success(null); AutoStart.exit(this) }
                else -> result.notImplemented()
            }
        }
    }

    override fun onStart() {
        super.onStart()
        AutoStart.onVisible(this)
    }

    override fun onStop() {
        super.onStop()
        AutoStart.onHidden(this)
    }

    override fun onResume() {
        super.onResume()
        Kiosk.enterIfEnabled(this)
        // Плеер мог стать владельцем устройства уже во время работы — тогда служба не нужна.
        if (Kiosk.isOwner(this)) ReturnService.update(this)
    }
}
