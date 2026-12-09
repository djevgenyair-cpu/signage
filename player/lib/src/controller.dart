import 'dart:async';

import 'package:flutter/foundation.dart';

import 'api.dart';
import 'cache.dart';
import 'models.dart';
import 'settings.dart';

enum Phase { loading, setup, connecting, pairing, playing }

/// Связь с сервером: регистрация, опрос манифеста, синхронизация кэша
/// и выбор плейлиста по расписанию.
class PlayerController extends ChangeNotifier {
  static const pollInterval = Duration(seconds: 30);

  Phase phase = Phase.loading;
  String? pairCode;
  String? lastError;
  Manifest? manifest;
  Playlist? active;

  late final Settings settings;
  late final MediaCache cache;
  Api? _api;
  Timer? _pollTimer;
  Timer? _clockTimer;
  bool _busy = false;
  bool _disposed = false;

  String? get serverUrl => settings.serverUrl;

  Future<void> start() async {
    settings = await Settings.load();
    cache = await MediaCache.open();
    manifest = await cache.loadManifest();
    if (settings.serverUrl == null) {
      phase = Phase.setup;
      _notify();
      return;
    }
    _connect();
  }

  void openSetup() {
    phase = Phase.setup;
    _notify();
  }

  Future<void> setServer(String url) async {
    if (url != settings.serverUrl) {
      await settings.setServerUrl(url);
      await settings.setToken(null);
    }
    _connect();
  }

  void _connect() {
    _api = Api(settings.serverUrl!, token: settings.token);
    phase = manifest != null ? Phase.playing : Phase.connecting;
    _updateActive();
    _notify();
    _pollTimer?.cancel();
    _pollTimer = Timer.periodic(pollInterval, (_) => refresh());
    _clockTimer?.cancel();
    _clockTimer = Timer.periodic(const Duration(seconds: 10), (_) {
      if (_updateActive()) _notify();
    });
    refresh();
  }

  Future<void> refresh() async {
    final api = _api;
    if (api == null || _busy || phase == Phase.setup) return;
    _busy = true;
    var retrySoon = false;
    try {
      if (api.token == null) {
        final r = await api.register();
        api.token = r.token;
        await settings.setToken(r.token);
      }
      final json = await api.manifest();
      if (json['status'] == 'pending') {
        pairCode = json['pairCode'] as String?;
        _setPhase(Phase.pairing);
      } else {
        final next = Manifest.fromJson(json);
        if (manifest?.version != next.version) {
          // Переключаемся на новый манифест только когда все файлы скачаны.
          await cache.sync(next, api);
          await cache.saveManifest(json);
          manifest = next;
        } else if (manifest?.muted != next.muted) {
          // Изменился только звук: файлы те же, показ не перезапускается.
          await cache.saveManifest(json);
          manifest = next;
        }
        pairCode = null;
        _setPhase(Phase.playing);
      }
      lastError = null;
    } on ApiException catch (e) {
      lastError = e.toString();
      if (e.status == 401) {
        // Экран удалили в админке — регистрируемся заново и показываем новый код.
        api.token = null;
        await settings.setToken(null);
        retrySoon = true;
      }
    } catch (e) {
      lastError = e.toString();
      debugPrint('Ошибка обновления: $e');
    } finally {
      _busy = false;
      if (phase == Phase.connecting && manifest != null) phase = Phase.playing;
      _updateActive();
      _notify();
    }
    if (retrySoon) Timer(const Duration(seconds: 2), refresh);
  }

  /// Не уходим с экрана настроек, если ответ сервера пришёл, пока он открыт.
  void _setPhase(Phase p) {
    if (phase != Phase.setup) phase = p;
  }

  /// Возвращает true, если активный плейлист сменился.
  bool _updateActive() {
    final next = manifest?.activePlaylist(DateTime.now());
    if (identical(next, active)) return false;
    active = next;
    return true;
  }

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    _pollTimer?.cancel();
    _clockTimer?.cancel();
    super.dispose();
  }
}
