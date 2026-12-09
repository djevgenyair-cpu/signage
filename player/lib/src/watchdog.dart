import 'dart:async';
import 'dart:io';

/// Связь плеера со сторожем, который перезапускает его при сбое или зависании.
///
/// Плеер раз в [interval] подаёт «пульс» из главного потока: если интерфейс
/// завис, таймер не срабатывает, пульс пропадает, и сторож перезапускает плеер.
///
/// * Windows: пульс — время изменения файла `%LOCALAPPDATA%\SignagePlayer\player.heartbeat`,
///   его читает `signage_watchdog.exe`. Сторожа можно закрыть (значок в трее) —
///   тогда плеер просто работает без перезапусков.
/// * Linux: пульс отправляется в systemd (`WATCHDOG=1`), если плеер запущен
///   службой `signage-player.service` с `WatchdogSec`.
/// * macOS: пульс — файл `~/Library/Application Support/SignagePlayer/player.heartbeat`,
///   его проверяет агент launchd `com.simplesignage.signage-player.hangcheck`.
class Watchdog {
  Watchdog._();

  static const interval = Duration(seconds: 5);

  static Timer? _timer;
  static Directory? _dir;

  static void start() {
    if (_timer != null) return;
    if (Platform.isWindows) {
      final base = Platform.environment['LOCALAPPDATA'];
      if (base == null) return;
      _dir = Directory('$base\\SignagePlayer');
      try {
        _dir!.createSync(recursive: true);
      } catch (_) {
        return;
      }
    } else if (Platform.isMacOS) {
      final home = Platform.environment['HOME'];
      if (home == null) return;
      _dir = Directory('$home/Library/Application Support/SignagePlayer');
      try {
        _dir!.createSync(recursive: true);
      } catch (_) {
        return;
      }
    } else if (Platform.isLinux) {
      if (Platform.environment['NOTIFY_SOCKET'] == null) return;
      _notify('READY=1');
    } else {
      return;
    }
    _beat();
    _timer = Timer.periodic(interval, (_) => _beat());
  }

  static void _beat() {
    if (_dir != null) {
      try {
        File('${_dir!.path}${Platform.pathSeparator}player.heartbeat')
            .writeAsStringSync(DateTime.now().toIso8601String());
      } catch (_) {}
    } else {
      _notify('WATCHDOG=1');
    }
  }

  static void _notify(String state) {
    // --pid: сообщение засчитывается главному процессу службы (NotifyAccess=all).
    Process.run('systemd-notify', ['--pid=$pid', state]).catchError((_) => ProcessResult(0, 1, '', ''));
  }
}
