import 'dart:convert';

import 'package:http/http.dart' as http;

import '../config/app_config.dart';

class TrackingApiException implements Exception {
  TrackingApiException(this.statusCode, this.message);
  final int statusCode;
  final String message;

  @override
  String toString() => 'TrackingApiException($statusCode): $message';
}

/// Nest location tracking-credential endpoints (existing APIs — no new backend).
class TrackingApiClient {
  TrackingApiClient({http.Client? httpClient, String? apiBaseUrl})
      : _http = httpClient ?? http.Client(),
        _apiBaseUrl = apiBaseUrl ?? AppConfig.resolvedApiBaseUrl;

  final http.Client _http;
  final String _apiBaseUrl;

  Uri get _mintUri => Uri.parse(
        '${_apiBaseUrl.replaceAll(RegExp(r'/+$'), '')}/api/location/tracking-credential',
      );

  Uri get _revokeUri => Uri.parse(
        '${_apiBaseUrl.replaceAll(RegExp(r'/+$'), '')}/api/location/tracking-credential/revoke',
      );

  /// Mint opaque `trk.*` using CMS OTP Bearer. Token returned once.
  Future<MintedTrackingCredential> mint({
    required String accessToken,
    required String deviceId,
  }) async {
    final res = await _http.post(
      _mintUri,
      headers: {
        'Authorization': 'Bearer $accessToken',
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: jsonEncode({'deviceId': deviceId}),
    );

    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw TrackingApiException(
        res.statusCode,
        _safeBody(res.body),
      );
    }

    final map = jsonDecode(res.body) as Map<String, dynamic>;
    final token = '${map['trackingToken'] ?? ''}';
    if (token.isEmpty || !token.startsWith('trk.')) {
      throw TrackingApiException(res.statusCode, 'Invalid tracking token response');
    }
    return MintedTrackingCredential(
      trackingToken: token,
      expiresAt: '${map['expiresAt'] ?? ''}',
      vehicleId: '${map['vehicleId'] ?? ''}',
      autoNumber: '${map['autoNumber'] ?? ''}',
      deviceId: '${map['deviceId'] ?? deviceId}',
    );
  }

  /// Explicit Stop Vehicle Tracking — revokes credential server-side.
  Future<void> revoke({
    required String trackingToken,
    String? deviceId,
  }) async {
    final res = await _http.post(
      _revokeUri,
      headers: {
        'Authorization': 'Bearer $trackingToken',
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: jsonEncode({
        if (deviceId != null && deviceId.isNotEmpty) 'deviceId': deviceId,
      }),
    );
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw TrackingApiException(res.statusCode, _safeBody(res.body));
    }
  }

  String _safeBody(String body) {
    final trimmed = body.trim();
    if (trimmed.length > 240) return '${trimmed.substring(0, 240)}…';
    return trimmed.isEmpty ? 'Request failed' : trimmed;
  }
}

class MintedTrackingCredential {
  const MintedTrackingCredential({
    required this.trackingToken,
    required this.expiresAt,
    required this.vehicleId,
    required this.autoNumber,
    required this.deviceId,
  });

  final String trackingToken;
  final String expiresAt;
  final String vehicleId;
  final String autoNumber;
  final String deviceId;
}
