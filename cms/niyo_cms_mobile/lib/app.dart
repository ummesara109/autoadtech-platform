import 'package:material_ui/material_ui.dart';

import 'screens/home_shell.dart'
    if (dart.library.html) 'screens/home_shell_web.dart';

class NiyoAdsApp extends StatelessWidget {
  const NiyoAdsApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'NiyoAds',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        colorScheme: ColorScheme.fromSeed(
          seedColor: const Color(0xFF0B5FFF),
          brightness: Brightness.light,
        ),
        useMaterial3: true,
      ),
      home: const HomeShell(),
    );
  }
}
