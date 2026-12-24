import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:tvizion_player/src/discovery.dart';

void main() {
  test('автопоиск находит сервер по широковещательному запросу', () async {
    // Поддельный сервер: отвечает как server/src/discovery.js.
    final server = await RawDatagramSocket.bind(InternetAddress.anyIPv4, Discovery.port);
    final requests = <String>[];
    server.listen((ev) {
      if (ev != RawSocketEvent.read) return;
      final dg = server.receive();
      if (dg == null) return;
      requests.add(utf8.decode(dg.data));
      server.send(
        utf8.encode(jsonEncode({'signage': 1, 'id': 'test-server-id', 'name': 'test', 'port': 8123, 'version': '0.3.0'})),
        dg.address,
        dg.port,
      );
    });
    addTearDown(server.close);

    final found = await Discovery.search(duration: const Duration(milliseconds: 900));

    expect(requests, isNotEmpty);
    expect(requests.first, startsWith('SIGNAGE_DISCOVER'));
    expect(found, hasLength(1), reason: 'один сервер, даже если ответ пришёл с нескольких адресов');
    expect(found.single.id, 'test-server-id');
    expect(found.single.url, matches(RegExp(r'^http://[\d.]+:8123$')));
  });

  test('без сервера — пустой список, без ошибок', () async {
    expect(await Discovery.search(duration: const Duration(milliseconds: 300)), isEmpty);
  });
}
