import 'dart:async';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/foundation.dart';
import 'package:geolocator/geolocator.dart';

import '../auth/tracking_credential_store.dart';
import '../config/app_config.dart';
import 'gps_fix_point.dart';
import 'gps_offline_queue.dart';
import 'gps_upload_client.dart';
import 'tracking_status.dart';

/// iOS Core Location background tracker.
///
/// Uses `AppleSettings(allowBackgroundLocationUpdates: true)` so updates can
/// continue while minimized / screen locked **when Always permission is granted**.
///
/// Honest limits: force-quit, revoked permission, power-off, and aggressive
/// system suspension are not guaranteed to keep tracking. Not true 24/7.
typedef IosTrackingStatusCallback = void Function({
  required TrackingStatus status,
  String? detail,
  String? lastUploadedAt,
  double? lat,
  double? lng,
  int? pending,
});

class IosLocationTracker {
  IosLocationTracker({
    GpsOfflineQueue? queue,
    GpsUploadClient? upload,
    Connectivity? connectivity,
  })  : _queue = queue ?? GpsOfflineQueue(),
        _upload = upload ?? GpsUploadClient(),
        _connectivity = connectivity ?? Connectivity();

  final GpsOfflineQueue _queue;
  final GpsUploadClient _upload;
  final Connectivity _connectivity;

  StreamSubscription<Position>? _positionSub;
  StreamSubscription<List<ConnectivityResult>>? _connectivitySub;
  StoredTrackingCredential? _credential;
  DateTime? _lastAcceptAt;
  Position? _lastPosition;
  var _flushing = false;
  var _running = false;

  bool get isRunning => _running;

  Future<void> start({
    required StoredTrackingCredential credential,
    required IosTrackingStatusCallback onStatus,
  }) async {
    await stop();
    _credential = credential;
    _running = true;

    if (!await Geolocator.isLocationServiceEnabled()) {
      _running = false;
      onStatus(
        status: TrackingStatus.gpsDisabled,
        detail: 'Enable GPS / location services',
      );
      return;
    }

    final permission = await _ensureAlwaysPermission(onStatus);
    if (!permission) {
      _running = false;
      return;
    }

    final settings = AppleSettings(
      accuracy: LocationAccuracy.high,
      distanceFilter: AppConfig.gpsDistanceFilterM,
      activityType: ActivityType.automotiveNavigation,
      pauseLocationUpdatesAutomatically: false,
      showBackgroundLocationIndicator: true,
      allowBackgroundLocationUpdates: true,
    );

    _positionSub = Geolocator.getPositionStream(locationSettings: settings).listen(
      (position) => unawaited(_onPosition(position, onStatus)),
      onError: (Object error) {
        debugPrint('iOS location stream error: $error');
        onStatus(
          status: TrackingStatus.paused,
          detail: 'Location stream interrupted — waiting to recover',
        );
      },
      cancelOnError: false,
    );

    _connectivitySub = _connectivity.onConnectivityChanged.listen((results) {
      final online = results.any((r) => r != ConnectivityResult.none);
      if (online) unawaited(_flushQueue(onStatus));
    });

    onStatus(status: TrackingStatus.active, detail: null);
    // Seed an immediate fix when possible.
    try {
      final current = await Geolocator.getCurrentPosition(
        locationSettings: settings,
      );
      await _onPosition(current, onStatus, force: true);
    } catch (_) {
      onStatus(
        status: TrackingStatus.active,
        detail: 'Waiting for first GPS fix…',
      );
    }
  }

  Future<void> stop() async {
    _running = false;
    await _positionSub?.cancel();
    _positionSub = null;
    await _connectivitySub?.cancel();
    _connectivitySub = null;
    _credential = null;
    _lastAcceptAt = null;
    _lastPosition = null;
  }

  Future<bool> _ensureAlwaysPermission(IosTrackingStatusCallback onStatus) async {
    var permission = await Geolocator.checkPermission();
    if (permission == LocationPermission.denied) {
      permission = await Geolocator.requestPermission();
    }
    if (permission == LocationPermission.denied) {
      onStatus(
        status: TrackingStatus.gpsPermissionDenied,
        detail: 'Location permission denied',
      );
      return false;
    }
    if (permission == LocationPermission.deniedForever) {
      onStatus(
        status: TrackingStatus.gpsPermissionDenied,
        detail: 'Open Settings → NiyoAds → Location → Always',
      );
      return false;
    }

    if (permission == LocationPermission.whileInUse) {
      // Second prompt for Always (required for reliable background updates).
      permission = await Geolocator.requestPermission();
    }

    if (permission != LocationPermission.always) {
      onStatus(
        status: TrackingStatus.gpsPermissionDenied,
        detail:
            'Select “Always” for background tracking while minimized or locked',
      );
      // Still allow start with while-in-use — updates pause more aggressively.
      return permission == LocationPermission.whileInUse;
    }
    return true;
  }

