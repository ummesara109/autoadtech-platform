import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uuid/uuid.dart';

/// Persists opaque `trk.*` credential off the WebView.
/// Never stores Supabase service-role keys.
class TrackingCredentialStore {
  TrackingCredentialStore({
    FlutterSecureStorage? secureStorage,
  }) : _secure = secureStorage ??
            const FlutterSecureStorage(
              aOptions: AndroidOptions(encryptedSharedPreferences: true),
            );

  static const _kToken = 'niyoads.tracking_token';
  static const _kExpiresAt = 'niyoads.tracking_expires_at';
  static const _kVehicleId = 'niyoads.tracking_vehicle_id';
  static const _kAutoNumber = 'niyoads.tracking_auto_number';
  static const _kDeviceId = 'niyoads.device_id';
  static const _kSessionId = 'niyoads.tracking_session_id';
  static const _kApiBase = 'niyoads.tracking_api_base';

  final FlutterSecureStorage _secure;

  Future<StoredTrackingCredential?> read() async {
    final token = await _secure.read(key: _kToken);
    if (token == null || token.isEmpty) return null;
    return StoredTrackingCredential(
      trackingToken: token,
      expiresAt: await _secure.read(key: _kExpiresAt) ?? '',
      vehicleId: await _secure.read(key: _kVehicleId) ?? '',
      autoNumber: await _secure.read(key: _kAutoNumber) ?? '',
      deviceId: await _secure.read(key: _kDeviceId) ?? '',
      trackingSessionId: await _secure.read(key: _kSessionId) ?? '',
      apiBaseUrl: await _secure.read(key: _kApiBase) ?? '',
    );
  }

  Future<void> write(StoredTrackingCredential credential) async {
    await _secure.write(key: _kToken, value: credential.trackingToken);
    await _secure.write(key: _kExpiresAt, value: credential.expiresAt);
    await _secure.write(key: _kVehicleId, value: credential.vehicleId);
    await _secure.write(key: _kAutoNumber, value: credential.autoNumber);
    await _secure.write(key: _kDeviceId, value: credential.deviceId);
    await _secure.write(
      key: _kSessionId,
      value: credential.trackingSessionId,
    );
    await _secure.write(key: _kApiBase, value: credential.apiBaseUrl);
  }

  Future<void> clearCredential() async {
    // Keep stable device id across revoke/mint cycles.
    final deviceId = await _secure.read(key: _kDeviceId);
    await _secure.delete(key: _kToken);
    await _secure.delete(key: _kExpiresAt);
    await _secure.delete(key: _kVehicleId);
    await _secure.delete(key: _kAutoNumber);
    await _secure.delete(key: _kSessionId);
    await _secure.delete(key: _kApiBase);
    if (deviceId != null && deviceId.isNotEmpty) {
      await _secure.write(key: _kDeviceId, value: deviceId);
    }
  }

  /// Stable per-install device id (also mirrored in SharedPreferences).
  Future<String> ensureDeviceId() async {
    final existing = await _secure.read(key: _kDeviceId);
    if (existing != null && existing.isNotEmpty) return existing;

    final prefs = await SharedPreferences.getInstance();
    final fromPrefs = prefs.getString(_kDeviceId);
    if (fromPrefs != null && fromPrefs.isNotEmpty) {
      await _secure.write(key: _kDeviceId, value: fromPrefs);
      return fromPrefs;
    }

    final id = const Uuid().v4();
    await _secure.write(key: _kDeviceId, value: id);
    await prefs.setString(_kDeviceId, id);
    return id;
  }

  Future<String> newTrackingSessionId() async {
    final id = const Uuid().v4();
    await _secure.write(key: _kSessionId, value: id);
    return id;
  }
}

class StoredTrackingCredential {
  const StoredTrackingCredential({
    required this.trackingToken,
    required this.expiresAt,
    required this.vehicleId,
    required this.autoNumber,
    required this.deviceId,
    required this.trackingSessionId,
    required this.apiBaseUrl,
  });

  final String trackingToken;
  final String expiresAt;
  final String vehicleId;
  final String autoNumber;
  final String deviceId;
  final String trackingSessionId;
  final String apiBaseUrl;

  bool get isExpired {
    if (expiresAt.isEmpty) return false;
    final at = DateTime.tryParse(expiresAt);
    if (at == null) return false;
    return DateTime.now().toUtc().isAfter(at.toUtc());
  }
}
