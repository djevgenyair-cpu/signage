import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';

/// Сервер TVIZION, найденный в локальной сети.
class FoundServer {
  const FoundServer({required this.id, required this.name, required this.url, this.version});

  /// Постоянный идентификатор сервера: по нему плеер узнаёт свой сервер при смене IP.
  final String id;
  final String name;
  final String url;
  final String? version;
}

/// Автопоиск сервера: широковещательный запрос на UDP-порт 41980, сервер отвечает
/// напрямую (см. server/src/discovery.js). Работает в пределах одной сети
/// (широковещательные пакеты не проходят через маршрутизаторы).
class Discovery {
  static const port = 41980;
  static final _request = utf8.encode('SIGNAGE_DISCOVER 1');

  /// Рассылает запрос несколько раз за [duration] и собирает ответы.
  static Future<List<FoundServer>> search({Duration duration = const Duration(milliseconds: 2400)}) async {
    final found = <String, FoundServer>{};
    RawDatagramSocket? sock;
    StreamSubscription<RawSocketEvent>? sub;
    try {
      sock = await RawDatagramSocket.bind(InternetAddress.anyIPv4, 0);
      sock.broadcastEnabled = true;
      final s = sock;
      sub = s.listen((ev) {
        if (ev != RawSocketEvent.read) return;
        final dg = s.receive();
        if (dg == null) return;
        final server = _parse(dg);
        if (server != null) found.putIfAbsent(server.id, () => server);
      });
      final targets = await _targets();
      const rounds = 3;
      for (var i = 0; i < rounds; i++) {
        for (final t in targets) {
          try {
            s.send(_request, t, port);
          } catch (_) {
            // Сеть недоступна на этом интерфейсе — пробуем остальные.
          }
        }
        await Future<void>.delayed(duration ~/ rounds);
      }
    } catch (e) {
      debugPrint('Автопоиск: $e');
    } finally {
      await sub?.cancel();
      sock?.close();
    }
    return found.values.toList()..sort((a, b) => a.name.compareTo(b.name));
  }

  /// Общий широковещательный адрес и адреса x.y.z.255 всех сетей устройства
  /// (на устройствах с несколькими сетями 255.255.255.255 уходит только в одну).
  static Future<Set<InternetAddress>> _targets() async {
    final targets = <InternetAddress>{InternetAddress('255.255.255.255')};
    try {
      for (final ni in await NetworkInterface.list(type: InternetAddressType.IPv4)) {
        for (final a in ni.addresses) {
          if (a.isLoopback || a.isLinkLocal) continue;
          final b = a.rawAddress;
          targets.add(InternetAddress.fromRawAddress(Uint8List.fromList([b[0], b[1], b[2], 255])));
        }
      }
    } catch (_) {}
    return targets;
  }

  static FoundServer? _parse(Datagram dg) {
    try {
      final j = jsonDecode(utf8.decode(dg.data));
      if (j is! Map || j['signage'] != 1 || j['id'] is! String || j['port'] is! int) return null;
      final host = dg.address.address;
      return FoundServer(
        id: j['id'] as String,
        name: (j['name'] as String?)?.trim().isNotEmpty == true ? j['name'] as String : host,
        url: 'http://$host:${j['port']}',
        version: j['version'] as String?,
      );
    } catch (_) {
      return null;
    }
  }
}
