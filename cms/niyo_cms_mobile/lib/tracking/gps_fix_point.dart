import 'dart:convert';

/// One real device GPS fix for Nest `POST /api/location`.
class GpsFixPoint {
  const GpsFixPoint({
    required this.lat,
    required this.lng,
    required this.recordedAt,
    this.accuracy,
    this.speedKmh,
    this.headingDeg,
    this.deviceId,
    this.trackingSessionId,
    this.locationSource = 'android_fgs',
  });

  final double lat;
  final double lng;
  final double? accuracy;
  final double? speedKmh;
  final double? headingDeg;
  final String recordedAt;
  final String? deviceId;
  final String? trackingSessionId;
  final String locationSource;

  /// Stable key used for offline dedupe (never invent coordinates).
  String get dedupeKey =>
      '$recordedAt|${lat.toStringAsFixed(6)}|${lng.toStringAsFixed(6)}';

  bool get isValid {
    if (!lat.isFinite || !lng.isFinite) return false;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;
    if (accuracy != null && (!accuracy!.isFinite || accuracy! < 0)) return false;
    return true;
  }

  Map<String, dynamic> toJson() => {
        'lat': lat,
        'lng': lng,
        if (accuracy != null) 'accuracy': accuracy,
        if (speedKmh != null) 'speedKmh': speedKmh,
        if (headingDeg != null) 'headingDeg': headingDeg,
        'recordedAt': recordedAt,
        if (deviceId != null && deviceId!.isNotEmpty) 'deviceId': deviceId,
        if (trackingSessionId != null && trackingSessionId!.isNotEmpty)
          'trackingSessionId': trackingSessionId,
        'locationSource': locationSource,
      };

  factory GpsFixPoint.fromJson(Map<String, dynamic> json) {
    return GpsFixPoint(
      lat: (json['lat'] as num).toDouble(),
      lng: (json['lng'] as num).toDouble(),
      accuracy: (json['accuracy'] as num?)?.toDouble(),
      speedKmh: (json['speedKmh'] as num?)?.toDouble(),
      headingDeg: (json['headingDeg'] as num?)?.toDouble(),
      recordedAt: '${json['recordedAt'] ?? ''}',
      deviceId: json['deviceId'] as String?,
      trackingSessionId: json['trackingSessionId'] as String?,
      locationSource: '${json['locationSource'] ?? 'android_fgs'}',
    );
  }

  String encode() => jsonEncode(toJson());

  static GpsFixPoint? tryDecode(String raw) {
    try {
      final map = jsonDecode(raw);
      if (map is! Map) return null;
      final point = GpsFixPoint.fromJson(Map<String, dynamic>.from(map));
      return point.isValid ? point : null;
    } catch (_) {
      return null;
    }
  }
}
