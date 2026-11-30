import 'package:flutter/widgets.dart';
import 'package:web/web.dart' as web;

import '../config/app_config.dart';

class HomeShell extends StatelessWidget {
  const HomeShell({super.key});

  @override
  Widget build(BuildContext context) {
    return ColoredBox(
      color: const Color(0xFF050E0A),
      child: SafeArea(
        child: SizedBox.expand(
          child: HtmlElementView.fromTagName(
            tagName: 'iframe',
            onElementCreated: (element) {
              final frame = element as web.HTMLIFrameElement
                ..src = AppConfig.resolvedPwaUri.toString()
                ..title = 'NiyoAds CMS'
                ..allow = 'geolocation; autoplay; fullscreen'
                ..allowFullscreen = true;
              frame.style
                ..border = '0'
                ..width = '100%'
                ..height = '100%';
            },
          ),
        ),
      ),
    );
  }
}
