import 'dart:convert';
import 'dart:io';

import 'package:http/http.dart' as http;

const appVersion = '0.10.0';

class ApiException implements Exception {
  ApiException(this.status, this.message);
  final int status;
  final String message;
  @override
  String toString() => 'HTTP $status: $message';
}

class Api {
  Api(String baseUrl, {this.token}) : baseUrl = baseUrl.replaceAll(RegExp(r'/+$'), '');

  final String baseUrl;
  String? token;
  final _client = http.Client();

  static const _timeout = Duration(seconds: 15);

  Uri _uri(String path) => Uri.parse('$baseUrl$path');

  Map<String, String> get _headers => {
        if (token != null) 'Authorization': 'Bearer $token',
        'X-Player-Platform': Platform.operatingSystem,
        'X-Player-Version': appVersion,
      };

  Map<String, dynamic> _decode(http.Response r) {
    if (r.statusCode != 200) throw ApiException(r.statusCode, r.body);
    return jsonDecode(utf8.decode(r.bodyBytes)) as Map<String, dynamic>;
  }

  /// [ticket] — от портала, если код уже ввели в админке: экран подключается сразу, код не нужен (пустой).
  Future<({String token, String pairCode, String? serverId})> register({String? ticket}) async {
    final r = await _client
        .post(
          _uri('/api/player/register'),
          headers: {..._headers, 'Content-Type': 'application/json'},
          body: jsonEncode({
            'platform': Platform.operatingSystem,
            'appVersion': appVersion,
            if (ticket != null) 'ticket': ticket,
          }),
        )
        .timeout(_timeout);
    final j = _decode(r);
    return (token: j['token'] as String, pairCode: j['pairCode'] as String? ?? '', serverId: j['serverId'] as String?);
  }

  /// Ответ: {status: pending, pairCode} или {status: ok, version, playlists, media, schedule}.
  Future<Map<String, dynamic>> manifest() async {
    final r = await _client.get(_uri('/api/player/manifest'), headers: _headers).timeout(_timeout);
    return _decode(r);
  }

  /// Скачивает файл потоком, не держа его целиком в памяти.
  Future<void> download(int mediaId, File dest) async {
    final req = http.Request('GET', _uri('/api/player/media/$mediaId'))..headers.addAll(_headers);
    final res = await _client.send(req).timeout(_timeout);
    if (res.statusCode != 200) {
      await res.stream.drain<void>();
      throw ApiException(res.statusCode, 'download failed');
    }
    final sink = dest.openWrite();
    try {
      await res.stream.timeout(const Duration(seconds: 60)).pipe(sink);
    } catch (_) {
      await sink.close().catchError((_) {});
      rethrow;
    }
  }
}
