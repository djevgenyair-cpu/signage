import 'dart:io';

import 'package:flutter/services.dart';

/// Состояние режима киоска (только Android, нужен Device Owner).
class KioskStatus {
  const KioskStatus({required this.deviceOwner, required this.enabled, required this.locked});
  static const unavailable = KioskStatus(deviceOwner: false, enabled: false, locked: false);

  final bool deviceOwner;
  final bool enabled;
  final bool locked;
}

class Kiosk {
  static const _channel = MethodChannel('signage/kiosk');

  static bool get supported => Platform.isAndroid;

  static Future<KioskStatus> status() async {
    if (!supported) return KioskStatus.unavailable;
    final m = await _channel.invokeMapMethod<String, bool>('status') ?? const {};
    return KioskStatus(
      deviceOwner: m['deviceOwner'] ?? false,
      enabled: m['enabled'] ?? false,
      locked: m['locked'] ?? false,
    );
  }

  static Future<void> enable() => _channel.invokeMethod<void>('enable');
  static Future<void> disable() => _channel.invokeMethod<void>('disable');
  static Future<void> removeOwner() => _channel.invokeMethod<void>('removeOwner');
}
