import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import 'autostart.dart';
import 'controller.dart';
import 'discovery.dart';
import 'exit_menu.dart';
import 'kiosk.dart';
import 'notice_bar.dart';
import 'playlist_player.dart';

class TveasyApp extends StatefulWidget {
  const TveasyApp({super.key});

  @override
  State<TveasyApp> createState() => _TveasyAppState();
}

class _TveasyAppState extends State<TveasyApp> {
  final controller = PlayerController();

  /// Сенсорный экран (телефон, планшет): 5 касаний за 3 секунды открывают настройки.
  static const _tapsToOpen = 5;
  static const _tapWindow = Duration(seconds: 3);
  final _taps = <DateTime>[];
  String? _tapHint;
  Timer? _hintTimer;
  final _navigator = GlobalKey<NavigatorState>();
  bool _dialogOpen = false;

  void _onTap(PointerDownEvent _) {
    if (controller.phase == Phase.setup) return;
    final now = DateTime.now();
    _taps
      ..removeWhere((t) => now.difference(t) > _tapWindow)
      ..add(now);
    final left = _tapsToOpen - _taps.length;
    if (left <= 0) {
      _taps.clear();
      _showHint(null);
      controller.openSetup();
    } else if (_taps.length >= 3) {
      _showHint('Ещё $left — откроются настройки');
    }
  }

  void _showHint(String? text) {
    _hintTimer?.cancel();
    setState(() => _tapHint = text);
    if (text != null) _hintTimer = Timer(const Duration(milliseconds: 1500), () => _showHint(null));
  }

  @override
  void initState() {
    super.initState();
    HardwareKeyboard.instance.addHandler(_onKey);
    controller.start();
    WidgetsBinding.instance.addPostFrameCallback((_) => _askPermissionOnce());
  }

  Future<T?> _showDialog<T>(Widget dialog) async {
    final context = _navigator.currentContext;
    if (_dialogOpen || context == null) return null;
    setState(() => _dialogOpen = true);
    try {
      return await showDialog<T>(context: context, builder: (_) => dialog);
    } finally {
      if (mounted) {
        setState(() => _dialogOpen = false);
        WidgetsBinding.instance.addPostFrameCallback((_) => _restoreFocus());
      }
    }
  }

  /// Возвращает фокус кнопке экрана, чтобы «ОК» на пульте снова работала.
  /// В настройках не нужно: первым там стоит поле ввода, и открылась бы клавиатура.
  void _restoreFocus() {
    final focus = FocusManager.instance.primaryFocus;
    if (!_dialogOpen && focus is FocusScopeNode && controller.phase != Phase.setup) focus.nextFocus();
  }

  /// Первый запуск на Android 10+: без разрешения плеер не сможет открываться сам.
  Future<void> _askPermissionOnce() async {
    if (!AutoStart.supported) return;
    try {
      if (!await AutoStart.shouldAsk() || _dialogOpen || _navigator.currentContext == null) return;
      final agreed = await _showDialog<bool>(const AutoStartDialog());
      // Отмечаем после ответа: если Android пересоздал экран плеера вместе с открытым вопросом, он появится снова.
      await AutoStart.setAsked();
      if (agreed == true) await _requestPermission();
    } catch (e) {
      debugPrint('Автозапуск: $e');
    }
  }

  Future<void> _requestPermission() async {
    if (!await AutoStart.openPermissionSettings()) await _showDialog<void>(const AdbPermissionDialog());
  }

  /// «Назад»: в режиме киоска — как раньше, иначе меню вместо закрытия плеера.
  Future<void> _onBack() async {
    if (_dialogOpen) return;
    AutoStartStatus status;
    try {
      status = await AutoStart.status();
    } catch (_) {
      status = AutoStartStatus.unavailable;
    }
    if (!status.available) {
      await SystemNavigator.pop();
      return;
    }
    switch (await _showDialog<ExitChoice>(ExitMenu(status: status))) {
      case ExitChoice.settings:
        controller.openSetup();
      case ExitChoice.permission:
        await _requestPermission();
      case ExitChoice.exit:
        await AutoStart.exit();
      case ExitChoice.resume:
        controller.closeSetup();
      case null:
        break;
    }
  }

  @override
  void dispose() {
    HardwareKeyboard.instance.removeHandler(_onKey);
    _hintTimer?.cancel();
    controller.dispose();
    super.dispose();
  }

