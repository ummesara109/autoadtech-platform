import 'dart:async';

import 'package:flutter/widgets.dart';

import '../cms/cms_webview.dart';
import '../config/app_config.dart';
import 'cms_session.dart';
import 'tracking_api_client.dart';
import 'tracking_credential_store.dart';

enum AuthHandoffPhase {
  booting,
  awaitingCmsLogin,
  cmsLoggedIn,
  minting,
  credentialReady,
  revoking,
  error,
}

/// Secure OTP → `trk.*` handoff.
///
/// Policy: CMS WebView logout does **not** revoke the tracking credential.
/// Only [stopVehicleTracking] (explicit Stop) revokes Nest credential + clears storage.
class AuthHandoffService extends ChangeNotifier {
  AuthHandoffService({
    TrackingCredentialStore? store,
    TrackingApiClient? api,
  })  : _store = store ?? TrackingCredentialStore(),
        _api = api ?? TrackingApiClient();

  final TrackingCredentialStore _store;
  final TrackingApiClient _api;

  AuthHandoffPhase phase = AuthHandoffPhase.booting;
  CmsSession? cmsSession;
  StoredTrackingCredential? credential;
  String? errorMessage;
  var _busy = false;

  GlobalKey<CmsWebViewState>? _webKey;
  Timer? _pollTimer;

  bool get hasTrackingCredential =>
      credential != null &&
      credential!.trackingToken.isNotEmpty &&
      !credential!.isExpired;

  bool get canEnableTracking =>
      !_busy &&
      (cmsSession?.canMintTracking ?? false) &&
      !hasTrackingCredential;

  bool get canStopTracking => !_busy && hasTrackingCredential;

  String get statusSummary {
    switch (phase) {
      case AuthHandoffPhase.booting:
        return 'Checking tracking credential…';
      case AuthHandoffPhase.awaitingCmsLogin:
        return 'Log in with OTP in CMS to enable vehicle tracking';
      case AuthHandoffPhase.cmsLoggedIn:
        return 'CMS logged in — enable vehicle tracking';
      case AuthHandoffPhase.minting:
        return 'Enabling secure vehicle tracking…';
      case AuthHandoffPhase.credentialReady:
        final plate = credential?.autoNumber ?? cmsSession?.autoNumber ?? '';
        final cmsGone = cmsSession == null || !(cmsSession!.hasBearer);
        return cmsGone
            ? 'Credential active for $plate (CMS logged out — tracking stays until Stop)'
            : 'Tracking credential ready for $plate';
      case AuthHandoffPhase.revoking:
        return 'Stopping vehicle tracking…';
      case AuthHandoffPhase.error:
        return errorMessage ?? 'Authentication handoff error';
    }
  }

  Future<void> attachWebView(
    GlobalKey<CmsWebViewState> webKey, {
    bool poll = true,
  }) async {
    _webKey = webKey;
    await bootstrap();
    _pollTimer?.cancel();
    _pollTimer = null;
    if (!poll) return;
    _pollTimer = Timer.periodic(const Duration(seconds: 3), (_) {
      unawaited(syncFromWebView());
    });
  }

  /// Stop session polling without clearing stored credentials.
  void detachWebView() {
    _pollTimer?.cancel();
    _pollTimer = null;
    _webKey = null;
  }

  Future<void> bootstrap() async {
    phase = AuthHandoffPhase.booting;
    notifyListeners();
    try {
      credential = await _store.read();
      if (credential != null && credential!.isExpired) {
        await _store.clearCredential();
        credential = null;
      }
      await syncFromWebView();
      _recomputePhase();
    } catch (e) {
      phase = AuthHandoffPhase.error;
      errorMessage = 'Failed to restore tracking credential';
      debugPrint('AuthHandoff bootstrap: $e');
    }
    notifyListeners();
  }

  Future<void> syncFromWebView() async {
    final web = _webKey?.currentState;
    if (web == null || !web.isAvailable) {
      _recomputePhase();
      notifyListeners();
      return;
    }

    try {
      await web.controller.runJavaScript(_sessionHookJs);
      final raw = await web.readCmsSessionJson();
      final parsed = CmsSession.tryParse(raw);
      final previousToken = cmsSession?.accessToken;
      cmsSession = parsed;

      if (previousToken != null &&
          previousToken.isNotEmpty &&
          (parsed == null || !parsed.hasBearer)) {
        debugPrint(
          'CMS session cleared — keeping tracking credential (explicit stop required)',
        );
      }

      errorMessage = null;
      _recomputePhase();
      notifyListeners();
    } catch (e) {
      debugPrint('syncFromWebView: $e');
    }
  }

