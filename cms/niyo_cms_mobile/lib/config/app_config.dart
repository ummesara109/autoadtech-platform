import 'dart:io' show Platform;

import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Runtime configuration for CMS PWA WebView + Nest GPS API.
///
/// Production defaults use the deployed CMS origin for both the PWA and Nest
/// API, but the two values remain independently configurable at build time.
///
/// Local lab: open **one** CMS link — Vite proxies `/api` to Nest.
/// ```
/// http://localhost:4173
/// ```
///
/// Override at build/run time:
/// ```
/// flutter run \
///   --dart-define=CMS_PWA_URL=https://cms.example.com \
///   --dart-define=CMS_API_BASE_URL=https://cms.example.com
/// ```
///
/// The in-app server URL changes only the PWA. GPS uploads keep using the
/// separately configured CMS API URL.
class AppConfig {
  AppConfig._();

  static const _prefsPwaUrlKey = 'cms_pwa_url_override';
  static const _legacyPrefsBaseUrlKey = 'cms_base_url_override';
  static const String productionCmsUrl = 'https://cms-sigma-blue.vercel.app';

  /// Optional persisted override set from the tracking panel for the PWA only.
  static String? _runtimeBaseUrl;

  /// Existing React CMS PWA origin (loaded in WebView). Browser URL still works.
  /// Use `http://127.0.0.1:4173` only for local development.
  static const String cmsPwaUrl = String.fromEnvironment(
    'CMS_PWA_URL',
    defaultValue: productionCmsUrl,
  );

  /// API origin for native GPS (`trk.*` uploads).
  /// Independently configurable even when it shares the CMS PWA origin.
  static const String cmsApiBaseUrl = String.fromEnvironment(
    'CMS_API_BASE_URL',
    defaultValue: productionCmsUrl,
  );

  /// Steady GPS upload interval while moving / tracking (ms).
  /// ~2s matches Zomato/Swiggy-style live marker motion on Admin.
  static const int gpsIntervalMs = int.fromEnvironment(
    'GPS_INTERVAL_MS',
    defaultValue: 2000,
  );

  /// Minimum distance between accepted fixes (meters).
  static const int gpsDistanceFilterM = int.fromEnvironment(
    'GPS_DISTANCE_FILTER_M',
    defaultValue: 5,
  );

  /// Load any in-app server override before [runApp].
  static Future<void> loadRuntime() async {
    final prefs = await SharedPreferences.getInstance();
    var raw = prefs.getString(_prefsPwaUrlKey)?.trim();
    if (raw == null || raw.isEmpty) {
      final legacy = prefs.getString(_legacyPrefsBaseUrlKey)?.trim();
      if (legacy != null && legacy.isNotEmpty && !_isTemporaryTunnel(legacy)) {
        raw = _normalizeUrl(legacy);
        await prefs.setString(_prefsPwaUrlKey, raw);
      }
    }
    await prefs.remove(_legacyPrefsBaseUrlKey);
    _runtimeBaseUrl = (raw == null || raw.isEmpty) ? null : _trimSlash(raw);
  }

  /// Persist a new CMS PWA URL. Pass empty/null to clear the override.
  static Future<void> setRuntimePwaUrl(String? url) async {
    final prefs = await SharedPreferences.getInstance();
    final trimmed = url?.trim() ?? '';
    if (trimmed.isEmpty) {
      _runtimeBaseUrl = null;
      await prefs.remove(_prefsPwaUrlKey);
      return;
    }
    final normalized = _normalizeUrl(trimmed);
    _runtimeBaseUrl = normalized;
    await prefs.setString(_prefsPwaUrlKey, normalized);
  }

  /// True when the user saved an in-app override (not just dart-define).
  static bool get hasRuntimeOverride =>
      _runtimeBaseUrl != null && _runtimeBaseUrl!.isNotEmpty;

  static String get locationApiUrl =>
      '${_trimSlash(resolvedApiBaseUrl)}/api/location';

  static String get trackingCredentialUrl =>
      '${_trimSlash(resolvedApiBaseUrl)}/api/location/tracking-credential';

  /// Effective PWA origin: in-app override → dart-define → production default.
  static String get effectivePwaUrl {
    if (!kIsWeb) {
      final runtime = _runtimeBaseUrl;
      if (runtime != null && runtime.isNotEmpty) return runtime;
    }
    return cmsPwaUrl;
  }

  /// Effective API origin, independent of the in-app PWA override.
  static String get effectiveApiUrl {
    return cmsApiBaseUrl.trim().isEmpty ? cmsPwaUrl : cmsApiBaseUrl;
  }

  /// PWA URL with Android-emulator localhost → `10.0.2.2` remap.
  static Uri get resolvedPwaUri =>
      Uri.parse(_androidLocalhostFix(effectivePwaUrl));

  /// API origin with the same emulator remap.
  static String get resolvedApiBaseUrl => _androidLocalhostFix(effectiveApiUrl);

  static Uri get resolvedApiUri => Uri.parse(resolvedApiBaseUrl);

  static String _trimSlash(String value) =>
      value.replaceAll(RegExp(r'/+$'), '');

  static String _normalizeUrl(String value) {
    var normalized = _trimSlash(value);
    if (!normalized.contains('://')) normalized = 'https://$normalized';
    return normalized;
  }

  static bool _isTemporaryTunnel(String value) {
    final uri = Uri.tryParse(_normalizeUrl(value));
    final host = uri?.host.toLowerCase() ?? '';
    return host == 'trycloudflare.com' || host.endsWith('.trycloudflare.com');
  }

  /// Android emulator cannot reach the host via 127.0.0.1 / localhost.
  static String _androidLocalhostFix(String url) {
    if (kIsWeb || !Platform.isAndroid) return url;
    return url
        .replaceAll('://127.0.0.1', '://10.0.2.2')
        .replaceAll('://localhost', '://10.0.2.2');
  }
}