  /// Меню на пульте, F2 или S на клавиатуре открывают настройки (на сенсорном экране — 5 касаний).
  /// Глобальный обработчик не забирает фокус у полей ввода и кнопок.
  bool _onKey(KeyEvent e) {
    if (e is! KeyDownEvent || _dialogOpen || controller.phase == Phase.setup) return false;
    final k = e.logicalKey;
    if (k == LogicalKeyboardKey.contextMenu || k == LogicalKeyboardKey.f2 || k == LogicalKeyboardKey.keyS) {
      controller.openSetup();
      return true;
    }
    return false;
  }

  Widget _handleBack(Widget child) => PopScope(
        canPop: !AutoStart.supported,
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop) _onBack();
        },
        child: child,
      );

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      title: 'TVEasy Player',
      navigatorKey: _navigator,
      theme: ThemeData(brightness: Brightness.dark, colorSchemeSeed: Colors.blue, useMaterial3: true),
      home: _handleBack(MouseRegion(
        cursor: SystemMouseCursors.none,
        child: Scaffold(
          backgroundColor: Colors.black,
          // Listener не перехватывает касания: кнопки и поля ввода работают как обычно.
          body: Listener(
            behavior: HitTestBehavior.translucent,
            onPointerDown: _onTap,
            child: Stack(
              fit: StackFit.expand,
              children: [
                // Пока открыт диалог, экран под ним меняется (сервер нашёлся и т. п.):
                // его кнопки не должны забирать фокус пульта у диалога.
                ExcludeFocus(
                  excluding: _dialogOpen,
                  child: ListenableBuilder(listenable: controller, builder: (context, _) => _body()),
                ),
                if (_tapHint != null)
                  Positioned(
                    left: 0,
                    right: 0,
                    bottom: 40,
                    child: Center(
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 10),
                        decoration: BoxDecoration(color: Colors.black87, borderRadius: BorderRadius.circular(20)),
                        child: Text(_tapHint!, style: const TextStyle(color: Colors.white, fontSize: 16)),
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ),
      )),
    );
  }

  Widget _body() {
    final c = controller;
    switch (c.phase) {
      case Phase.loading:
        return const SizedBox.shrink();
      case Phase.searching:
        return _SearchScreen(
          servers: c.found,
          onPick: (s) => c.setServer(s.url, serverId: s.id),
          onManual: c.openSetup,
          code: c.portalCode,
          error: c.portalError,
        );
      case Phase.setup:
        return SetupScreen(
          initial: c.serverUrl ?? 'http://',
          onSubmit: c.setServer,
          servers: c.found,
          onPick: (s) => c.setServer(s.url, serverId: s.id),
          onSearch: c.openSearch,
        );
      case Phase.connecting:
        return _Message(
          title: 'Подключение к серверу…',
          lines: [c.serverUrl ?? '', if (c.lastError != null) c.lastError!],
          onSettings: c.openSetup,
        );
      case Phase.pairing:
        return _Message(
          title: c.pairCode ?? '',
          big: true,
          lines: [
            'В админке: Экраны → «Ожидают подключения» → Добавить',
            'или введите код в поле «Код с экрана»',
            c.serverUrl ?? '',
          ],
          onSettings: c.openSetup,
        );
      case Phase.playing:
        final m = c.manifest;
        final p = c.active;
        if (m == null || p == null) {
          return WithNotice(
            notice: m?.notice,
            child: _Message(title: m?.displayName ?? '', lines: const ['Нет контента по расписанию']),
          );
        }
        return WithNotice(
          notice: m.notice,
          child: PlaylistPlayer(key: ValueKey('${m.version}/${p.id}'), playlist: p, manifest: m, cache: c.cache),
        );
    }
  }
}

class _Message extends StatelessWidget {
  const _Message({required this.title, this.lines = const [], this.big = false, this.onSettings});

  final String title;
  final List<String> lines;
  final bool big;
  final VoidCallback? onSettings;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(48),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              title,
              textAlign: TextAlign.center,
              style: big ? t.displayLarge?.copyWith(fontWeight: FontWeight.bold, letterSpacing: 16) : t.headlineMedium,
            ),
            const SizedBox(height: 24),
            for (final l in lines)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Text(l, textAlign: TextAlign.center, style: t.titleMedium?.copyWith(color: Colors.white60)),
              ),
            if (onSettings != null) ...[
              const SizedBox(height: 24),
              OutlinedButton(autofocus: true, onPressed: onSettings, child: const Text('Сменить сервер')),
            ],
          ],
        ),
      ),
    );
  }
}

