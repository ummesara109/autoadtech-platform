import 'dart:async';
import 'dart:io' show Platform;

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_foreground_task/flutter_foreground_task.dart';
import 'package:geolocator/geolocator.dart';
import 'package:permission_handler/permission_handler.dart' as ph;

import '../auth/tracking_credential_store.dart';
import '../config/app_config.dart';
import 'gps_offline_queue.dart';
import 'gps_task_handler.dart';
import 'ios_location_tracker.dart';
import 'tracking_status.dart';

/// Cross-platform native GPS controller.
/// - Android: location foreground service (Phase 5)
/// - iOS: Core Location background stream (Phase 6)
class NativeTrackingService extends ChangeNotifier {
  NativeTrackingService({
    GpsOfflineQueue? queue,
    IosLocationTracker? iosTracker,
  })  : _queue = queue ?? GpsOfflineQueue(),
        _ios = iosTracker ?? IosLocationTracker();

  final GpsOfflineQueue _queue;
  final IosLocationTracker _ios;
  final _connectivity = Connectivity();
  StreamSubscription<List<ConnectivityResult>>? _connectivitySub;

  TrackingStatus status = TrackingStatus.stopped;
  String? lastUploadedAt;
  double? lastLat;
  double? lastLng;
  int pendingUploads = 0;
  String? statusDetail;
  var _initialized = false;

  bool get isAndroid => !kIsWeb && Platform.isAndroid;
  bool get isIos => !kIsWeb && Platform.isIOS;

  bool get isRunning =>
      status == TrackingStatus.active ||
      status == TrackingStatus.networkUnavailable ||
      status == TrackingStatus.starting ||
      _ios.isRunning;

  Future<void> init() async {
    if (_initialized) return;
    _initialized = true;
    try {
      FlutterForegroundTask.addTaskDataCallback(_onTaskData);
      pendingUploads = await _queue.pendingCount();
      _connectivitySub?.cancel();
      _connectivitySub =
          _connectivity.onConnectivityChanged.listen((results) {
        final online = results.any((r) => r != ConnectivityResult.none);
        if (!online) return;
        // Ask Android FGS isolate to flush; iOS tracker has its own listener.
        if (isAndroid) {
          FlutterForegroundTask.sendDataToTask({'cmd': 'flush'});
        }
        unawaited(_refreshPending());
      });
      if (isAndroid) {
        _initAndroidServiceOptions();
        if (await FlutterForegroundTask.isRunningService) {
          status = TrackingStatus.active;
          notifyListeners();
        }
      }
      if (pendingUploads > 0 && status == TrackingStatus.stopped) {
        statusDetail = '$pendingUploads buffered GPS fix(es) waiting to upload';
        notifyListeners();
      }
    } catch (e) {
      debugPrint('NativeTrackingService.init: $e');
    }
  }

  Future<void> _refreshPending() async {
    pendingUploads = await _queue.pendingCount();
    notifyListeners();
  }

  void _initAndroidServiceOptions() {
    FlutterForegroundTask.init(
      androidNotificationOptions: AndroidNotificationOptions(
        channelId: 'niyoads_vehicle_gps',
        channelName: 'Vehicle location tracking',
        channelDescription:
            'Shows while NiyoAds shares the vehicle GPS with operations.',
        onlyAlertOnce: true,
      ),
      iosNotificationOptions: const IOSNotificationOptions(
        showNotification: false,
        playSound: false,
      ),
      foregroundTaskOptions: ForegroundTaskOptions(
        eventAction: ForegroundTaskEventAction.repeat(AppConfig.gpsIntervalMs),
        autoRunOnBoot: true,
        autoRunOnMyPackageReplaced: true,
        allowWakeLock: true,
        allowWifiLock: true,
      ),
    );
  }

  void _onTaskData(Object data) {
    if (data is! Map) return;
    final event = '${data['event'] ?? ''}';
    switch (event) {
      case 'fixUploaded':
        status = TrackingStatus.active;
        lastUploadedAt = '${data['recordedAt'] ?? ''}';
        lastLat = (data['lat'] as num?)?.toDouble();
        lastLng = (data['lng'] as num?)?.toDouble();
        pendingUploads = (data['pending'] as num?)?.toInt() ?? 0;
        statusDetail = null;
      case 'fixQueued':
        status = TrackingStatus.networkUnavailable;
        pendingUploads = (data['pending'] as num?)?.toInt() ?? pendingUploads;
        final dropped = (data['droppedOldest'] as num?)?.toInt() ?? 0;
        statusDetail = dropped > 0
            ? 'Network unavailable — buffering GPS (dropped $dropped oldest)'
            : 'Network unavailable — buffering GPS';
      case 'gpsDisabled':
        status = TrackingStatus.gpsDisabled;
        statusDetail = 'Turn on device location services';
      case 'permissionDenied':
        status = TrackingStatus.gpsPermissionDenied;
        statusDetail = 'Location permission denied';
      case 'unauthorized':
        status = TrackingStatus.sessionExpired;
        statusDetail = 'Tracking credential rejected — enable tracking again';
      case 'stopRequested':
        status = TrackingStatus.stopped;
        statusDetail = 'Stopped from notification';
      case 'missingCredential':
        status = TrackingStatus.sessionExpired;
        statusDetail = 'Missing tracking credential';
      case 'fixTimeout':
        statusDetail = 'Waiting for a GPS fix…';
    }
    notifyListeners();
  }

