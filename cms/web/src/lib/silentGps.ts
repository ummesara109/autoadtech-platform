/**
 * Silent LIVE GPS for CMS Display PWA — browser Geolocation only.
 *
 * Uses navigator.geolocation.watchPosition + periodic getCurrentPosition while
 * the CMS tab/PWA is open and the operator has an authorised OTP session.
 * Posts to Nest POST /api/location with the OTP Bearer (never stores trk.* in JS).
 *
 * Product mode is PWA-only: Capacitor / Kotlin FGS / APK tracking is disabled.
 * Nest tracking-credential APIs remain available server-side but are not used by
 * this client (credentials must not be exposed in frontend code).
 *
 * Limits (do not claim otherwise):
 * - Works: tab/PWA open + location permission + network (or offline queue flush).
 * - Restricted: browser closed, OS kills the tab, iOS/Android suspending background
 *   tabs — GPS stops; Admin shows Stale then Offline from freshness thresholds.
 */

import { ApiError, api } from './api';
import { hasSessionCredential, loadSession } from './session';

/** Steady cadence when stationary. Movement posts sooner (see MOVE_MIN_INTERVAL_MS). */
const DEFAULT_POST_INTERVAL_MS = 5_000;
/** Min gap between posts when the device has moved enough to update Admin Live. */
const MOVE_MIN_INTERVAL_MS = 1_500;
/** ~5 m — post sooner so Admin marker updates on walking / slow vehicle movement. */
const MOVE_METERS = 5;

/**
 * Force browser PWA GPS. Stage 2 native FGS is intentionally unused.
 * Set VITE_ENABLE_NATIVE_GPS=true only for legacy APK experiments.
 */
function pwaGpsOnly(): boolean {
  const raw = String(
    (import.meta as ImportMeta & { env: Record<string, string> }).env
      ?.VITE_ENABLE_NATIVE_GPS ?? '',
  )
    .trim()
    .toLowerCase();
  return !(raw === '1' || raw === 'true' || raw === 'yes');
}

export type SilentGpsStatus =
  | 'idle'
  | 'requesting'
  | 'waiting'
  | 'sending'
  | 'pending'
  | 'active'
  | 'error';

function postIntervalMs(): number {
  const raw = Number(
    (import.meta as ImportMeta & { env: Record<string, string> }).env
      ?.VITE_GPS_POST_INTERVAL_MS,
  );
  if (!Number.isFinite(raw) || raw < 2_000) return DEFAULT_POST_INTERVAL_MS;
  return Math.min(raw, 120_000);
}

const WATCH_OPTIONS: PositionOptions = {
  enableHighAccuracy: true,
  // Prefer fresh fixes so Admin Live is not stuck on cached coords
  maximumAge: 1_000,
  timeout: 20_000,
};