/// Первый запуск: поиск сервера в сети. Найден один — контроллер подключается сам.
class _SearchScreen extends StatelessWidget {
  const _SearchScreen({required this.servers, required this.onPick, required this.onManual, this.code, this.error});

  final List<FoundServer> servers;
  final void Function(FoundServer) onPick;
  final VoidCallback onManual;

  /// Код от портала для подключения к серверу в другой сети.
  final String? code;
  final String? error;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final muted = t.titleMedium?.copyWith(color: Colors.white60);
    final several = servers.length > 1;
    return Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 560),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (!several && code != null) ...[
              Text('Код для подключения', textAlign: TextAlign.center, style: t.headlineMedium),
              const SizedBox(height: 16),
              FittedBox(
                child: Text(
                  '${code!.substring(0, 4)}-${code!.substring(4)}',
                  style: t.displayLarge?.copyWith(fontWeight: FontWeight.bold, letterSpacing: 8),
                ),
              ),
              const SizedBox(height: 16),
              Text(
                'Введите его в админке вашего сервера: Экраны → Добавить экран',
                textAlign: TextAlign.center,
                style: muted,
              ),
              const SizedBox(height: 8),
              Text(
                error ?? 'Если сервер появится в этой же сети, плеер подключится к нему сам.',
                textAlign: TextAlign.center,
                style: error == null ? muted : muted?.copyWith(color: Colors.orangeAccent),
              ),
            ] else if (!several) ...[
              const Center(child: SizedBox(width: 48, height: 48, child: CircularProgressIndicator())),
              const SizedBox(height: 32),
              Text('Поиск сервера в сети…', textAlign: TextAlign.center, style: t.headlineMedium),
              const SizedBox(height: 16),
              Text(
                'Если сервера в этой сети нет, здесь появится код для подключения.',
                textAlign: TextAlign.center,
                style: muted,
              ),
              if (error != null) ...[
                const SizedBox(height: 8),
                Text(error!, textAlign: TextAlign.center, style: muted?.copyWith(color: Colors.orangeAccent)),
              ],
            ] else ...[
              Text('Найдено несколько серверов', textAlign: TextAlign.center, style: t.headlineMedium),
              const SizedBox(height: 8),
              Text('Выберите, к какому подключиться', textAlign: TextAlign.center, style: muted),
              const SizedBox(height: 24),
              _ServerList(servers: servers, onPick: onPick, autofocus: true),
            ],
            const SizedBox(height: 32),
            OutlinedButton(autofocus: !several, onPressed: onManual, child: const Text('Ввести адрес вручную')),
          ],
        ),
      ),
    );
  }
}

class _ServerList extends StatelessWidget {
  const _ServerList({required this.servers, required this.onPick, this.autofocus = false});

  final List<FoundServer> servers;
  final void Function(FoundServer) onPick;
  final bool autofocus;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final (i, s) in servers.indexed)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: FilledButton.tonal(
              autofocus: autofocus && i == 0,
              onPressed: () => onPick(s),
              style: FilledButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 14, horizontal: 16)),
              child: Column(
                children: [
                  Text(s.name, style: const TextStyle(fontSize: 18)),
                  Text(s.url, style: const TextStyle(fontSize: 13, color: Colors.white60)),
                ],
              ),
            ),
          ),
      ],
    );
  }
}

class SetupScreen extends StatefulWidget {
  const SetupScreen({
    super.key,
    required this.initial,
    required this.onSubmit,
    this.servers = const [],
    this.onPick,
    this.onSearch,
  });

  final String initial;
  final Future<void> Function(String url) onSubmit;

  /// Серверы, найденные в сети: выбрать одним нажатием вместо ввода адреса.
  final List<FoundServer> servers;
  final void Function(FoundServer)? onPick;

  /// Вернуться к автопоиску и коду вместо ввода адреса.
  final VoidCallback? onSearch;

  @override
  State<SetupScreen> createState() => _SetupScreenState();
}

class _SetupScreenState extends State<SetupScreen> {
  late final _text = TextEditingController(text: widget.initial);
  String? _error;
  KioskStatus? _kiosk;
  final _kioskToggleFocus = FocusNode();
  late final bool _hasAddress = Uri.tryParse(widget.initial)?.host.isNotEmpty ?? false;

