import 'package:flutter/widgets.dart';

import 'screens/home_shell_web.dart';

class NiyoAdsApp extends StatelessWidget {
  const NiyoAdsApp({super.key});

  @override
  Widget build(BuildContext context) {
    return WidgetsApp(
      color: const Color(0xFF050E0A),
      builder: (context, child) => const HomeShell(),
    );
  }
}
