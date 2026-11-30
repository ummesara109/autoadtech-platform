import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:niyo_cms_mobile/tracking/gps_fix_point.dart';
import 'package:niyo_cms_mobile/tracking/gps_upload_client.dart';

void main() {
  test('posts fix with tracking bearer', () async {
    final client = GpsUploadClient(
      httpClient: MockClient((request) async {
        expect(request.url.path, '/api/location');
        expect(request.headers['Authorization'], 'Bearer trk.abc');
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        expect(body['lat'], 12.97);
        expect(body['locationSource'], 'android_fgs');
        return http.Response('{"ok":true}', 200);
      }),
    );

    final result = await client.postFix(
      apiBaseUrl: 'http://127.0.0.1:4100',
      trackingToken: 'trk.abc',
      point: const GpsFixPoint(
        lat: 12.97,
        lng: 77.59,
        recordedAt: '2026-01-01T10:00:00.000Z',
        locationSource: 'android_fgs',
      ),
    );
    expect(result, GpsUploadResult.uploaded);
  });

  test('401 maps to unauthorized', () async {
    final client = GpsUploadClient(
      httpClient: MockClient((request) async => http.Response('nope', 401)),
    );
    final result = await client.postFix(
      apiBaseUrl: 'http://127.0.0.1:4100',
      trackingToken: 'trk.abc',
      point: const GpsFixPoint(
        lat: 12.97,
        lng: 77.59,
        recordedAt: '2026-01-01T10:00:00.000Z',
      ),
    );
    expect(result, GpsUploadResult.unauthorized);
  });

  test('network error queues offline', () async {
    final client = GpsUploadClient(
      httpClient: MockClient((request) async {
        throw Exception('offline');
      }),
    );
    final result = await client.postFix(
      apiBaseUrl: 'http://127.0.0.1:4100',
      trackingToken: 'trk.abc',
      point: const GpsFixPoint(
        lat: 12.97,
        lng: 77.59,
        recordedAt: '2026-01-01T10:00:00.000Z',
      ),
    );
    expect(result, GpsUploadResult.queuedOffline);
  });
}