  @override
  void initState() {
    super.initState();
    _loadKiosk();
  }

  Future<void> _loadKiosk() async {
    if (!Kiosk.supported) return;
    try {
      final s = await Kiosk.status();
      if (mounted) setState(() => _kiosk = s);
    } catch (_) {}
  }

  Future<void> _kioskAction(Future<void> Function() action) async {
    try {
      await action();
    } catch (e) {
      if (mounted) setState(() => _error = 'Киоск: $e');
    }
    await _loadKiosk();
    // Кнопка сменилась — оставляем фокус на ней, чтобы следующее нажатие
    // на пульте не попало в соседнюю кнопку.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && _kioskToggleFocus.canRequestFocus) _kioskToggleFocus.requestFocus();
    });
  }

  Future<void> _confirmRemoveOwner() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Снять права владельца устройства?'),
        content: const Text(
          'Режим киоска перестанет работать. Вернуть права можно только заново через adb '
          'на сброшенной приставке.',
        ),
        actions: [
          TextButton(autofocus: true, onPressed: () => Navigator.pop(context, false), child: const Text('Отмена')),
          TextButton(onPressed: () => Navigator.pop(context, true), child: const Text('Снять права')),
        ],
      ),
    );
    if (ok == true) await _kioskAction(Kiosk.removeOwner);
  }

  Widget _kioskSection(BuildContext context) {
    final k = _kiosk;
    if (k == null) return const SizedBox.shrink();
    final muted = Theme.of(context).textTheme.bodyMedium?.copyWith(color: Colors.white60);
    if (!k.deviceOwner) {
      return Text(
        'Режим киоска недоступен: плеер не назначен владельцем устройства (см. README).',
        style: muted,
        textAlign: TextAlign.center,
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          k.enabled ? 'Режим киоска включён${k.locked ? '' : ' (закрепление не активно)'}' : 'Режим киоска выключен',
          style: muted,
          textAlign: TextAlign.center,
        ),
        const SizedBox(height: 8),
        if (k.enabled)
          OutlinedButton(
            focusNode: _kioskToggleFocus,
            onPressed: () => _kioskAction(Kiosk.disable),
            child: const Text('Выключить режим киоска'),
          )
        else ...[
          OutlinedButton(
            focusNode: _kioskToggleFocus,
            onPressed: () => _kioskAction(Kiosk.enable),
            child: const Text('Включить режим киоска'),
          ),
          const SizedBox(height: 8),
          TextButton(
            onPressed: _confirmRemoveOwner,
            child: const Text('Снять права владельца устройства'),
          ),
        ],
      ],
    );
  }

  @override
  void dispose() {
    _kioskToggleFocus.dispose();
    _text.dispose();
    super.dispose();
  }

  void _submit() {
    final url = _text.text.trim();
    final uri = Uri.tryParse(url);
    if (uri == null || !(uri.scheme == 'http' || uri.scheme == 'https') || uri.host.isEmpty) {
      setState(() => _error = 'Пример: http://192.168.1.10:8080');
      return;
    }
    widget.onSubmit(url);
  }

  @override
  Widget build(BuildContext context) {
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(24),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 560),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (widget.servers.isNotEmpty && widget.onPick != null) ...[
                Text('Найдены в сети', style: Theme.of(context).textTheme.headlineMedium),
                const SizedBox(height: 16),
                _ServerList(servers: widget.servers, onPick: widget.onPick!),
                const SizedBox(height: 24),
              ],
              Text('Адрес сервера', style: Theme.of(context).textTheme.headlineMedium),
              const SizedBox(height: 24),
              TextField(
                controller: _text,
                // Пустой адрес — сразу вводим; заданный — фокус на кнопке, без клавиатуры.
                autofocus: !_hasAddress,
                keyboardType: TextInputType.url,
                decoration: InputDecoration(border: const OutlineInputBorder(), errorText: _error),
                onSubmitted: (_) => _submit(),
              ),
              const SizedBox(height: 16),
              FilledButton(autofocus: _hasAddress, onPressed: _submit, child: const Text('Подключить')),
              if (widget.onSearch != null) ...[
                const SizedBox(height: 8),
                OutlinedButton(onPressed: widget.onSearch, child: const Text('Найти сервер или получить код')),
              ],
              const SizedBox(height: 32),
              const AutoStartSection(),
              _kioskSection(context),
            ],
          ),
        ),
      ),
    );
  }
}