function haversineM(
  aLat: number,
  aLng: number,
  bLat: number,
  bLng: number,
): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const lat1 = toRad(aLat);
  const lat2 = toRad(bLat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

const DEVICE_KEY = 'cms.deviceId.v1';

type QueuedFix = {
  lat: number;
  lng: number;
  accuracy?: number;
  speedKmh?: number;
  headingDeg?: number;
  recordedAt: string;
  deviceId: string;
  trackingSessionId: string;
  locationSource: string;
};

const OFFLINE_QUEUE_KEY = 'cms.gps.offline.v1';
const SESSION_KEY = 'cms.gps.session.v1';
const MAX_OFFLINE = 500;

let watchId: number | null = null;
let positionPollId: number | null = null;
let positionRequestInFlight = false;
let lastPostAt = 0;
let running = false;
let pending: GeolocationPosition | null = null;
let flushTimer: number | undefined;
let streamSeq = 0;
let lastPostedLat: number | null = null;
let lastPostedLng: number | null = null;
let gpsError: string | null = null;
let gpsStatus: SilentGpsStatus = 'idle';
let trackingSessionId: string | null = null;
let visibilityBound = false;
let onlineBound = false;
let activeAccessToken: string | undefined;

function ensureTrackingSessionId(): string {
  if (trackingSessionId) return trackingSessionId;
  try {
    const existing = localStorage.getItem(SESSION_KEY);
    if (existing) {
      trackingSessionId = existing;
      return existing;
    }
  } catch {
    /* ignore */
  }
  const id =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `sess-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  trackingSessionId = id;
  try {
    localStorage.setItem(SESSION_KEY, id);
  } catch {
    /* ignore */
  }
  return id;
}

function clearTrackingSessionId() {
  trackingSessionId = null;
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch {
    /* ignore */
  }
}

function readOfflineQueue(): QueuedFix[] {
  try {
    const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as QueuedFix[]) : [];
  } catch {
    return [];
  }
}

function writeOfflineQueue(items: QueuedFix[]) {
  try {
    localStorage.setItem(
      OFFLINE_QUEUE_KEY,
      JSON.stringify(items.slice(-MAX_OFFLINE)),
    );
  } catch {
    /* ignore quota */
  }
}

function enqueueOffline(fix: QueuedFix) {
  const q = readOfflineQueue();
  const key = `${fix.recordedAt}|${fix.lat}|${fix.lng}`;
  if (q.some((x) => `${x.recordedAt}|${x.lat}|${x.lng}` === key)) return;
  q.push(fix);
  writeOfflineQueue(q);
}

async function flushOfflineQueue(token?: string) {
  const session = loadSession();
  if (!hasSessionCredential(session)) return;
  const t = session?.accessToken ?? token;
  if (!t) return;
  const q = readOfflineQueue();
  if (!q.length) return;
  let i = 0;
  for (; i < q.length; i++) {
    try {
      await api.postLocation(t, q[i]);
    } catch {
      writeOfflineQueue(q.slice(i));
      return;
    }
  }
  writeOfflineQueue([]);
}

export type SilentGpsState = {
  status: SilentGpsStatus;
  error: string | null;
  lastPostedAt: number | null;
};

function setGpsStatus(status: SilentGpsStatus, message: string | null = null) {
  gpsStatus = status;
  gpsError = message;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('niyoads:gps-status', {
        detail: { status, error: message, lastPostedAt: lastPostAt || null },
      }),
    );
  }
}

function deviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id =
        typeof crypto !== 'undefined' && 'randomUUID' in crypto
          ? crypto.randomUUID()
          : `web-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return `web-ephemeral-${Date.now()}`;
  }
}

async function postFix(pos: GeolocationPosition, token?: string) {
  const interval = postIntervalMs();
  const now = Date.now();
  const lat = pos.coords.latitude;
  const lng = pos.coords.longitude;
  const movedM =
    lastPostedLat != null && lastPostedLng != null
      ? haversineM(lastPostedLat, lastPostedLng, lat, lng)
      : Number.POSITIVE_INFINITY;
  const movedEnough = movedM >= MOVE_METERS;
  const minGap = movedEnough ? MOVE_MIN_INTERVAL_MS : interval;

  if (now - lastPostAt < minGap) {
    pending = pos;
    scheduleFlush(token, movedEnough ? MOVE_MIN_INTERVAL_MS : interval);
    return;
  }

  pending = null;
  streamSeq += 1;
  setGpsStatus('sending');
  const speedMs =
    typeof pos.coords.speed === 'number' &&
    Number.isFinite(pos.coords.speed) &&
    pos.coords.speed >= 0
      ? pos.coords.speed
      : null;
  const heading =
    typeof pos.coords.heading === 'number' &&
    Number.isFinite(pos.coords.heading) &&
    pos.coords.heading >= 0
      ? pos.coords.heading
      : null;
  const recordedAt =
    typeof pos.timestamp === 'number' && Number.isFinite(pos.timestamp)
      ? new Date(pos.timestamp).toISOString()
      : new Date().toISOString();
  const payload: QueuedFix = {
    lat,
    lng,
    accuracy:
      typeof pos.coords.accuracy === 'number' ? pos.coords.accuracy : undefined,
    speedKmh:
      speedMs != null ? Math.round(speedMs * 3.6 * 10) / 10 : undefined,
    headingDeg: heading != null ? Math.round(heading * 10) / 10 : undefined,
    recordedAt,
    deviceId: deviceId(),
    trackingSessionId: ensureTrackingSessionId(),
    locationSource: 'browser',
  };
  try {
    const result = await api.postLocation(token, payload);
    lastPostAt = Date.now();
    lastPostedLat = lat;
    lastPostedLng = lng;
    void flushOfflineQueue(token);
    if (result.adminForwarded === false) {
      setGpsStatus(
        'pending',
        'GPS reached CMS; forwarding to Admin is pending. CMS will retry automatically.',
      );
    } else {
      setGpsStatus('active');
    }
  } catch (err) {
    pending = pos;
    enqueueOffline(payload);
    const detail =
      err instanceof ApiError
        ? `CMS GPS update failed (${err.status}): ${err.message}`
        : 'CMS GPS update failed because the network is unavailable';
    setGpsStatus(
      'error',
      `${detail}. Buffered locally; retrying when the connection is available.`,
    );
    scheduleFlush(token, MOVE_MIN_INTERVAL_MS);
  }
}

