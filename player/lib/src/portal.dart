import 'dart:convert';
import 'dart:io';

import 'package:http/http.dart' as http;

import 'api.dart';

/// Сервер, в админке которого ввели код с этого экрана.
class PortalClaim {
  const PortalClaim({required this.url, required this.serverId, required this.ticket});
  final String url;
  final String serverId;

  /// Одноразовый пропуск: по нему сервер сразу подключает экран.
  final String ticket;
}

/// Подключение к серверу в другой сети: портал выдаёт код для экрана, а когда код введут в админке
/// сервера, сообщает адрес этого сервера (см. portal/src/pairing.js). Видео через портал не идут.
class PortalPairing {
  PortalPairing(String baseUrl, {http.Client? client})
      : _base = baseUrl.replaceAll(RegExp(r'/+$'), ''),
        _client = client ?? http.Client();

  /// Адрес портала можно сменить при сборке (--dart-define=PORTAL_URL=…), пустой — отключает коды портала.
  static const _defaultUrl = String.fromEnvironment('PORTAL_URL', defaultValue: 'https://portal.gethelps.ru');
  static PortalPairing? fromEnvironment() => _defaultUrl.isEmpty ? null : PortalPairing(_defaultUrl);

  static const pollInterval = Duration(seconds: 5);
  static const _timeout = Duration(seconds: 15);

  final String _base;
  final http.Client _client;
  String? _secret;

  /// Код для экрана (8 символов) или null, если портал его ещё не выдал.
  String? code;

  void reset() {
    _secret = null;
    code = null;
  }

  Future<http.Response> _post(String path, Map<String, Object?> body) => _client
      .post(Uri.parse('$_base$path'), headers: {'Content-Type': 'application/json'}, body: jsonEncode(body))
      .timeout(_timeout);

  static Map<String, dynamic> _decode(http.Response r) {
    if (r.statusCode != 200) throw ApiException(r.statusCode, utf8.decode(r.bodyBytes, allowMalformed: true));
    return jsonDecode(utf8.decode(r.bodyBytes)) as Map<String, dynamic>;
  }

  /// Один шаг: получить код или узнать, введён ли он. Устаревший код сразу заменяется новым.
  /// Возвращает сервер, когда код введён, иначе null. Бросает исключение при ошибке связи.
  Future<PortalClaim?> next() async {
    final secret = _secret;
    if (secret != null) {
      final r = await _post('/api/pair/poll', {'secret': secret});
      if (r.statusCode != 410) {
        final j = _decode(r);
        if (j['status'] != 'claimed') return null;
        return PortalClaim(url: j['url'] as String, serverId: j['serverId'] as String, ticket: j['ticket'] as String);
      }
    }
    // Пока ждали ответ, поиск могли остановить (reset): тогда новый код не нужен.
    if (secret != _secret) return null;
    final j = _decode(await _post('/api/pair/start', {'platform': Platform.operatingSystem, 'appVersion': appVersion}));
    final newCode = j['code'] as String;
    if (newCode.length != 8) throw const FormatException('Неверный код портала');
    _secret = j['secret'] as String;
    code = newCode;
    return null;
  }
}
