import 'dart:async';
import 'dart:io' show Platform;

import 'package:flutter/foundation.dart';
import 'package:material_ui/material_ui.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';
import 'package:webview_flutter_wkwebview/webview_flutter_wkwebview.dart';

import '../config/app_config.dart';

/// Loads the existing CMS React PWA. Does not own GPS lifecycle.
class CmsWebView extends StatefulWidget {
  const CmsWebView({
    super.key,
    this.onUrlChanged,
    this.onSessionHint,
    this.onNativeMessage,
    this.onServerUrlChanged,
  });

  final ValueChanged<String>? onUrlChanged;

  /// Fired when page finishes a navigation — Phase 4 can poll session here.
  final VoidCallback? onSessionHint;

  /// Messages from the `NiyoAdsNative` JS channel (session hooks).
  final ValueChanged<String>? onNativeMessage;

  /// Fired after the user saves a new CMS server URL from the error pane.
  final VoidCallback? onServerUrlChanged;

  @override
  State<CmsWebView> createState() => CmsWebViewState();
}

class CmsWebViewState extends State<CmsWebView> {
  WebViewController? _controller;
  var _loading = true;
  var _progress = 0;
  String? _error;
  var _unsupported = false;

  bool get isAvailable => _controller != null && !_unsupported;

  WebViewController get controller {
    final c = _controller;
    if (c == null) {
      throw StateError('CMS WebView is not available on this platform');
    }
    return c;
  }

  @override
  void initState() {
    super.initState();
    if (WebViewPlatform.instance == null) {
      _unsupported = true;
      _loading = false;
      return;
    }
    _controller = _createController();
    unawaited(_loadPwa());
  }

  WebViewController _createController() {
    late final PlatformWebViewControllerCreationParams params;
    if (WebViewPlatform.instance is WebKitWebViewPlatform) {
      params = WebKitWebViewControllerCreationParams(
        allowsInlineMediaPlayback: true,
        mediaTypesRequiringUserAction: const <PlaybackMediaTypes>{},
      );
    } else {
      params = const PlatformWebViewControllerCreationParams();
    }

    final controller = WebViewController.fromPlatformCreationParams(params)
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      // Match CMS PWA shell (#050e0a) so brief loads don't look like a blank crash.
      ..setBackgroundColor(const Color(0xFF050E0A))
      ..setNavigationDelegate(
        NavigationDelegate(
          onProgress: (progress) {
            if (!mounted) return;
            setState(() => _progress = progress);
          },
          onPageStarted: (url) {
            if (!mounted) return;
            setState(() {
              _loading = true;
              _error = null;
            });
            widget.onUrlChanged?.call(url);
          },
          onPageFinished: (url) {
            if (!mounted) return;
            setState(() {
              _loading = false;
              _progress = 100;
            });
            widget.onUrlChanged?.call(url);
            widget.onSessionHint?.call();
            unawaited(_detectTunnelFailurePage());
          },
          onWebResourceError: (error) {
            // Ignore subframe / favicon noise; surface main-frame failures.
            if (error.isForMainFrame == false) return;
            if (!mounted) return;
            setState(() {
              _loading = false;
              _error =
                  'Could not load CMS PWA (${error.errorCode}): ${error.description}';
            });
          },
          onNavigationRequest: (request) {
            final uri = Uri.tryParse(request.url);
            if (uri == null) return NavigationDecision.prevent;
            // Keep navigation inside the CMS origin (and same-host API paths).
            final pwa = AppConfig.resolvedPwaUri;
            if (uri.host.isEmpty ||
                uri.host == pwa.host ||
                _isAllowedCmsHost(uri.host)) {
              return NavigationDecision.navigate;
            }
            // Allow Cloudflare / trycloudflare error pages on the same hop.
            if (uri.host.endsWith('trycloudflare.com') ||
                uri.host.endsWith('cloudflare.com')) {
              return NavigationDecision.navigate;
            }
            return NavigationDecision.prevent;
          },
        ),
      );

    controller.addJavaScriptChannel(
      'NiyoAdsNative',
      onMessageReceived: (message) {
        widget.onNativeMessage?.call(message.message);
      },
    );

    _configurePlatform(controller);
    return controller;
  }

  bool _isAllowedCmsHost(String host) {
    final apiHost = AppConfig.resolvedApiUri.host;
    return host == apiHost ||
        host == 'localhost' ||
        host == '127.0.0.1' ||
        host == '10.0.2.2' ||
        host.endsWith('trycloudflare.com');
  }

  Future<void> _configurePlatform(WebViewController controller) async {
    final platform = controller.platform;
    if (platform is AndroidWebViewController) {
      await platform.setMediaPlaybackRequiresUserGesture(false);
      AndroidWebViewController.enableDebugging(kDebugMode);
      await platform.setGeolocationPermissionsPromptCallbacks(
        onShowPrompt: (request) async {
          // PWA silentGps may request WebView geolocation while page is open.
          // Native background GPS (Phase 5+) does not depend on this.
          return GeolocationPermissionsResponse(allow: true, retain: true);
        },
      );
    } else if (platform is WebKitWebViewController) {
      await platform.setAllowsBackForwardNavigationGestures(true);
    }
  }

