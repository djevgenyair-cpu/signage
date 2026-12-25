import 'dart:async';

import 'package:flutter/foundation.dart';

import 'api.dart';
import 'cache.dart';
import 'discovery.dart';
import 'models.dart';
import 'portal.dart';
import 'settings.dart';

enum Phase { loading, searching, setup, connecting, pairing, playing }

/// Связь с сервером: регистрация, опрос манифеста, синхронизация кэша
/// и выбор плейлиста по расписанию.
class PlayerController extends ChangeNotifier {
  static const pollInterval = Duration(seconds: 30);

  /// Пока на экране код, опрашиваем чаще: после «Добавить» в админке показ начнётся быстро.
  static const pairingPollInterval = Duration(seconds: 5);
  static const searchInterval = Duration(seconds: 5);

  Phase phase = Phase.loading;
  String? pairCode;
  String? lastError;
  Manifest? manifest;
  Playlist? active;

  /// Серверы, найденные автопоиском (экраны «Поиск сервера» и «Адрес сервера»).
  List<FoundServer> found = const [];

  /// Код от портала (экран «Поиск сервера»), если в локальной сети сервера нет.
  String? portalCode;
  String? portalError;

  late final Settings settings;
  late final MediaCache cache;
  Api? _api;
  Timer? _pollTimer;
  Timer? _clockTimer;
  Timer? _searchTimer;
  Timer? _pairingTimer;
  bool _searching = false;
  final PortalPairing? _portal = PortalPairing.fromEnvironment();
  Timer? _portalTimer;
  bool _portalBusy = false;

  /// Сервер уже назван порталом, идёт регистрация: автопоиск не должен увести плеер на другой сервер.
  bool _joining = false;
  DateTime? _joinSince;
  String? _joinError;

  /// Сервер принял код, но не отвечает: столько пробуем, потом показываем новый код.
  static const _joinPatience = Duration(minutes: 1);
  int _failures = 0;
  DateTime? _lastRediscovery;
  bool _busy = false;
  bool _disposed = false;

  String? get serverUrl => settings.serverUrl;

  Future<void> start() async {
    settings = await Settings.load();
    cache = await MediaCache.open();
    manifest = await cache.loadManifest();
    if (settings.serverUrl == null) {
      // Первый запуск: ищем сервер в сети; найден один — подключаемся и показываем код.
      phase = Phase.searching;
      _notify();
      _searchLoop();
      return;
    }
    _connect();
  }

  void openSetup() {
    phase = Phase.setup;
    _notify();
    _searchLoop(); // список найденных серверов на экране настроек
  }

  /// Закрыть настройки без изменений и вернуться к показу.
  void closeSetup() {
    if (phase != Phase.setup || settings.serverUrl == null) return;
    _searchTimer?.cancel();
    _stopPortal();
    _connect();
  }

  /// Вернуться к автопоиску (с экрана настроек).
  void openSearch() {
    phase = Phase.searching;
    found = const [];
    _notify();
    _searchLoop();
  }

  Future<void> setServer(String url, {String? serverId}) async {
    _searchTimer?.cancel();
    _stopPortal();
    if (url != settings.serverUrl) {
      await settings.setServerUrl(url);
      await settings.setToken(null);
      await settings.setServerId(serverId);
    }
    _connect();
  }

  /// Повторяет поиск, пока открыт экран поиска или настроек.
  Future<void> _searchLoop() async {
    _searchTimer?.cancel();
    if (_searching || (phase != Phase.searching && phase != Phase.setup)) return;
    _searching = true;
    try {
      found = await Discovery.search();
    } finally {
      _searching = false;
    }
    if (_disposed) return;
    if (phase == Phase.searching && found.length == 1 && !_joining) {
      await setServer(found.single.url, serverId: found.single.id);
      return;
    }
    if (phase == Phase.searching && found.isEmpty && _portalTimer == null) unawaited(_portalLoop());
    _notify();
    if (phase == Phase.searching || phase == Phase.setup) {
      _searchTimer = Timer(searchInterval, _searchLoop);
    }
  }

