import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../auth/auth_handoff_service.dart';
import '../cms/cms_webview.dart';
import '../config/app_config.dart';
import '../tracking/native_tracking_service.dart';
import '../tracking/tracking_status.dart';

/// Host shell: CMS PWA fills the screen; native GPS runs independently.
///
/// Opening the app shows the CMS WebView immediately. After OTP login,
/// tracking is started automatically (with a small floating GPS chip).
class HomeShell extends StatefulWidget {
  const HomeShell({super.key, this.auth, this.tracking});

  final AuthHandoffService? auth;
  final NativeTrackingService? tracking;

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  final _webKey = GlobalKey<CmsWebViewState>();
  late final AuthHandoffService _auth;
  late final NativeTrackingService _tracking;
  var _ownsAuth = false;
  var _ownsTracking = false;
  var _panelOpen = false;
  var _busy = false;
  var _autoStartAttempted = false;
  String _pageUrl = AppConfig.resolvedPwaUri.toString();

  @override
  void initState() {
    super.initState();
    _ownsAuth = widget.auth == null;
    _ownsTracking = widget.tracking == null;
    _auth = widget.auth ?? AuthHandoffService();
    _tracking = widget.tracking ?? NativeTrackingService();
    _auth.addListener(_onChanged);
    _tracking.addListener(_onChanged);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      unawaited(_bootstrap());
    });
  }

  Future<void> _bootstrap() async {
    await _tracking.init();
    await _auth.attachWebView(_webKey);
    await _maybeAutoStartTracking();
  }

  void _onChanged() {
    if (mounted) setState(() {});
    unawaited(_maybeAutoStartTracking());
  }

  /// After OTP session is visible, mint trk.* (if needed) and start FGS once.
  Future<void> _maybeAutoStartTracking() async {
    if (_busy || _tracking.isRunning) return;
    final canStart = _auth.hasTrackingCredential || _auth.canEnableTracking;
    if (!canStart) {
      // Still waiting for CMS OTP login.
      _autoStartAttempted = false;
      return;
    }
    if (_autoStartAttempted) return;
    _autoStartAttempted = true;
    await _enableAndStart(fromAuto: true);
  }

  @override
  void dispose() {
    _auth.removeListener(_onChanged);
    _tracking.removeListener(_onChanged);
    _auth.detachWebView();
    if (_ownsAuth) _auth.dispose();
    if (_ownsTracking) _tracking.dispose();
    super.dispose();
  }

  Future<void> _handleBack() async {
    if (_panelOpen) {
      setState(() => _panelOpen = false);
      return;
    }
    final web = _webKey.currentState;
    if (web != null) {
      try {
        if (web.isAvailable && await web.controller.canGoBack()) {
          await web.controller.goBack();
          return;
        }
      } catch (_) {}
    }
    await SystemNavigator.pop();
  }

  Future<void> _enableAndStart({bool fromAuto = false}) async {
    if (_busy) return;
    if (_tracking.isRunning) return;
    if (!_auth.canEnableTracking && !_auth.hasTrackingCredential) return;
    setState(() => _busy = true);
    try {
      if (!_auth.hasTrackingCredential) {
        final minted = await _auth.enableVehicleTracking();
        if (!minted) return;
      }
      final credential = _auth.credential;
      if (credential == null) return;
      await _tracking.start(credential);
      if (!fromAuto && mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Live vehicle tracking started')),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _stopAll() async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await _tracking.stop();
      await _auth.stopVehicleTracking();
      _autoStartAttempted = false;
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  bool get _canEnable {
    if (_busy) return false;
    if (_tracking.isRunning) return false;
    return _auth.canEnableTracking || _auth.hasTrackingCredential;
  }

  bool get _canStop {
    if (_busy) return false;
    return _auth.canStopTracking || _tracking.isRunning;
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final gps = _tracking.status;
    final active = gps == TrackingStatus.active;

    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) async {
        if (didPop) return;
        await _handleBack();
      },
      child: Scaffold(
        // No AppBar — CMS PWA is the primary UI.
        backgroundColor: const Color(0xFF050E0A),
        body: Stack(
          fit: StackFit.expand,
          children: [
            CmsWebView(
              key: _webKey,
              onUrlChanged: (url) {
                if (!mounted) return;
                setState(() => _pageUrl = url);
              },
              onSessionHint: () {
                unawaited(_auth.syncFromWebView());
                unawaited(_maybeAutoStartTracking());
              },
              onNativeMessage: (msg) => unawaited(_auth.onNativeMessage(msg)),
              onServerUrlChanged: () {
                if (!mounted) return;
                setState(() {
                  _pageUrl = AppConfig.resolvedPwaUri.toString();
                });
              },
            ),
            SafeArea(
              child: Align(
                alignment: Alignment.topCenter,
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Material(
                        color: Colors.black.withValues(alpha: 0.72),
                        borderRadius: BorderRadius.circular(24),
                        child: InkWell(
                          borderRadius: BorderRadius.circular(24),
                          onTap: () => setState(() => _panelOpen = !_panelOpen),
                          onLongPress: () async {
                            await Clipboard.setData(
                              ClipboardData(text: _diagnosticsText()),
                            );
                            if (!context.mounted) return;
                            ScaffoldMessenger.of(context).showSnackBar(
                              const SnackBar(
                                content: Text('Diagnostics copied'),
                              ),
                            );
                          },
                          child: Padding(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 14,
                              vertical: 10,
                            ),
                            child: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Icon(
                                  active
                                      ? Icons.gps_fixed
                                      : Icons.gps_not_fixed,
                                  size: 18,
                                  color: active
                                      ? const Color(0xFF1DB954)
                                      : Colors.white70,
                                ),
                                const SizedBox(width: 8),
                                Flexible(
                                  child: Text(
                                    active
                                        ? 'Live tracking on'
                                        : _busy
                                        ? 'Starting tracking…'
                                        : 'Tap for tracking · OTP in CMS',
                                    style: theme.textTheme.labelLarge?.copyWith(
                                      color: Colors.white,
                                    ),
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                ),
                                const SizedBox(width: 6),
                                Icon(
                                  _panelOpen
                                      ? Icons.expand_less
                                      : Icons.expand_more,
                                  size: 18,
                                  color: Colors.white70,
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                      if (_panelOpen) ...[
                        const SizedBox(height: 8),
                        _buildPanel(theme),
                      ],
                    ],
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildPanel(ThemeData theme) {
    final plate =
        _auth.credential?.autoNumber ?? _auth.cmsSession?.autoNumber ?? '—';

    return Material(
      color: Colors.black.withValues(alpha: 0.88),
      borderRadius: BorderRadius.circular(16),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              'Vehicle: $plate · ${_tracking.status.label}',
              style: theme.textTheme.bodySmall?.copyWith(color: Colors.white),
            ),
            const SizedBox(height: 10),
            Row(
              children: [
                Expanded(
                  child: FilledButton(
                    onPressed: _canEnable
                        ? () => unawaited(_enableAndStart())
                        : null,
                    child: Text(
                      _auth.hasTrackingCredential
                          ? 'Start Tracking'
                          : 'Enable Tracking',
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: OutlinedButton(
                    onPressed: _canStop ? () => unawaited(_stopAll()) : null,
                    style: OutlinedButton.styleFrom(
                      foregroundColor: Colors.white,
                      side: const BorderSide(color: Colors.white38),
                    ),
                    child: const Text('Stop'),
                  ),
                ),
                IconButton(
                  tooltip: 'Reload CMS',
                  color: Colors.white70,
                  onPressed: () {
                    _webKey.currentState?.reload();
                    unawaited(_auth.syncFromWebView());
                  },
                  icon: const Icon(Icons.refresh),
                ),
                IconButton(
                  tooltip: 'CMS server URL',
                  color: Colors.white70,
                  onPressed: () => unawaited(_promptServerUrl()),
                  icon: const Icon(Icons.link),
                ),
              ],
            ),
            const SizedBox(height: 6),
            Text(
              AppConfig.resolvedPwaUri.host,
              style: theme.textTheme.labelSmall?.copyWith(
                color: Colors.white54,
              ),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
            ),
          ],
        ),
      ),
    );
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
              helperText:
                  'CMS login page only; GPS API is configured separately',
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
    final web = _webKey.currentState;
    if (web != null) {
      await web.applyServerUrl(result);
    } else {
      await AppConfig.setRuntimePwaUrl(result);
    }
    if (!mounted) return;
    setState(() => _pageUrl = AppConfig.resolvedPwaUri.toString());
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text('CMS server → ${AppConfig.resolvedPwaUri.host}')),
    );
  }

  String _diagnosticsText() {
    final platform = _tracking.isAndroid
        ? 'Android'
        : _tracking.isIos
        ? 'iOS'
        : 'Other';
    final lat = _tracking.lastLat;
    final lng = _tracking.lastLng;
    final coords = (lat != null && lng != null)
        ? '${lat.toStringAsFixed(6)}, ${lng.toStringAsFixed(6)}'
        : '—';
    final plate =
        _auth.credential?.autoNumber ?? _auth.cmsSession?.autoNumber ?? '—';
    return [
      'platform=$platform',
      'gps=${_tracking.status.label}',
      'credential=${_auth.hasTrackingCredential}',
      'vehicle=$plate',
      'pending=${_tracking.pendingUploads}',
      'lastFix=${_tracking.lastUploadedAt ?? '—'}',
      'coords=$coords',
      'pwa=${AppConfig.resolvedPwaUri}',
      'api=${AppConfig.resolvedApiBaseUrl}',
      'page=$_pageUrl',
      'detail=${_tracking.statusDetail ?? '—'}',
    ].join('\n');
  }
}
