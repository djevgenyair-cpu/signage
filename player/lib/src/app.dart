import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import 'controller.dart';
import 'kiosk.dart';
import 'playlist_player.dart';

class SignageApp extends StatefulWidget {
  const SignageApp({super.key});

  @override
  State<SignageApp> createState() => _SignageAppState();
}

class _SignageAppState extends State<SignageApp> {
  final controller = PlayerController();

  /// Сенсорный экран (телефон, планшет): 5 касаний за 3 секунды открывают настройки.
  static const _tapsToOpen = 5;
  static const _tapWindow = Duration(seconds: 3);
  final _taps = <DateTime>[];
  String? _tapHint;
  Timer? _hintTimer;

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
    if (e is! KeyDownEvent || controller.phase == Phase.setup) return false;
    final k = e.logicalKey;
    if (k == LogicalKeyboardKey.contextMenu || k == LogicalKeyboardKey.f2 || k == LogicalKeyboardKey.keyS) {
      controller.openSetup();
      return true;
    }
    return false;
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      title: 'Signage Player',
      theme: ThemeData(brightness: Brightness.dark, colorSchemeSeed: Colors.blue, useMaterial3: true),
      home: MouseRegion(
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
                ListenableBuilder(listenable: controller, builder: (context, _) => _body()),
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
      ),
    );
  }

  Widget _body() {
    final c = controller;
    switch (c.phase) {
      case Phase.loading:
        return const SizedBox.shrink();
      case Phase.setup:
        return SetupScreen(initial: c.serverUrl ?? 'http://', onSubmit: c.setServer);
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
          lines: ['Введите этот код в админке: Экраны → Добавить экран', c.serverUrl ?? ''],
          onSettings: c.openSetup,
        );
      case Phase.playing:
        final m = c.manifest;
        final p = c.active;
        if (m == null || p == null) {
          return _Message(title: m?.displayName ?? '', lines: const ['Нет контента по расписанию']);
        }
        return PlaylistPlayer(key: ValueKey('${m.version}/${p.id}'), playlist: p, manifest: m, cache: c.cache);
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
              style: big
                  ? t.displayLarge?.copyWith(fontWeight: FontWeight.bold, letterSpacing: 16)
                  : t.headlineMedium,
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

class SetupScreen extends StatefulWidget {
  const SetupScreen({super.key, required this.initial, required this.onSubmit});

  final String initial;
  final Future<void> Function(String url) onSubmit;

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
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 560),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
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
            const SizedBox(height: 32),
            _kioskSection(context),
          ],
        ),
      ),
    );
  }
}
