import 'package:flutter_test/flutter_test.dart';
import 'package:niyo_cms_mobile/tracking/gps_fix_point.dart';

void main() {
  test('iOS fixes tag locationSource ios_core_location', () {
    const point = GpsFixPoint(
      lat: 12.97,
      lng: 77.59,
      recordedAt: '2026-01-01T10:00:00.000Z',
      locationSource: 'ios_core_location',
      deviceId: 'iphone-1',
      trackingSessionId: 'sess-1',
    );
    expect(point.isValid, isTrue);
    expect(point.toJson()['locationSource'], 'ios_core_location');
    expect(point.toJson()['deviceId'], 'iphone-1');
  });
}
