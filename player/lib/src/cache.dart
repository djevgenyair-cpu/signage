import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:path_provider/path_provider.dart';

import 'api.dart';
import 'models.dart';

/// Локальный кэш: файлы медиа и последний полученный манифест.
/// Благодаря ему плеер продолжает показ без сети и после перезагрузки.
class MediaCache {
  MediaCache._(this.root, this.mediaDir);

  final Directory root;
  final Directory mediaDir;

  static Future<MediaCache> open() async => at(await getApplicationSupportDirectory());

  /// Кэш в указанной папке (используется в тестах).
  static Future<MediaCache> at(Directory base) async {
    final media = Directory('${base.path}${Platform.pathSeparator}media');
    await media.create(recursive: true);
    return MediaCache._(base, media);
  }

  File get _manifestFile => File('${root.path}${Platform.pathSeparator}manifest.json');

  File fileFor(MediaInfo m) =>
      File('${mediaDir.path}${Platform.pathSeparator}${m.id}_${m.sha256.substring(0, 16)}${m.ext}');

  bool has(MediaInfo m) {
    final f = fileFor(m);
    return f.existsSync() && f.lengthSync() == m.size;
  }

  Future<Manifest?> loadManifest() async {
    try {
      if (!await _manifestFile.exists()) return null;
      return Manifest.fromJson(jsonDecode(await _manifestFile.readAsString()) as Map<String, dynamic>);
    } catch (e) {
      debugPrint('Не удалось прочитать сохранённый манифест: $e');
      return null;
    }
  }

  Future<void> saveManifest(Map<String, dynamic> json) async {
    final tmp = File('${_manifestFile.path}.tmp');
    await tmp.writeAsString(jsonEncode(json), flush: true);
    await tmp.rename(_manifestFile.path);
  }

  /// Докачивает недостающие файлы и удаляет ненужные.
  /// Бросает исключение, если хоть один файл не удалось скачать, —
  /// тогда плеер остаётся на старом манифесте и попробует позже.
  Future<void> sync(Manifest manifest, Api api) async {
    for (final m in manifest.media) {
      if (has(m)) continue;
      final dest = fileFor(m);
      final part = File('${dest.path}.part');
      await api.download(m.id, part);
      final digest = await sha256.bind(part.openRead()).first;
      if (digest.toString() != m.sha256) {
        await part.delete();
        throw Exception('Контрольная сумма файла ${m.id} не совпала');
      }
      await part.rename(dest.path);
    }

    final keep = manifest.media.map((m) => fileFor(m).path).toSet();
    await for (final entity in mediaDir.list()) {
      if (entity is File && !keep.contains(entity.path)) {
        try {
          await entity.delete();
        } catch (_) {
          // Файл может быть занят проигрывателем — удалим в следующий раз.
        }
      }
    }
  }
}
