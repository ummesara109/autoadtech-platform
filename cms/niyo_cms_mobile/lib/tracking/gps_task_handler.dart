import 'dart:async';
import 'dart:ui';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter_foreground_task/flutter_foreground_task.dart';
import 'package:geolocator/geolocator.dart';

import '../config/app_config.dart';
import 'gps_fix_point.dart';
import 'gps_offline_queue.dart';
import 'gps_upload_client.dart';

/// Keys written by [NativeTrackingService] before starting the FGS.
class GpsTaskKeys {
  static const trackingToken = 'gps.trackingToken';
  static const apiBaseUrl = 'gps.apiBaseUrl';
  static const deviceId = 'gps.deviceId';
  static const trackingSessionId = 'gps.trackingSessionId';
  static const autoNumber = 'gps.autoNumber';
  static const intervalMs = 'gps.intervalMs';
  static const distanceFilterM = 'gps.distanceFilterM';
  static const active = 'gps.active';
}

/// Top-level entry for the Android foreground service isolate.
@pragma('vm:entry-point')
void gpsTrackingStartCallback() {
  FlutterForegroundTask.setTaskHandler(GpsTaskHandler());
}

/// Collects real GPS and posts to Nest with `trk.*` — independent of WebView.
class GpsTaskHandler extends TaskHandler {
  final _upload = GpsUploadClient();
  final _queue = GpsOfflineQueue();
  final _connectivity = Connectivity();
  StreamSubscription<List<ConnectivityResult>>? _connectivitySub;
  var _flushing = false;
  DateTime? _lastAcceptAt;
  Position? _lastPosition;

  @override
  Future<void> onStart(DateTime timestamp, TaskStarter starter) async {
    DartPluginRegistrant.ensureInitialized();
    await FlutterForegroundTask.saveData(key: GpsTaskKeys.active, value: true);
    _connectivitySub?.cancel();
    _connectivitySub =
        _connectivity.onConnectivityChanged.listen((results) {
      final online = results.any((r) => r != ConnectivityResult.none);
      if (online) unawaited(_flushQueue());
    });
    await _tick(force: true);
    await _flushQueue();
  }

  @override
  void onRepeatEvent(DateTime timestamp) {
    unawaited(_tick());
  }

  @override
  Future<void> onDestroy(DateTime timestamp, bool isTimeout) async {
    await _connectivitySub?.cancel();
    _connectivitySub = null;
    await FlutterForegroundTask.saveData(key: GpsTaskKeys.active, value: false);
  }

  @override
  void onReceiveData(Object data) {
    if (data is Map && data['cmd'] == 'flush') {
      unawaited(_flushQueue());
    }
  }

  @override
  void onNotificationButtonPressed(String id) {
    if (id == 'btn_stop') {
      unawaited(_handleStopFromNotification());
    }
  }

  @override
  void onNotificationPressed() {
    FlutterForegroundTask.launchApp('/');
  }

  Future<void> _handleStopFromNotification() async {
    await FlutterForegroundTask.saveData(key: GpsTaskKeys.active, value: false);
    FlutterForegroundTask.sendDataToMain({
      'event': 'stopRequested',
    });
    await FlutterForegroundTask.stopService();
  }

