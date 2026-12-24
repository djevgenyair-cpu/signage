import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:signage_player/src/autostart.dart';
import 'package:signage_player/src/exit_menu.dart';

void main() {
  const active = AutoStartStatus(available: true, enabled: true, permission: true);
  const noPermission = AutoStartStatus(available: true, enabled: true, permission: false);

  Future<Future<ExitChoice?>> open(WidgetTester tester, AutoStartStatus status) async {
    late BuildContext context;
    await tester.pumpWidget(MaterialApp(home: Builder(builder: (c) {
      context = c;
      return const SizedBox();
    })));
    final result = showDialog<ExitChoice>(context: context, builder: (_) => ExitMenu(status: status));
    await tester.pumpAndSettle();
    return result;
  }

  testWidgets('с пульта: «ОК» сразу продолжает показ, а «Выйти» — последний пункт', (tester) async {
    var result = await open(tester, active);
    await tester.sendKeyEvent(LogicalKeyboardKey.select);
    await tester.pumpAndSettle();
    expect(await result, ExitChoice.resume);

    result = await open(tester, active);
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
    await tester.pump();
    await tester.sendKeyEvent(LogicalKeyboardKey.select);
    await tester.pumpAndSettle();
    expect(await result, ExitChoice.exit);
  });

  testWidgets('меню само закрывается, и показ продолжается', (tester) async {
    final result = await open(tester, active);
    await tester.pump(ExitMenu.timeout);
    await tester.pumpAndSettle();
    expect(find.byType(ExitMenu), findsNothing);
    expect(await result, isNull);
  });

  testWidgets('без разрешения меню предлагает его выдать', (tester) async {
    await open(tester, noPermission);
    expect(find.text('Разрешить автозапуск'), findsOneWidget);
    expect(find.textContaining('30 секунд'), findsNothing);
    await tester.pump(ExitMenu.timeout);
    await tester.pumpAndSettle();
  });
}