function scheduleFlush(token?: string, waitMs?: number) {
  if (flushTimer != null) return;
  const wait = waitMs ?? postIntervalMs();
  flushTimer = window.setTimeout(() => {
    flushTimer = undefined;
    if (!running || !pending) return;
    const session = loadSession();
    if (!hasSessionCredential(session)) return;
    const t = session?.accessToken ?? token;
    void postFix(pending, t);
  }, wait);
}

function stopBrowserWatch() {
  if (watchId != null && 'geolocation' in navigator) {
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
  }
  if (positionPollId != null) {
    window.clearInterval(positionPollId);
    positionPollId = null;
  }
  positionRequestInFlight = false;
}

function handleBrowserPositionError(error: GeolocationPositionError) {
  if (!running) return;
  if (error.code === error.PERMISSION_DENIED) {
    setGpsStatus(
      'error',
      'Location permission was denied. Allow location for this site, then reopen CMS.',
    );
    stopBrowserWatch();
    running = false;
    return;
  }
  setGpsStatus(
    'waiting',
    error.code === error.POSITION_UNAVAILABLE
      ? 'Phone location is unavailable. Check that location services are enabled.'
      : 'Phone location timed out. Waiting for a fresh GPS fix.',
  );
}

function requestCurrentPosition(token?: string) {
  if (!running || positionRequestInFlight) return;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    return;
  }
  positionRequestInFlight = true;
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      positionRequestInFlight = false;
      if (running) void postFix(pos, token);
    },
    (error) => {
      positionRequestInFlight = false;
      handleBrowserPositionError(error);
    },
    WATCH_OPTIONS,
  );
}

function startBrowserWatch(token?: string) {
  if (!('geolocation' in navigator)) return;
  if (watchId == null) {
    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (!running) return;
        void postFix(pos, token);
      },
      handleBrowserPositionError,
      WATCH_OPTIONS,
    );
  }
  if (positionPollId == null) {
    requestCurrentPosition(token);
    positionPollId = window.setInterval(
      () => requestCurrentPosition(token ?? activeAccessToken),
      postIntervalMs(),
    );
  }
}

function onVisibilityChange() {
  if (!running) return;
  if (document.visibilityState === 'visible') {
    const session = loadSession();
    if (!hasSessionCredential(session)) return;
    startBrowserWatch(session?.accessToken ?? activeAccessToken);
    void flushOfflineQueue(session?.accessToken ?? activeAccessToken);
    setGpsStatus(
      gpsStatus === 'error' ? 'waiting' : gpsStatus === 'idle' ? 'waiting' : gpsStatus,
      gpsStatus === 'error' ? null : gpsError,
    );
  }
  // When hidden: leave watch running if the browser allows; OS may still suspend it.
}

function onOnline() {
  if (!running) return;
  const session = loadSession();
  if (!hasSessionCredential(session)) return;
  void flushOfflineQueue(session?.accessToken ?? activeAccessToken);
}

