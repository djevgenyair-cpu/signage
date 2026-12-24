import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:signage_player/src/api.dart';
import 'package:signage_player/src/portal.dart';

void main() {
  test('код, ожидание, адрес сервера, замена устаревшего кода', () async {
    final calls = <String>[];
    var started = 0;
    var poll = http.Response('{"status":"waiting"}', 200);
    final portal = PortalPairing(
      'https://portal.example/',
      client: MockClient((r) async {
        calls.add('${r.url}');
        if (r.url.path == '/api/pair/start') {
          started++;
          return http.Response(jsonEncode({'code': 'ABCDEFG$started'.padRight(8, 'X'), 'secret': 's$started'}), 200);
        }
        expect(jsonDecode(r.body), {'secret': 's$started'});
        return poll;
      }),
    );

    expect(await portal.next(), isNull);
    expect(portal.code, 'ABCDEFG1');
    expect(await portal.next(), isNull);
    expect(calls, ['https://portal.example/api/pair/start', 'https://portal.example/api/pair/poll']);

    poll = http.Response('{"error":"expired"}', 410);
    expect(await portal.next(), isNull);
    expect(portal.code, 'ABCDEFG2');

    // Сбой портала не сбрасывает код на экране.
    poll = http.Response('oops', 502);
    await expectLater(portal.next(), throwsA(isA<ApiException>()));
    expect(portal.code, 'ABCDEFG2');

    poll = http.Response('{"status":"claimed","url":"https://tv.example","serverId":"id1","ticket":"t1"}', 200);
    final claim = await portal.next();
    expect((claim!.url, claim.serverId, claim.ticket), ('https://tv.example', 'id1', 't1'));

    portal.reset();
    expect(portal.code, isNull);
  });
}
