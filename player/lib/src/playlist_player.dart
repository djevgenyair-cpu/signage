import 'dart:async';
import 'dart:io';

import 'package:material_ui/material_ui.dart';
import 'package:media_kit/media_kit.dart' hide Playlist;
import 'package:media_kit_video/media_kit_video.dart';

import 'cache.dart';
import 'models.dart';

/// Проигрывает плейлист по кругу. Один экземпляр Player используется
/// для всех видео, картинки рисуются поверх него.
class PlaylistPlayer extends StatefulWidget {
  const PlaylistPlayer({super.key, required this.playlist, required this.manifest, required this.cache});

  final Playlist playlist;
  final Manifest manifest;
  final MediaCache cache;

  @override
  State<PlaylistPlayer> createState() => _PlaylistPlayerState();
}

class _PlaylistPlayerState extends State<PlaylistPlayer> {
  static const _defaultImageSeconds = 10;

  /// Если видео не стартовало за это время — пропускаем его.
  static const _videoStartTimeout = Duration(seconds: 15);
  static const _videoGrace = Duration(seconds: 5);

  late final Player _player = Player();
  late final VideoController _video = VideoController(_player);
  final _subs = <StreamSubscription<Object?>>[];
  Timer? _timer;
  int _index = -1;
  MediaInfo? _current;
  File? _currentFile;
  int? _customDuration;

  @override
  void initState() {
    super.initState();
    _subs.add(_player.stream.completed.listen((done) {
      if (done && (_current?.isVideo ?? false)) _next();
    }));
    // Сторожевой таймер: как только известна длительность видео, ждём не дольше её + запас.
    _subs.add(_player.stream.duration.listen((d) {
      if (_current?.isVideo == true && _customDuration == null && d > Duration.zero) {
        _schedule(d + _videoGrace);
      }
    }));
    _subs.add(_player.stream.error.listen((e) {
      debugPrint('Ошибка воспроизведения: $e');
      if (_current?.isVideo ?? false) _schedule(const Duration(seconds: 2));
    }));
    _applyVolume();
    _next();
  }

  void _applyVolume() => _player.setVolume(widget.manifest.muted ? 0 : 100);

  @override
  void didUpdateWidget(PlaylistPlayer old) {
    super.didUpdateWidget(old);
    if (old.manifest.muted != widget.manifest.muted) _applyVolume();
  }

  /// Элементы, файлы которых уже есть в кэше и срок действия не истёк.
  List<PlaylistItem> _playable() {
    final now = DateTime.now();
    return widget.playlist.items.where((i) {
      final m = widget.manifest.mediaById[i.mediaId];
      return m != null && !m.isExpired(now) && widget.cache.has(m);
    }).toList();
  }

  void _schedule(Duration d) {
    _timer?.cancel();
    _timer = Timer(d, _next);
  }

  void _next() {
    _timer?.cancel();
    if (!mounted) return;
    final items = _playable();
    if (items.isEmpty) {
      _player.stop();
      setState(() {
        _current = null;
        _currentFile = null;
      });
      _schedule(const Duration(seconds: 5));
      return;
    }

    _index = (_index + 1) % items.length;
    final item = items[_index];
    final media = widget.manifest.mediaById[item.mediaId]!;
    final file = widget.cache.fileFor(media);
    final custom = (item.duration != null && item.duration! > 0) ? item.duration : null;
    _customDuration = custom;

    setState(() {
      _current = media;
      _currentFile = file;
    });

    if (media.isVideo) {
      _player.open(Media(file.path));
      // Ни одно видео не должно «повесить» экран: если оно не стартует или
      // не сообщит о завершении, сработает таймер и включится следующий элемент.
      _schedule(custom != null ? Duration(seconds: custom) : _videoStartTimeout);
    } else {
      _player.stop();
      _schedule(Duration(seconds: custom ?? _defaultImageSeconds));
    }
  }

  @override
  void dispose() {
    _timer?.cancel();
    for (final s in _subs) {
      s.cancel();
    }
    _player.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final current = _current;
    final file = _currentFile;
    return ColoredBox(
      color: Colors.black,
      child: Stack(
        fit: StackFit.expand,
        children: [
          Video(controller: _video, controls: NoVideoControls, fill: Colors.black),
          AnimatedSwitcher(
            duration: const Duration(milliseconds: 500),
            child: (current != null && !current.isVideo && file != null)
                ? Image.file(
                    file,
                    key: ValueKey(file.path),
                    fit: BoxFit.contain,
                    width: double.infinity,
                    height: double.infinity,
                    gaplessPlayback: true,
                    errorBuilder: (_, __, ___) => const SizedBox.shrink(),
                  )
                : const SizedBox.shrink(key: ValueKey('none')),
          ),
        ],
      ),
    );
  }
}
