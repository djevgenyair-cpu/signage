import 'package:flutter_test/flutter_test.dart';
import 'package:signage_player/src/models.dart';

ScheduleEntry entry(List<int> days, String start, String end, {int priority = 0, int playlistId = 1}) =>
    ScheduleEntry.fromJson({'playlistId': playlistId, 'days': days, 'start': start, 'end': end, 'priority': priority});

void main() {
  // 2026-12-07 — понедельник.
  final mon10 = DateTime(2026, 12, 7, 10, 0);
  final tue03 = DateTime(2026, 12, 8, 3, 0);

  test('весь день', () {
    expect(entry([1, 2, 3, 4, 5, 6, 7], '00:00', '24:00').isActive(mon10), isTrue);
  });

  test('день недели не подходит', () {
    expect(entry([6, 7], '00:00', '24:00').isActive(mon10), isFalse);
  });

  test('интервал через полночь относится ко дню начала', () {
    final night = entry([1], '22:00', '06:00');
    expect(night.isActive(tue03), isTrue); // ночь с пн на вт
    expect(entry([2], '22:00', '06:00').isActive(tue03), isFalse);
  });

  test('побеждает больший приоритет', () {
    final m = Manifest.fromJson({
      'version': 'v1',
      'displayName': 'test',
      'media': [],
      'playlists': [
        {'id': 1, 'name': 'default', 'items': []},
        {'id': 2, 'name': 'promo', 'items': []},
      ],
      'schedule': [
        {'playlistId': 1, 'days': [1, 2, 3, 4, 5, 6, 7], 'start': '00:00', 'end': '24:00', 'priority': 0},
        {'playlistId': 2, 'days': [1], 'start': '09:00', 'end': '12:00', 'priority': 10},
      ],
    });
    expect(m.activePlaylist(mon10)?.name, 'promo');
    expect(m.activePlaylist(DateTime(2026, 12, 7, 13))?.name, 'default');
  });

  test('срок действия медиа', () {
    final m = MediaInfo.fromJson({
      'id': 1,
      'type': 'image',
      'size': 1,
      'sha256': 'x',
      'ext': '.png',
      'expiresAt': '2026-12-08T15:00:00.000Z',
    });
    expect(m.isExpired(DateTime.utc(2026, 12, 8, 14, 59)), isFalse);
    expect(m.isExpired(DateTime.utc(2026, 12, 8, 15, 0)), isTrue);
    expect(MediaInfo.fromJson({'id': 2, 'type': 'video', 'size': 1, 'sha256': 'x'}).isExpired(DateTime.now()), isFalse);
  });
}
