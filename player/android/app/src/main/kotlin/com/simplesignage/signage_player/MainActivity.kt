package com.simplesignage.signage_player

import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "signage/kiosk").setMethodCallHandler { call, result ->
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
    }

    override fun onResume() {
        super.onResume()
        Kiosk.enterIfEnabled(this)
    }
}
