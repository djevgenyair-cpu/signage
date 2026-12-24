import 'dart:async';

import 'package:material_ui/material_ui.dart';

import 'autostart.dart';

enum ExitChoice { resume, settings, permission, exit }

/// Диалог, который сам закрывается: показ не должен остановиться из-за случайного нажатия.
class _TimedDialog extends StatefulWidget {
  const _TimedDialog({required this.timeout, required this.child});

  final Duration timeout;
  final Widget child;

  @override
  State<_TimedDialog> createState() => _TimedDialogState();
}

class _TimedDialogState extends State<_TimedDialog> {
  late final Timer _timer = Timer(widget.timeout, () {
    if (mounted) Navigator.pop(context);
  });

  @override
  void initState() {
    super.initState();
    _timer; // запускаем отсчёт
  }

  @override
  void dispose() {
    _timer.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.child;
}

/// Меню по кнопке «Назад» (без режима киоска).
class ExitMenu extends StatelessWidget {
  const ExitMenu({super.key, required this.status});

  static const timeout = Duration(seconds: 20);

  final AutoStartStatus status;

  @override
  Widget build(BuildContext context) {
    void pick(ExitChoice c) => Navigator.pop(context, c);
    const gap = SizedBox(height: 8);
    return _TimedDialog(
      timeout: timeout,
      child: AlertDialog(
        title: const Text('TVIZION Player'),
        content: SizedBox(
          width: 420,
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                FilledButton(
                  autofocus: true,
                  onPressed: () => pick(ExitChoice.resume),
                  child: const Text('Продолжить показ'),
                ),
                gap,
                OutlinedButton(onPressed: () => pick(ExitChoice.settings), child: const Text('Настройки плеера')),
                gap,
                if (status.enabled && !status.permission) ...[
                  OutlinedButton(
                    onPressed: () => pick(ExitChoice.permission),
                    child: const Text('Разрешить автозапуск'),
                  ),
                  gap,
                ],
                OutlinedButton(onPressed: () => pick(ExitChoice.exit), child: const Text('Выйти из плеера')),
                if (status.active) ...[
                  const SizedBox(height: 16),
                  const Text(
                    'После выхода плеер не откроется сам до перезагрузки приставки. '
                    'Если нажать «Домой», он вернётся через 30 секунд.',
                    textAlign: TextAlign.center,
                    style: TextStyle(color: Colors.white60),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Предложение выдать разрешение при первом запуске.
class AutoStartDialog extends StatelessWidget {
  const AutoStartDialog({super.key});

  @override
  Widget build(BuildContext context) {
    return _TimedDialog(
      timeout: const Duration(minutes: 1),
      child: AlertDialog(
        title: const Text('Включить автозапуск?'),
        content: const Text(
          'Чтобы плеер сам открывался после включения приставки, разрешите ему '
          'показ «Поверх других приложений». На следующем экране включите переключатель '
          'у TVIZION Player и вернитесь кнопкой «Назад». Потом один раз перезагрузите приставку '
          'через её настройки, не выключая из розетки, чтобы разрешение сохранилось.',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Не сейчас')),
          FilledButton(autofocus: true, onPressed: () => Navigator.pop(context, true), child: const Text('Открыть')),
        ],
      ),
    );
  }
}

/// На приставке нет системного экрана разрешения.
class AdbPermissionDialog extends StatelessWidget {
  const AdbPermissionDialog({super.key});

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Разрешение выдаётся с компьютера'),
      content: const Text(
        'На этой приставке нет экрана с нужным разрешением. '
        'Подключитесь к ней через adb и выполните:\n\n${AutoStart.adbCommand}',
      ),
      actions: [FilledButton(autofocus: true, onPressed: () => Navigator.pop(context), child: const Text('Понятно'))],
    );
  }
}
