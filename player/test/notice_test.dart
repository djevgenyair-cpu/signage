import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:tveasy_player/src/models.dart';
import 'package:tveasy_player/src/notice_bar.dart';

class _Show extends StatefulWidget {
  const _Show();
  static int started = 0;
  @override
  State<_Show> createState() => _ShowState();
}

class _ShowState extends State<_Show> {
  @override
  void initState() {
    super.initState();
    _Show.started++;
  }

  @override
  Widget build(BuildContext context) => const SizedBox.expand();
}

void main() {
  const text = 'Срок лицензии TVEasy истёк. Необходимо оплатить подписку';
  Widget app(String? notice) => MaterialApp(home: Scaffold(body: WithNotice(notice: notice, child: const _Show())));

  testWidgets('строка появляется и исчезает, показ не перезапускается', (tester) async {
    await tester.pumpWidget(app(null));
    expect(find.text(text), findsNothing);
    await tester.pumpWidget(app(text));
    expect(find.text(text), findsOneWidget);
    await tester.pumpWidget(app(null));
    expect(find.text(text), findsNothing);
    expect(_Show.started, 1);
  });

  testWidgets('строка внизу и занимает малую часть экрана, в том числе вертикального', (tester) async {
    addTearDown(tester.view.reset);
    tester.view.devicePixelRatio = 1;
    for (final size in const [Size(1920, 1080), Size(1080, 1920), Size(960, 540)]) {
      tester.view.physicalSize = size;
      await tester.pumpWidget(app(text));
      final bar = tester.getRect(find.ancestor(of: find.text(text), matching: find.byType(ColoredBox)).first);
      expect(bar.bottom, size.height);
      expect(bar.width, size.width);
      expect(bar.height, lessThan(size.height * 0.15));
    }
  });

  test('старый сервер не присылает notice', () {
    final json = <String, dynamic>{'version': 'v', 'displayName': 'x', 'playlists': [], 'media': [], 'schedule': []};
    expect(Manifest.fromJson(json).notice, isNull);
    expect(Manifest.fromJson({...json, 'notice': text}).notice, text);
  });
}