  Future<void> _onPosition(
    Position position,
    IosTrackingStatusCallback onStatus, {
    bool force = false,
  }) async {
    if (!_running) return;
    final credential = _credential;
    if (credential == null) return;

    final intervalMs = AppConfig.gpsIntervalMs;
    final distanceFilter = AppConfig.gpsDistanceFilterM;

    if (!force && _lastAcceptAt != null) {
      final elapsed = DateTime.now().difference(_lastAcceptAt!).inMilliseconds;
      if (elapsed < intervalMs) {
        if (_lastPosition != null) {
          final moved = Geolocator.distanceBetween(
            _lastPosition!.latitude,
            _lastPosition!.longitude,
            position.latitude,
            position.longitude,
          );
          if (moved < distanceFilter) return;
        } else {
          return;
        }
      }
    }

    final point = GpsFixPoint(
      lat: position.latitude,
      lng: position.longitude,
      accuracy: position.accuracy.isFinite ? position.accuracy : null,
      speedKmh: position.speed.isFinite && position.speed >= 0
          ? double.parse((position.speed * 3.6).toStringAsFixed(1))
          : null,
      headingDeg: position.heading.isFinite && position.heading >= 0
          ? double.parse(position.heading.toStringAsFixed(1))
          : null,
      recordedAt: position.timestamp.toUtc().toIso8601String(),
      deviceId: credential.deviceId,
      trackingSessionId: credential.trackingSessionId,
      locationSource: 'ios_core_location',
    );

    if (!point.isValid) return;

    _lastAcceptAt = DateTime.now();
    _lastPosition = position;

    final apiBase = credential.apiBaseUrl.isNotEmpty
        ? credential.apiBaseUrl
        : AppConfig.resolvedApiBaseUrl;

    final result = await _upload.postFix(
      apiBaseUrl: apiBase,
      trackingToken: credential.trackingToken,
      point: point,
    );

    switch (result) {
      case GpsUploadResult.uploaded:
        await _flushQueue(onStatus);
        final pending = await _queue.pendingCount();
        onStatus(
          status: TrackingStatus.active,
          lastUploadedAt: point.recordedAt,
          lat: point.lat,
          lng: point.lng,
          pending: pending,
          detail: null,
        );
      case GpsUploadResult.queuedOffline:
        final queued = await _queue.enqueue(point);
        onStatus(
          status: TrackingStatus.networkUnavailable,
          lastUploadedAt: point.recordedAt,
          lat: point.lat,
          lng: point.lng,
          pending: queued.pending,
          detail: queued.droppedOldest > 0
              ? 'Network unavailable — buffering GPS '
                  '(dropped ${queued.droppedOldest} oldest over cap)'
              : 'Network unavailable — buffering GPS',
        );
      case GpsUploadResult.unauthorized:
        _running = false;
        await stop();
        onStatus(
          status: TrackingStatus.sessionExpired,
          detail: 'Tracking credential rejected — enable tracking again',
        );
      case GpsUploadResult.rejected:
        break;
    }
  }

  Future<void> _flushQueue(IosTrackingStatusCallback onStatus) async {
    if (_flushing) return;
    final credential = _credential;
    if (credential == null) return;
    _flushing = true;
    try {
      final apiBase = credential.apiBaseUrl.isNotEmpty
          ? credential.apiBaseUrl
          : AppConfig.resolvedApiBaseUrl;
      for (final point in await _queue.snapshot()) {
        if (!_running) break;
        final result = await _upload.postFix(
          apiBaseUrl: apiBase,
          trackingToken: credential.trackingToken,
          point: point,
        );
        if (result == GpsUploadResult.uploaded) {
          await _queue.removeMatching(point);
        } else if (result == GpsUploadResult.unauthorized) {
          onStatus(
            status: TrackingStatus.sessionExpired,
            detail: 'Tracking credential rejected — enable tracking again',
          );
          await stop();
          break;
        } else {
          break;
        }
      }
      final pending = await _queue.pendingCount();
      if (_running) {
        onStatus(
          status: pending > 0
              ? TrackingStatus.networkUnavailable
              : TrackingStatus.active,
          pending: pending,
          detail: pending > 0 ? 'Flushing buffered GPS…' : null,
        );
      }
    } finally {
      _flushing = false;
    }
  }
}