  Future<void> _tick({bool force = false}) async {
    final active = await FlutterForegroundTask.getData<bool>(key: GpsTaskKeys.active);
    if (active == false) return;

    final token =
        await FlutterForegroundTask.getData<String>(key: GpsTaskKeys.trackingToken);
    final apiBase =
        await FlutterForegroundTask.getData<String>(key: GpsTaskKeys.apiBaseUrl);
    if (token == null ||
        token.isEmpty ||
        apiBase == null ||
        apiBase.isEmpty) {
      FlutterForegroundTask.sendDataToMain({'event': 'missingCredential'});
      await FlutterForegroundTask.stopService();
      return;
    }

    final serviceEnabled = await Geolocator.isLocationServiceEnabled();
    if (!serviceEnabled) {
      FlutterForegroundTask.sendDataToMain({'event': 'gpsDisabled'});
      await FlutterForegroundTask.updateService(
        notificationTitle: 'NiyoAds GPS',
        notificationText: 'GPS disabled — enable location services',
      );
      return;
    }

    final permission = await Geolocator.checkPermission();
    if (permission == LocationPermission.denied ||
        permission == LocationPermission.deniedForever) {
      FlutterForegroundTask.sendDataToMain({'event': 'permissionDenied'});
      await FlutterForegroundTask.updateService(
        notificationTitle: 'NiyoAds GPS',
        notificationText: 'Location permission denied',
      );
      return;
    }

    final intervalMs = await FlutterForegroundTask.getData<int>(
          key: GpsTaskKeys.intervalMs,
        ) ??
        AppConfig.gpsIntervalMs;
    final distanceFilter = await FlutterForegroundTask.getData<int>(
          key: GpsTaskKeys.distanceFilterM,
        ) ??
        AppConfig.gpsDistanceFilterM;

    if (!force && _lastAcceptAt != null) {
      final elapsed = DateTime.now().difference(_lastAcceptAt!).inMilliseconds;
      if (elapsed < intervalMs) return;
    }

    Position position;
    try {
      position = await Geolocator.getCurrentPosition(
        locationSettings: AndroidSettings(
          accuracy: LocationAccuracy.high,
          distanceFilter: distanceFilter,
          forceLocationManager: false,
          timeLimit: const Duration(seconds: 10),
        ),
      );
    } catch (_) {
      FlutterForegroundTask.sendDataToMain({'event': 'fixTimeout'});
      return;
    }

    if (_lastPosition != null && distanceFilter > 0) {
      final moved = Geolocator.distanceBetween(
        _lastPosition!.latitude,
        _lastPosition!.longitude,
        position.latitude,
        position.longitude,
      );
      // Always accept first / forced; otherwise require movement OR interval.
      if (!force && moved < distanceFilter && _lastAcceptAt != null) {
        final elapsed = DateTime.now().difference(_lastAcceptAt!).inMilliseconds;
        if (elapsed < intervalMs * 2) {
          // Still heartbeat occasionally even if stationary.
          if (elapsed < intervalMs) return;
        }
      }
    }

    final deviceId =
        await FlutterForegroundTask.getData<String>(key: GpsTaskKeys.deviceId) ??
            '';
    final sessionId = await FlutterForegroundTask.getData<String>(
          key: GpsTaskKeys.trackingSessionId,
        ) ??
        '';
    final autoNumber =
        await FlutterForegroundTask.getData<String>(key: GpsTaskKeys.autoNumber) ??
            '';

    final recordedAt = position.timestamp.toUtc().toIso8601String();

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
      recordedAt: recordedAt,
      deviceId: deviceId,
      trackingSessionId: sessionId,
      locationSource: 'android_fgs',
    );

    if (!point.isValid) return;

    _lastAcceptAt = DateTime.now();
    _lastPosition = position;

    final result = await _upload.postFix(
      apiBaseUrl: apiBase,
      trackingToken: token,
      point: point,
    );

    switch (result) {
      case GpsUploadResult.uploaded:
        await _flushQueue();
        final pending = await _queue.pendingCount();
        FlutterForegroundTask.sendDataToMain({
          'event': 'fixUploaded',
          'lat': point.lat,
          'lng': point.lng,
          'recordedAt': point.recordedAt,
          'pending': pending,
          'autoNumber': autoNumber,
        });
        await FlutterForegroundTask.updateService(
          notificationTitle: 'NiyoAds vehicle tracking',
          notificationText: pending > 0
              ? '$autoNumber live · $pending pending upload(s)'
              : '$autoNumber location updating',
        );
      case GpsUploadResult.queuedOffline:
        final queued = await _queue.enqueue(point);
        FlutterForegroundTask.sendDataToMain({
          'event': 'fixQueued',
          'pending': queued.pending,
          'recordedAt': point.recordedAt,
          'droppedOldest': queued.droppedOldest,
        });
        await FlutterForegroundTask.updateService(
          notificationTitle: 'NiyoAds vehicle tracking',
          notificationText:
              'Network unavailable · ${queued.pending} pending upload(s)',
        );
      case GpsUploadResult.unauthorized:
        FlutterForegroundTask.sendDataToMain({'event': 'unauthorized'});
        await FlutterForegroundTask.saveData(
          key: GpsTaskKeys.active,
          value: false,
        );
        await FlutterForegroundTask.stopService();
      case GpsUploadResult.rejected:
        break;
    }
  }

  Future<void> _flushQueue() async {
    if (_flushing) return;
    _flushing = true;
    try {
      final token =
          await FlutterForegroundTask.getData<String>(key: GpsTaskKeys.trackingToken);
      final apiBase =
          await FlutterForegroundTask.getData<String>(key: GpsTaskKeys.apiBaseUrl);
      if (token == null || apiBase == null) return;

      for (final point in await _queue.snapshot()) {
        final active =
            await FlutterForegroundTask.getData<bool>(key: GpsTaskKeys.active);
        if (active == false) break;

        final result = await _upload.postFix(
          apiBaseUrl: apiBase,
          trackingToken: token,
          point: point,
        );
        if (result == GpsUploadResult.uploaded) {
          await _queue.removeMatching(point);
        } else if (result == GpsUploadResult.unauthorized) {
          FlutterForegroundTask.sendDataToMain({'event': 'unauthorized'});
          await FlutterForegroundTask.stopService();
          break;
        } else {
          break;
        }
      }
    } finally {
      _flushing = false;
    }
  }
}