  Future<void> onNativeMessage(String message) async {
    try {
      if (message.contains('"type":"session"') || message.startsWith('{')) {
        await syncFromWebView();
      }
    } catch (_) {}
  }

  /// Driver consent: mint `trk.*` with OTP Bearer, store securely.
  /// OTP Bearer is used once and not persisted by this service.
  Future<bool> enableVehicleTracking() async {
    final session = cmsSession;
    if (session == null || !session.canMintTracking) {
      errorMessage = 'Complete CMS OTP login first';
      phase = AuthHandoffPhase.error;
      notifyListeners();
      return false;
    }
    if (_busy) return false;

    _busy = true;
    phase = AuthHandoffPhase.minting;
    errorMessage = null;
    notifyListeners();

    final otpBearer = session.accessToken!.trim();
    try {
      final deviceId = await _store.ensureDeviceId();
      final sessionId = await _store.newTrackingSessionId();
      final minted = await _api.mint(
        accessToken: otpBearer,
        deviceId: deviceId,
      );

      final stored = StoredTrackingCredential(
        trackingToken: minted.trackingToken,
        expiresAt: minted.expiresAt,
        vehicleId: minted.vehicleId.isNotEmpty
            ? minted.vehicleId
            : session.vehicleId,
        autoNumber: minted.autoNumber.isNotEmpty
            ? minted.autoNumber
            : session.autoNumber,
        deviceId: minted.deviceId,
        trackingSessionId: sessionId,
        apiBaseUrl: AppConfig.resolvedApiBaseUrl,
      );
      await _store.write(stored);
      credential = stored;
      phase = AuthHandoffPhase.credentialReady;
      _busy = false;
      notifyListeners();
      return true;
    } on TrackingApiException catch (e) {
      errorMessage = 'Could not enable tracking (${e.statusCode})';
      phase = AuthHandoffPhase.error;
      _busy = false;
      notifyListeners();
      return false;
    } catch (e) {
      errorMessage = 'Could not enable tracking';
      phase = AuthHandoffPhase.error;
      _busy = false;
      debugPrint('enableVehicleTracking: $e');
      notifyListeners();
      return false;
    }
  }

  /// Explicit Stop Vehicle Tracking — revoke Nest credential + clear secure storage.
  /// CMS logout must NOT call this.
  Future<bool> stopVehicleTracking() async {
    final current = credential;
    if (current == null) return true;
    if (_busy) return false;

    _busy = true;
    phase = AuthHandoffPhase.revoking;
    notifyListeners();

    try {
      try {
        await _api.revoke(
          trackingToken: current.trackingToken,
          deviceId: current.deviceId,
        );
      } on TrackingApiException catch (e) {
        debugPrint('revoke remote failed (${e.statusCode}); clearing local');
      }
      await _store.clearCredential();
      credential = null;
      _recomputePhase();
      _busy = false;
      notifyListeners();
      return true;
    } catch (e) {
      errorMessage = 'Failed to stop tracking cleanly';
      phase = AuthHandoffPhase.error;
      _busy = false;
      notifyListeners();
      return false;
    }
  }

  void _recomputePhase() {
    if (_busy) return;
    if (hasTrackingCredential) {
      phase = AuthHandoffPhase.credentialReady;
      return;
    }
    if (cmsSession?.canMintTracking == true) {
      phase = AuthHandoffPhase.cmsLoggedIn;
      return;
    }
    phase = AuthHandoffPhase.awaitingCmsLogin;
  }

  @override
  void dispose() {
    detachWebView();
    super.dispose();
  }

  static const _sessionHookJs = r'''
(function () {
  if (window.__niyoAdsSessionHookInstalled) return;
  window.__niyoAdsSessionHookInstalled = true;
  function notify() {
    try {
      var raw = window.localStorage.getItem('cms.session.v1');
      if (window.NiyoAdsNative && window.NiyoAdsNative.postMessage) {
        window.NiyoAdsNative.postMessage(JSON.stringify({
          type: 'session',
          present: !!raw
        }));
      }
    } catch (e) {}
  }
  notify();
  setInterval(notify, 4000);
  window.addEventListener('storage', notify);
})();
''';
}