  /// Сервера в сети нет: показываем код от портала и ждём, пока его введут в админке сервера.
  /// Автопоиск при этом продолжается.
  Future<void> _portalLoop() async {
    final portal = _portal;
    if (portal == null || _portalBusy || _disposed || phase != Phase.searching || found.isNotEmpty) {
      if (!_portalBusy) _stopPortal();
      return;
    }
    _portalBusy = true;
    var wait = PortalPairing.pollInterval;
    try {
      final claim = await portal.next();
      portalError = _joinError;
      if (claim != null && phase == Phase.searching) {
        _joining = true;
        final since = _joinSince ??= DateTime.now();
        if (await _join(claim)) return;
        portalError = _joinError;
        if (DateTime.now().difference(since) > _joinPatience) {
          portal.reset();
          _joinSince = null;
          wait = Duration.zero;
        }
      }
    } on ApiException catch (e) {
      debugPrint('Портал: $e');
      portalError = 'Портал подключения временно недоступен';
      wait = const Duration(seconds: 30);
    } catch (e) {
      debugPrint('Портал: $e');
      portalError = 'Нет связи с порталом подключения. Проверьте интернет';
    } finally {
      _portalBusy = false;
      _joining = false;
    }
    if (_disposed) return;
    portalCode = portal.code;
    _notify();
    _portalTimer = Timer(wait, _portalLoop);
  }

  /// Регистрация на сервере, который назвал портал. Адрес сохраняется, только если сервер ответил.
  Future<bool> _join(PortalClaim claim) async {
    try {
      final r = await Api(claim.url).register(ticket: claim.ticket);
      if (r.serverId != claim.serverId) throw const FormatException('отвечает другой сервер');
      if (_disposed || (phase != Phase.searching && phase != Phase.setup)) return false;
      await settings.setServerUrl(claim.url);
      await settings.setServerId(claim.serverId);
      await settings.setToken(r.token);
    } catch (e) {
      debugPrint('Сервер ${claim.url}: $e');
      _joinError = 'Сервер принял код, но не отвечает по адресу ${claim.url}. '
          'Проверьте внешний адрес в его настройках. Если код на экране сменился, введите новый.';
      return false;
    }
    _searchTimer?.cancel();
    _stopPortal();
    _connect();
    return true;
  }

  void _stopPortal() {
    _portalTimer?.cancel();
    _portalTimer = null;
    _portal?.reset();
    portalCode = null;
    portalError = null;
    _joinSince = null;
    _joinError = null;
  }

  /// Сервер не отвечает: возможно, у него сменился IP. Ищем его в сети по идентификатору.
  Future<void> _rediscover() async {
    final id = settings.serverId;
    final last = _lastRediscovery;
    if (id == null || _searching || (last != null && DateTime.now().difference(last) < const Duration(seconds: 30))) {
      return;
    }
    _lastRediscovery = DateTime.now();
    _searching = true;
    List<FoundServer> list;
    try {
      list = await Discovery.search();
    } finally {
      _searching = false;
    }
    final same = list.where((s) => s.id == id).firstOrNull;
    if (same == null || same.url == settings.serverUrl || _disposed) return;
    debugPrint('Сервер найден по новому адресу: ${same.url}');
    await settings.setServerUrl(same.url);
    _api = Api(same.url, token: settings.token);
    _failures = 0;
    _notify();
    refresh();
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
    if (api == null || _busy || phase == Phase.setup || phase == Phase.searching) return;
    _busy = true;
    var retrySoon = false;
    try {
      if (api.token == null) {
        final r = await api.register();
        api.token = r.token;
        await settings.setToken(r.token);
      }
      final json = await api.manifest();
      final id = json['serverId'] as String?;
      if (id != null && id != settings.serverId) await settings.setServerId(id);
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
        } else if (manifest?.muted != next.muted || manifest?.notice != next.notice) {
          // Изменился только звук или предупреждение: файлы те же, показ не перезапускается.
          await cache.saveManifest(json);
          manifest = next;
        }
        pairCode = null;
        _setPhase(Phase.playing);
      }
      lastError = null;
      _failures = 0;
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
      // Сеть: после двух неудач подряд проверяем, не сменил ли сервер адрес.
      if (++_failures >= 2) unawaited(_rediscover());
    } finally {
      _busy = false;
      if (phase == Phase.connecting && manifest != null) phase = Phase.playing;
      _updateActive();
      _notify();
    }
    if (retrySoon) Timer(const Duration(seconds: 2), refresh);
    _pairingTimer?.cancel();
    if (phase == Phase.pairing) _pairingTimer = Timer(pairingPollInterval, refresh);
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
    _searchTimer?.cancel();
    _pairingTimer?.cancel();
    _portalTimer?.cancel();
    super.dispose();
  }
}
