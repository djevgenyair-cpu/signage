import 'dart:io';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:media_kit/media_kit.dart';
import 'package:wakelock_plus/wakelock_plus.dart';
import 'package:window_manager/window_manager.dart';

import 'src/app.dart';
import 'src/watchdog.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  MediaKit.ensureInitialized();

  if (Platform.isWindows || Platform.isLinux || Platform.isMacOS) {
    final window = WindowManager.instance.getCurrent();
    if (window != null) {
      window.title = 'Signage Player';
      window.titleBarStyle = TitleBarStyle.hidden;
      window.isFullScreen = true;
      window.show();
      window.focus();
    }
  } else {
    await SystemChrome.setEnabledSystemUIMode(SystemUiMode.immersiveSticky);
  }

  try {
    await WakelockPlus.enable();
  } catch (_) {
    // На некоторых системах блокировка сна недоступна — не критично.
  }

  runApp(const SignageApp());
  Watchdog.start();
}
