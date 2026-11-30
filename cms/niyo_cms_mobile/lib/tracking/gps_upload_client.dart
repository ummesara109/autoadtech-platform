import 'dart:convert';

import 'package:http/http.dart' as http;

import 'gps_fix_point.dart';

enum GpsUploadResult {
  uploaded,
  queuedOffline,
  unauthorized,
  rejected,
}

class GpsUploadClient {
  GpsUploadClient({http.Client? httpClient}) : _http = httpClient ?? http.Client();

  final http.Client _http;

  Future<GpsUploadResult> postFix({
    required String apiBaseUrl,
    required String trackingToken,
    required GpsFixPoint point,
  }) async {
    if (!point.isValid) return GpsUploadResult.rejected;
    if (!trackingToken.startsWith('trk.')) return GpsUploadResult.unauthorized;

    final uri = Uri.parse(
      '${apiBaseUrl.replaceAll(RegExp(r'/+$'), '')}/api/location',
    );

    try {
      final res = await _http
          .post(
            uri,
            headers: {
              'Authorization': 'Bearer $trackingToken',
              'Content-Type': 'application/json',
              'Accept': 'application/json',
            },
            body: jsonEncode(point.toJson()),
          )
          .timeout(const Duration(seconds: 12));

      if (res.statusCode == 401 || res.statusCode == 403) {
        return GpsUploadResult.unauthorized;
      }
      if (res.statusCode >= 200 && res.statusCode < 300) {
        return GpsUploadResult.uploaded;
      }
      return GpsUploadResult.queuedOffline;
    } catch (_) {
      return GpsUploadResult.queuedOffline;
    }
  }
}