  /// Cloudflare quick tunnels return HTTP 200 HTML error pages (1033) that
  /// WebView treats as a successful load — detect and surface a Retry UI.
  Future<void> _detectTunnelFailurePage() async {
    final controller = _controller;
    if (controller == null || !mounted) return;
    try {
      final raw = await controller.runJavaScriptReturningResult(
        "(document.title||'')+' '+(document.body&&document.body.innerText||'')",
      );
      final text = raw.toString().toLowerCase();
      if (text.contains('error 1033') ||
          text.contains('cloudflare tunnel error') ||
          text.contains('unable to resolve') ||
          text.contains('error 502') ||
          text.contains('error 103') ||
          text.contains('tunnel error')) {
        if (!mounted) return;
        setState(() {
          _error = 'CMS server tunnel is offline. Keep the PC online, or set a new server URL.';
        });
      }
    } catch (_) {
      // Ignore JS probe failures on incomplete pages.
    }
  }

  Future<void> _loadPwa() async {
    final controller = _controller;
    if (controller == null) return;
    final uri = AppConfig.resolvedPwaUri;
    setState(() {
      _error = null;
      _loading = true;
    });
    try {
      await controller.loadRequest(uri);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = 'Failed to start CMS WebView: $e';
      });
    }
  }

  Future<void> reload() => _loadPwa();

  Future<void> applyServerUrl(String url) async {
    await AppConfig.setRuntimePwaUrl(url);
    widget.onServerUrlChanged?.call();
    await _loadPwa();
  }

  /// Read CMS session JSON from WebView localStorage (Phase 4 uses this).
  Future<String?> readCmsSessionJson() async {
    final controller = _controller;
    if (controller == null) return null;
    final raw = await controller.runJavaScriptReturningResult(
      "window.localStorage.getItem('cms.session.v1')",
    );
    final text = raw.toString();
    if (text == 'null' || text.isEmpty || text == '""') return null;
    // iOS often returns a JSON-encoded string with quotes.
    if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
      return text
          .substring(1, text.length - 1)
          .replaceAll(r'\"', '"')
          .replaceAll(r'\\', r'\');
    }
    return text;
  }

  Future<void> _promptServerUrl() async {
    final controller = TextEditingController(text: AppConfig.effectivePwaUrl);
    final result = await showDialog<String>(
      context: context,
      builder: (ctx) {
        return AlertDialog(
          title: const Text('CMS server URL'),
          content: TextField(
            controller: controller,
            autofocus: true,
            keyboardType: TextInputType.url,
            decoration: const InputDecoration(
              hintText: AppConfig.productionCmsUrl,
              helperText: 'Changes the CMS page only; GPS API stays separate',
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx),
              child: const Text('Cancel'),
            ),
            TextButton(
              onPressed: () => Navigator.pop(ctx, ''),
              child: const Text('Reset'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(ctx, controller.text.trim()),
              child: const Text('Save'),
            ),
          ],
        );
      },
    );
    controller.dispose();
    if (result == null || !mounted) return;
    await applyServerUrl(result);
  }

  @override
  Widget build(BuildContext context) {
    if (_unsupported) {
      return const Center(
        child: Padding(
          padding: EdgeInsets.all(24),
          child: Text(
            'CMS WebView requires Android or iOS.',
            textAlign: TextAlign.center,
          ),
        ),
      );
    }

    if (_error != null) {
      return _ErrorPane(
        message: _error!,
        url: AppConfig.resolvedPwaUri.toString(),
        onRetry: reload,
        onChangeServer: _promptServerUrl,
      );
    }

    final controller = _controller;
    if (controller == null) {
      return const Center(child: CircularProgressIndicator());
    }

    return Stack(
      fit: StackFit.expand,
      children: [
        WebViewWidget(controller: controller),
        if (_loading)
          const ColoredBox(
            color: Color(0xCC000000),
            child: Center(child: CircularProgressIndicator()),
          ),
        if (_loading && _progress > 0 && _progress < 100)
          Align(
            alignment: Alignment.topCenter,
            child: LinearProgressIndicator(value: _progress / 100),
          ),
      ],
    );
  }
}

class _ErrorPane extends StatelessWidget {
  const _ErrorPane({
    required this.message,
    required this.url,
    required this.onRetry,
    required this.onChangeServer,
  });

  final String message;
  final String url;
  final VoidCallback onRetry;
  final VoidCallback onChangeServer;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return ColoredBox(
      color: theme.colorScheme.surface,
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(Icons.cloud_off, size: 48, color: theme.colorScheme.error),
            const SizedBox(height: 16),
            Text(
              'CMS unavailable',
              style: theme.textTheme.titleMedium,
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 8),
            Text(
              message,
              style: theme.textTheme.bodySmall,
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 8),
            Text(
              url,
              style: theme.textTheme.labelSmall,
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 8),
            Text(
              Platform.isAndroid
                  ? 'Check your internet connection, or use Change server URL to select another CMS HTTPS address.'
                  : 'Ensure the CMS PWA is reachable from this device.',
              style: theme.textTheme.bodySmall,
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 20),
            FilledButton.icon(
              onPressed: onRetry,
              icon: const Icon(Icons.refresh),
              label: const Text('Retry'),
            ),
            const SizedBox(height: 10),
            OutlinedButton.icon(
              onPressed: onChangeServer,
              icon: const Icon(Icons.link),
              label: const Text('Change server URL'),
            ),
          ],
        ),
      ),
    );
  }
}
