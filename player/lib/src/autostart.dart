import 'dart:io';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

/// Состояние автозапуска без киоска (только Android).
class AutoStartStatus {
  const AutoStartStatus({required this.available, required this.enabled, required this.permission});
  static const unavailable = AutoStartStatus(available: false, enabled: false, permission: false);

  /// false — плеер назначен владельцем устройства, запуском управляет режим киоска.
  final bool available;
  final bool enabled;

  /// Выдано разрешение «Поверх других приложений» (на Android 9 и старше не нужно).
  final bool permission;

  bool get active => available && enabled && permission;
}

class AutoStart {
  static const _channel = MethodChannel('tveasy/autostart');
  static const adbCommand = 'adb shell appops set ru.tveasy.player SYSTEM_ALERT_WINDOW allow\n'
      'adb shell appops write-settings';

  static bool get supported => Platform.isAndroid;

  static Future<AutoStartStatus> status() async {
    if (!supported) return AutoStartStatus.unavailable;
    final m = await _channel.invokeMapMethod<String, bool>('status') ?? const {};
    return AutoStartStatus(
      available: m['available'] ?? false,
      enabled: m['enabled'] ?? false,
      permission: m['permission'] ?? false,
    );
  }

  /// true после установки, если разрешения ещё нет и на вопрос о нём ещё не ответили (см. setAsked).
  static Future<bool> shouldAsk() async => await _channel.invokeMethod<bool>('shouldAsk') ?? false;

  /// Больше не спрашивать при запуске.
  static Future<void> setAsked() => _channel.invokeMethod<void>('setAsked');

  /// false — на этой приставке нет экрана с разрешением, его выдают через adb.
  static Future<bool> openPermissionSettings() async =>
      await _channel.invokeMethod<bool>('openPermissionSettings') ?? false;

  static Future<void> enable() => _channel.invokeMethod<void>('enable');
  static Future<void> disable() => _channel.invokeMethod<void>('disable');

  /// Выйти намеренно: плеер не вернётся сам до ручного запуска или перезагрузки.
  static Future<void> exit() => _channel.invokeMethod<void>('exit');
}

/// Раздел «Автозапуск» на экране настроек.
class AutoStartSection extends StatefulWidget {
  const AutoStartSection({super.key});

  @override
  State<AutoStartSection> createState() => _AutoStartSectionState();
}

class _AutoStartSectionState extends State<AutoStartSection> with WidgetsBindingObserver {
  AutoStartStatus _status = AutoStartStatus.unavailable;
  bool _needAdb = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _load();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  /// Вернулись с системного экрана — разрешение могло измениться.
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _load();
  }

  Future<void> _load() async {
    try {
      final s = await AutoStart.status();
      if (mounted) setState(() => _status = s);
    } catch (_) {}
  }

  Future<void> _toggle() async {
    await (_status.enabled ? AutoStart.disable() : AutoStart.enable());
    await _load();
  }

  Future<void> _permission() async {
    final opened = await AutoStart.openPermissionSettings();
    if (mounted) setState(() => _needAdb = !opened);
  }

  @override
  Widget build(BuildContext context) {
    final s = _status;
    if (!s.available) return const SizedBox.shrink();
    final muted = Theme.of(context).textTheme.bodyMedium?.copyWith(color: Colors.white60);
    final text = !s.enabled
        ? 'Автозапуск выключен'
        : s.permission
            ? 'Автозапуск включён: плеер открывается после включения приставки и возвращается на экран сам. '
                'Если разрешение выдано только что, один раз перезагрузите приставку через её настройки'
            : 'Автозапуск не работает: нужно разрешение «Поверх других приложений»';
    return Padding(
      padding: const EdgeInsets.only(bottom: 24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(text, style: muted, textAlign: TextAlign.center),
          const SizedBox(height: 8),
          if (s.enabled && !s.permission) ...[
            OutlinedButton(onPressed: _permission, child: const Text('Выдать разрешение')),
            if (_needAdb) ...[
              const SizedBox(height: 8),
              Text('На этой приставке нет такого экрана. Выполните на компьютере:\n${AutoStart.adbCommand}',
                  style: muted, textAlign: TextAlign.center),
            ],
            const SizedBox(height: 8),
          ],
          OutlinedButton(
            onPressed: _toggle,
            child: Text(s.enabled ? 'Выключить автозапуск' : 'Включить автозапуск'),
          ),
        ],
      ),
    );
  }
}