function bindLifecycleListeners() {
  if (typeof window === 'undefined') return;
  if (!visibilityBound) {
    document.addEventListener('visibilitychange', onVisibilityChange);
    visibilityBound = true;
  }
  if (!onlineBound) {
    window.addEventListener('online', onOnline);
    onlineBound = true;
  }
}

/**
 * Start continuous silent tracking after OTP / when Display mounts with a session.
 * Browser PWA only: watchPosition + periodic refreshes while the page is usable.
 */
export async function startSilentGps(accessToken?: string) {
  const session = loadSession();
  if (!hasSessionCredential(session)) return;
  const token = accessToken ?? session?.accessToken;
  if (running) return;

  if (typeof window !== 'undefined' && !window.isSecureContext) {
    setGpsStatus(
      'error',
      'Phone GPS requires CMS to be opened over HTTPS (or localhost).',
    );
    return;
  }
  if (!('geolocation' in navigator)) {
    setGpsStatus('error', 'This browser does not support phone location.');
    return;
  }

  // PWA product mode: never start Capacitor FGS even if an old APK bridge exists.
  if (!pwaGpsOnly()) {
    // Legacy escape hatch kept for Stage 2 experiments only.
    const bridge = typeof window !== 'undefined' ? window.NiyoAdsGps : undefined;
    if (token && bridge?.start) {
      try {
        await bridge.start({
          accessToken: token,
          intervalMs: postIntervalMs(),
          deviceId: deviceId(),
          trackingSessionId: ensureTrackingSessionId(),
        });
      } catch {
        /* fall through to browser */
      }
    }
  }

  running = true;
  activeAccessToken = token;
  ensureTrackingSessionId();
  setGpsStatus('requesting');
  bindLifecycleListeners();
  void flushOfflineQueue(token);
  startBrowserWatch(token);
  setGpsStatus('waiting', 'Location tracking started; waiting for a GPS fix.');
}

/**
 * CMS logout / OTP expiry: stop browser GPS and mark Admin tracking inactive.
 * (PWA cannot keep posting without exposing a tracking credential in JS.)
 */
export async function endCmsSessionKeepTracking(accessToken?: string) {
  return stopVehicleTracking(accessToken);
}

/**
 * Explicit stop: clear watch, flush queue best-effort, mark GPS inactive.
 */
export async function stopSilentGps(accessToken?: string) {
  return stopVehicleTracking(accessToken);
}

export async function stopVehicleTracking(accessToken?: string) {
  running = false;
  activeAccessToken = undefined;
  lastPostedLat = null;
  lastPostedLng = null;
  pending = null;
  if (flushTimer != null) {
    window.clearTimeout(flushTimer);
    flushTimer = undefined;
  }
  stopBrowserWatch();

  const session = loadSession();
  const token = accessToken ?? session?.accessToken;
  if (token) {
    try {
      await flushOfflineQueue(token);
    } catch {
      /* ignore */
    }
    try {
      await api.stopLocation(token);
    } catch {
      /* ignore — Admin freshness will mark Stale/Offline */
    }
  }
  clearTrackingSessionId();
  setGpsStatus('idle');
}

export function getSilentGpsError() {
  return gpsError;
}

export function getSilentGpsStatus() {
  return gpsStatus;
}

export function getSilentGpsState(): SilentGpsState {
  return {
    status: gpsStatus,
    error: gpsError,
    lastPostedAt: lastPostAt || null,
  };
}

export function isSilentGpsRunning() {
  return running;
}

/** Current auto-send interval (ms). */
export function getSilentGpsIntervalMs() {
  return postIntervalMs();
}

declare global {
  interface Window {
    /** Legacy Capacitor bridge — unused in PWA-only mode. */
    NiyoAdsGps?: {
      start?: (opts: {
        accessToken: string;
        intervalMs?: number;
        deviceId?: string;
        trackingSessionId?: string;
      }) => Promise<void> | void;
      stop?: () => Promise<void> | void;
    };
  }
}
