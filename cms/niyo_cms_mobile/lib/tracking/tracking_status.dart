/// Driver-facing tracking states (independent of CMS WebView open/closed).
enum TrackingStatus {
  stopped,
  starting,
  active,
  paused,
  gpsPermissionDenied,
  gpsDisabled,
  networkUnavailable,
  sessionExpired,
}

extension TrackingStatusLabel on TrackingStatus {
  String get label {
    switch (this) {
      case TrackingStatus.stopped:
        return 'Tracking Stopped';
      case TrackingStatus.starting:
        return 'Starting Tracking';
      case TrackingStatus.active:
        return 'Tracking Active';
      case TrackingStatus.paused:
        return 'Tracking Paused';
      case TrackingStatus.gpsPermissionDenied:
        return 'GPS Permission Denied';
      case TrackingStatus.gpsDisabled:
        return 'GPS Disabled';
      case TrackingStatus.networkUnavailable:
        return 'Network Unavailable';
      case TrackingStatus.sessionExpired:
        return 'Tracking Session Expired';
    }
  }
}
