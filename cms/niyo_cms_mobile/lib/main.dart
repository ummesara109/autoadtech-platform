import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_foreground_task/flutter_foreground_task.dart';

import 'app.dart' if (dart.library.html) 'app_web.dart';
import 'config/app_config.dart';
import 'web/web_redirect.dart'
    if (dart.library.html) 'web/web_redirect_web.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await AppConfig.loadRuntime();
  if (redirectToCmsPwaInWebBrowser()) {
    return;
  }
  if (!kIsWeb) {
    // Port between UI isolate and Android FGS task handler.
    FlutterForegroundTask.initCommunicationPort();
  }
  runApp(const NiyoAdsApp());
}