  void _onIosStatus({
    required TrackingStatus status,
    String? detail,
    String? lastUploadedAt,
    double? lat,
    double? lng,
    int? pending,
  }) {
    this.status = status;
    statusDetail = detail;
    if (lastUploadedAt != null) this.lastUploadedAt = lastUploadedAt;
    if (lat != null) lastLat = lat;
    if (lng != null) lastLng = lng;
    if (pending != null) pendingUploads = pending;
    notifyListeners();
  }

  Future<bool> start(StoredTrackingCredential credential) async {
    status = TrackingStatus.starting;
    statusDetail = null;
    notifyListeners();

    if (isIos) {
      await _ios.start(credential: credential, onStatus: _onIosStatus);
      return isRunning || status == TrackingStatus.active;
    }

    if (!isAndroid) {
      status = TrackingStatus.stopped;
      statusDetail = 'Background GPS requires Android or iOS';
      notifyListeners();
      return false;
    }

    final permitted = await _ensureAndroidPermissions();
    if (!permitted) {
      notifyListeners();
      return false;
    }

    if (!await Geolocator.isLocationServiceEnabled()) {
      status = TrackingStatus.gpsDisabled;
      statusDetail = 'Enable GPS / location services';
      notifyListeners();
      return false;
    }

    await FlutterForegroundTask.saveData(
      key: GpsTaskKeys.trackingToken,
      value: credential.trackingToken,
    );
    await FlutterForegroundTask.saveData(
      key: GpsTaskKeys.apiBaseUrl,
      value: credential.apiBaseUrl.isNotEmpty
          ? credential.apiBaseUrl
          : AppConfig.resolvedApiBaseUrl,
    );
    await FlutterForegroundTask.saveData(
      key: GpsTaskKeys.deviceId,
      value: credential.deviceId,
    );
    await FlutterForegroundTask.saveData(
      key: GpsTaskKeys.trackingSessionId,
      value: credential.trackingSessionId,
    );
    await FlutterForegroundTask.saveData(
      key: GpsTaskKeys.autoNumber,
      value: credential.autoNumber,
    );
    await FlutterForegroundTask.saveData(
      key: GpsTaskKeys.intervalMs,
      value: AppConfig.gpsIntervalMs,
    );
    await FlutterForegroundTask.saveData(
      key: GpsTaskKeys.distanceFilterM,
      value: AppConfig.gpsDistanceFilterM,
    );
    await FlutterForegroundTask.saveData(key: GpsTaskKeys.active, value: true);

    final ServiceRequestResult result;
    if (await FlutterForegroundTask.isRunningService) {
      result = await FlutterForegroundTask.restartService();
    } else {
      result = await FlutterForegroundTask.startService(
        serviceTypes: const [ForegroundServiceTypes.location],
        serviceId: 41041,
        notificationTitle: 'NiyoAds vehicle tracking',
        notificationText: '${credential.autoNumber} location active',
        notificationButtons: const [
          NotificationButton(id: 'btn_stop', text: 'Stop tracking'),
        ],
        callback: gpsTrackingStartCallback,
      );
    }

    if (result is ServiceRequestSuccess) {
      status = TrackingStatus.active;
      pendingUploads = await _queue.pendingCount();
      statusDetail = null;
      notifyListeners();
      return true;
    }

    status = TrackingStatus.stopped;
    statusDetail = 'Could not start Android tracking service';
    notifyListeners();
    return false;
  }

  Future<void> stop({bool clearTaskData = true}) async {
    if (isIos) {
      await _ios.stop();
    }
    if (isAndroid) {
      try {
        if (await FlutterForegroundTask.isRunningService) {
          await FlutterForegroundTask.stopService();
        }
        await FlutterForegroundTask.saveData(
          key: GpsTaskKeys.active,
          value: false,
        );
        if (clearTaskData) {
          await FlutterForegroundTask.removeData(key: GpsTaskKeys.trackingToken);
        }
      } catch (e) {
        debugPrint('Android stop: $e');
      }
    }
    status = TrackingStatus.stopped;
    statusDetail = null;
    notifyListeners();
  }

  Future<bool> _ensureAndroidPermissions() async {
    final notif = await FlutterForegroundTask.checkNotificationPermission();
    if (notif != NotificationPermission.granted) {
      await FlutterForegroundTask.requestNotificationPermission();
    }

    var permission = await Geolocator.checkPermission();
    if (permission == LocationPermission.denied) {
      permission = await Geolocator.requestPermission();
    }
    if (permission == LocationPermission.denied) {
      status = TrackingStatus.gpsPermissionDenied;
      statusDetail = 'Location permission denied';
      return false;
    }
    if (permission == LocationPermission.deniedForever) {
      status = TrackingStatus.gpsPermissionDenied;
      statusDetail = 'Open settings to allow location';
      return false;
    }

    if (permission == LocationPermission.whileInUse) {
      final bg = await ph.Permission.locationAlways.request();
      if (!bg.isGranted) {
        statusDetail =
            'Grant “Allow all the time” for best background tracking';
      }
    }

    if (!await FlutterForegroundTask.isIgnoringBatteryOptimizations) {
      await FlutterForegroundTask.requestIgnoreBatteryOptimization();
    }

    return true;
  }

  @override
  void dispose() {
    unawaited(_connectivitySub?.cancel());
    unawaited(_ios.stop());
    try {
      FlutterForegroundTask.removeTaskDataCallback(_onTaskData);
    } catch (_) {}
    super.dispose();
  }
}
