export interface SilentGpsStartOptions {
  /**
   * CMS OTP Bearer — used once by native code to mint a device tracking
   * credential. Never persisted; tracking secret never returned to WebView.
   * Never a Supabase service-role key.
   */
  accessToken: string;
  /** Absolute Nest API origin, e.g. https://192.168.1.10:4100 or https://api.example.com */
  apiBaseUrl: string;
  /** Location POST interval (ms). Default 15000. */
  intervalMs?: number;
  /** Stable device id for cms_vehicle_location.device_id */
  deviceId?: string;
  /** Tracking session UUID — groups route history; generated if omitted. */
  trackingSessionId?: string;
}

export interface NiyoAdsSilentGpsPlugin {
  /**
   * Mint tracking credential + start Android FGS + persistent notification.
   * No-op on web. Tracking continues after CMS logout.
   */
  start(options: SilentGpsStartOptions): Promise<{
    started: boolean;
    platform: string;
    trackingSessionId?: string;
  }>;
  /**
   * Explicit Stop Vehicle Tracking: revoke credential + stop FGS.
   * CMS logout must NOT call this.
   */
  stop(): Promise<{ stopped: boolean; revoked?: boolean }>;
  /** Whether native FGS reports itself as running. */
  isRunning(): Promise<{
    running: boolean;
    trackingSessionId?: string;
    offlineQueued?: number;
  }>;
}
