// Проверка связки плеер ↔ сервер. Запускается только с живым сервером:
//   TVIZION_SERVER=http://localhost:8080 TVIZION_ADMIN_LOGIN=admin TVIZION_ADMIN_PASSWORD=... flutter test test/server_integration_test.dart
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:tvizion_player/src/api.dart';
import 'package:tvizion_player/src/cache.dart';
import 'package:tvizion_player/src/models.dart';

final server = Platform.environment['TVIZION_SERVER'];
final adminLogin = Platform.environment['TVIZION_ADMIN_LOGIN'] ?? 'admin';
final password = Platform.environment['TVIZION_ADMIN_PASSWORD'] ?? 'admin';

void main() {
  test('регистрация, привязка, манифест, кэш', () async {
    // Админ: вход, файл, плейлист, расписание.
    final login = await http.post(Uri.parse('$server/api/admin/login'),
        headers: {'content-type': 'application/json'}, body: jsonEncode({'login': adminLogin, 'password': password}));
    final admin = {'Authorization': 'Bearer ${jsonDecode(login.body)['token']}'};
    Future<Map<String, dynamic>> adminJson(String method, String path, Object body) async {
      final r = http.Request(method, Uri.parse('$server/api/admin$path'))
        ..headers.addAll({...admin, 'content-type': 'application/json'})
        ..body = jsonEncode(body);
      final res = await http.Response.fromStream(await r.send());
      expect(res.statusCode, 200, reason: res.body);
      return jsonDecode(res.body) as Map<String, dynamic>;
    }

    final bytes = List<int>.generate(300000, (i) => i * 31 % 256);
    final upload = http.MultipartRequest('POST', Uri.parse('$server/api/admin/media'))
      ..headers.addAll(admin)
      ..files.add(http.MultipartFile.fromBytes('file', bytes, filename: 'test.jpg', contentType: http.MediaType('image', 'jpeg')));
    final mediaId = jsonDecode(await (await upload.send()).stream.bytesToString())['id'] as int;
    final playlistId = (await adminJson('POST', '/playlists', {'name': 'integration'}))['id'];
    await adminJson('PUT', '/playlists/$playlistId', {
      'name': 'integration',
      'items': [
        {'mediaId': mediaId, 'duration': 7},
      ],
    });
    final groupId = (await adminJson('POST', '/groups', {'name': 'integration'}))['id'];
    await adminJson('POST', '/schedules', {'playlistId': playlistId, 'groupId': groupId, 'days': '1234567', 'start': '00:00', 'end': '24:00'});

    // Плеер: регистрация и ожидание привязки.
    final api = Api(server!);
    final reg = await api.register();
    api.token = reg.token;
    expect((await api.manifest())['status'], 'pending');
    expect(() => api.download(mediaId, File('${Directory.systemTemp.path}/x')), throwsA(isA<ApiException>()));

    final displayId = (await adminJson('POST', '/displays/pair', {'code': reg.pairCode.toLowerCase(), 'name': 'Тест', 'groupId': groupId}))['id'];

    // Манифест и синхронизация кэша.
    final json = await api.manifest();
    expect(json['status'], 'ok');
    final manifest = Manifest.fromJson(json);
    expect(manifest.displayName, 'Тест');
    expect(manifest.activePlaylist(DateTime.now())?.items.single.duration, 7);

    final dir = await Directory.systemTemp.createTemp('tvizion_cache');
    final cache = await MediaCache.at(dir);
    File('${cache.mediaDir.path}/stale.jpg').writeAsStringSync('old');
    await cache.sync(manifest, api);
    final media = manifest.mediaById[mediaId]!;
    expect(cache.has(media), isTrue);
    expect(await cache.fileFor(media).readAsBytes(), bytes);
    expect(File('${cache.mediaDir.path}/stale.jpg').existsSync(), isFalse);

    // Сохранённый манифест читается обратно (работа без сети).
    await cache.saveManifest(json);
    expect((await cache.loadManifest())?.version, manifest.version);

    // Удалённый экран получает 401.
    final del = http.Request('DELETE', Uri.parse('$server/api/admin/displays/$displayId'))..headers.addAll(admin);
    await del.send();
    await expectLater(api.manifest(), throwsA(isA<ApiException>().having((e) => e.status, 'status', 401)));

    await dir.delete(recursive: true);
  }, skip: server == null ? 'задайте TVIZION_SERVER' : false);
}
