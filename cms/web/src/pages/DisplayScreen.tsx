import { useCallback, useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError, api, type DashboardResponse } from '../lib/api';
import {
  clearSession,
  hasSessionCredential,
  loadSession,
} from '../lib/session';
import {
  endCmsSessionKeepTracking,
  startSilentGps,
  stopSilentGps,
} from '../lib/silentGps';
import {
  advanceOfflineSnapshot,
  cacheAssignedVideos,
  cachedNativeVideoUrl,
  cleanupUnassignedImages,
  isCampaignExpired,
  loadDisplaySnapshot,
  pendingPlaybackEvents,
  queuePlaybackEvent,
  removePlaybackEvent,
  saveDisplaySnapshot,
} from '../lib/displayOffline';
import { useOnline } from '../hooks/useOnline';

/** Top-left corner long-press (ms) to open operator chrome — not discoverable by passengers. */
const OPS_LONG_PRESS_MS = 2800;
const OPS_HOTZONE_PX = 56;
/** Operator chrome (incl. Log out) auto-hides after this many ms (1 minute). */
const OPS_VISIBLE_MS = 60_000;
const POLL_ONLINE_MS = 8_000;
const POLL_OFFLINE_MS = 4_000;
const POLL_BACKOFF_MAX_MS = 30_000;
const IMAGE_DEFAULT_DWELL_MS = 15_000;
/** Image creatives only — videos must not enter Cache Storage (Range breakage). */
const MEDIA_CACHE = 'cms-ad-media-images-v2';
function isPlayableMediaUrl(url: string | null | undefined): url is string {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  // Absolute http(s) or same-origin relative path (works through HTTPS tunnels)
  if (/^https?:\/\//i.test(trimmed)) return true;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true;
  return false;
}

function isVideoUrl(url: string) {
  return /\.(mp4|webm|ogg|m4v)(\?|$)/i.test(url) || /\/video\//i.test(url);
}

function requestDisplayFullscreen(el: HTMLElement | null) {
  if (!el) return;
  const anyEl = el as HTMLElement & {
    webkitRequestFullscreen?: () => Promise<void> | void;
    msRequestFullscreen?: () => Promise<void> | void;
  };
  try {
    if (document.fullscreenElement) return;
    if (typeof anyEl.requestFullscreen === 'function') {
      void anyEl.requestFullscreen().catch(() => {
        /* browser may require a gesture; kiosk MDMs force this separately */
      });
      return;
    }
    if (typeof anyEl.webkitRequestFullscreen === 'function') {
      void anyEl.webkitRequestFullscreen();
    } else if (typeof anyEl.msRequestFullscreen === 'function') {
      void anyEl.msRequestFullscreen();
    }
  } catch {
    /* ignore — CSS/PWA fullscreen is the primary path */
  }
}

/**
 * Prefetch upcoming creatives as opaque network warm-up only.
 * Do NOT put videos into Cache API — full-body puts break Range requests used by
 * video elements on mobile Chrome / installed PWAs (black screen after media_playback_error).
 */
async function warmCreativeUrl(url: string) {
  if (!url || isVideoUrl(url)) return;
  // Cross-origin campaign creatives (Supabase) — warm via plain fetch only.
  // Do not Cache API them; SW/cache mismatches cause black Display frames.
  try {
    if (/^https?:\/\//i.test(url) && typeof window !== 'undefined') {
      const absolute = new URL(url, window.location.href);
      if (absolute.origin !== window.location.origin) {
        void fetch(url, { mode: 'no-cors', credentials: 'omit' }).catch(
          () => undefined,
        );
        return;
      }
    }
  } catch {
    return;
  }
  if (typeof caches === 'undefined') return;
  try {
    const cache = await caches.open(MEDIA_CACHE);
    const hit = await cache.match(url);
    if (hit) return;
    const res = await fetch(url, { mode: 'cors', credentials: 'omit' });
    if (res.ok) await cache.put(url, res.clone());
  } catch {
    /* ignore — images only */
  }
}

function ensureInlineMuted(el: HTMLVideoElement | null) {
  if (!el) return;
  el.muted = true;
  el.defaultMuted = true;
  el.playsInline = true;
  el.setAttribute('muted', '');
  el.setAttribute('playsinline', '');
  el.setAttribute('webkit-playsinline', '');
  el.setAttribute('autoplay', '');
}

async function tryPlay(el: HTMLVideoElement | null) {
  if (!el) return;
  ensureInlineMuted(el);
  try {
    await el.play();
  } catch {
    // Retry once after a short delay (Safari / Chrome autoplay quirks over tunnel).
    window.setTimeout(() => {
      ensureInlineMuted(el);
      void el.play().catch(() => undefined);
    }, 250);
  }
}

/**
 * Full-viewport ad player. Phone installs stay portrait (vertical).
 * Pass ?landscape=1 to restore the old portrait→landscape CSS rotate for
 * vehicle landscape tablets. Dual video slots keep ad playback seamless;
 * the ad stage blocks passenger touch input.
 */
export function DisplayScreen() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const session = loadSession();
  const online = useOnline();
  const screenId = session?.screen?.id;
  const rootRef = useRef<HTMLDivElement>(null);
  const slotRefs = [
    useRef<HTMLVideoElement>(null),
    useRef<HTMLVideoElement>(null),
  ] as const;
  const longPressTimer = useRef<number | null>(null);
  const opsHideTimer = useRef<number | null>(null);
  const advancingRef = useRef(false);
  const missingMediaHandled = useRef<string | null>(null);
  const imageTimer = useRef<number | null>(null);
  const pollBackoff = useRef(POLL_ONLINE_MS);
  const playbackSyncInFlight = useRef(false);
  const activeSlotRef = useRef<0 | 1>(0);
  const playingIdRef = useRef<string | null>(null);
  const swapGenRef = useRef(0);
  const startedPlaybackIds = useRef(new Set<string>());
  const [data, setData] = useState<DashboardResponse | null>(() =>
    !navigator.onLine ? loadDisplaySnapshot(screenId) : null,
  );
  // After login/display load: Log out visible for OPS_VISIBLE_MS (1 min). ?ops=0 forces hidden.
  const [opsOpen, setOpsOpen] = useState(() => {
    const v = searchParams.get('ops') ?? searchParams.get('unlock');
    if (v === '0' || v === 'false') return false;
    return true;
  });
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [mediaError, setMediaError] = useState(false);
  const [activeSlot, setActiveSlot] = useState<0 | 1>(0);
  const [slotSrc, setSlotSrc] = useState<[string | null, string | null]>([
    null,
    null,
  ]);
  const [imageSrc, setImageSrc] = useState<string | null>(null);
  const [imageReadyId, setImageReadyId] = useState<string | null>(null);
  const [offlineVideo, setOfflineVideo] = useState<{
    queueItemId: string;
    url: string;
  } | null>(null);
  const [viewportPortrait, setViewportPortrait] = useState(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(orientation: portrait)').matches
      : false,
  );
  const [locationReady, setLocationReady] = useState(false);
  const [locationDenied, setLocationDenied] = useState(false);
  const [locationRequesting, setLocationRequesting] = useState(false);
  const [locationAttempt, setLocationAttempt] = useState(0);
  const hasCredential = hasSessionCredential(session);

  // Default: keep phone vertical. Opt into landscape rotate with ?landscape=1
  const rotateStage =
    viewportPortrait && searchParams.get('landscape') === '1';

  function applyDashboard(dash: DashboardResponse) {
    if (screenId && dash.screen.id === screenId) {
      try {
        saveDisplaySnapshot(screenId, dash);
      } catch (error) {
        console.warn('Display queue snapshot could not be persisted', error);
      }
      if (data) {
        void cleanupUnassignedImages(data, dash).catch((error: unknown) => {
          console.warn('Expired image creatives could not be cleaned up', error);
        });
      }
    }
    setData(dash);
  }

  function clearOpsHideTimer() {
    if (opsHideTimer.current) {
      window.clearTimeout(opsHideTimer.current);
      opsHideTimer.current = null;
    }
  }

  function scheduleOpsHide() {
    clearOpsHideTimer();
    opsHideTimer.current = window.setTimeout(() => {
      opsHideTimer.current = null;
      setOpsOpen(false);
    }, OPS_VISIBLE_MS);
  }

  function openOpsChrome() {
    setOpsOpen(true);
  }

  function openLogoutConfirmation() {
    clearOpsHideTimer();
    setLogoutConfirmOpen(true);
  }

  function closeLogoutConfirmation() {
    setLogoutConfirmOpen(false);
    if (opsOpen) scheduleOpsHide();
  }

  const requestLocationAccess = useCallback(async () => {
    if (!hasCredential) return;
    const token = session?.accessToken;
    setLocationRequesting(true);
    setLocationDenied(false);
    // PWA / Chrome: geolocation requires a secure context (HTTPS or localhost).
    if (typeof window !== 'undefined' && !window.isSecureContext) {
      setLocationDenied(true);
      setLocationRequesting(false);
      return;
    }
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      setLocationDenied(true);
      setLocationRequesting(false);
      return;
    }
    try {
      await new Promise<void>((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(
          () => resolve(),
          (error) => reject(error),
          { enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 },
        );
      });
      setLocationReady(true);
      void startSilentGps(token);
    } catch (error) {
      if (
        error instanceof GeolocationPositionError &&
        error.code === error.PERMISSION_DENIED
      ) {
        setLocationDenied(true);
      } else {
        // Timeout / temporary unavailable — still start watch; Admin may go Live shortly.
        setLocationReady(true);
        void startSilentGps(token);
      }
    } finally {
      setLocationRequesting(false);
    }
  }, [hasCredential, session?.accessToken]);

  async function doLogout() {
    const token = session?.accessToken;
    setLogoutConfirmOpen(false);
    // PWA: stop browser GPS before clearing session (OTP Bearer required for /location/stop).
    try {
      await stopSilentGps(token);
    } catch {
      /* ignore */
    }
    clearSession();
    navigate('/', { replace: true });
    if (token) {
      try {
        await api.logout(token);
      } catch {
        /* ignore */
      }
    }
  }

  useEffect(() => {
    if (!hasCredential) {
      navigate('/', { replace: true });
      return;
    }
    void requestLocationAccess();
  }, [hasCredential, locationAttempt, navigate, requestLocationAccess]);

  useEffect(() => {
    if (!hasCredential || !locationReady) {
      return;
    }

    let cancelled = false;
    let timer: number | undefined;

    async function load() {
      try {
        if (navigator.onLine) await syncPendingPlaybackEvents();
        const dash = await api.dashboard(session!.accessToken);
        if (!cancelled) {
          applyDashboard(dash);
          pollBackoff.current = POLL_ONLINE_MS;
        }
      } catch (err) {
        if (!cancelled) {
          // Keep last dashboard snapshot when offline; only clear creative on auth loss.
          if (
            err instanceof ApiError &&
            (err.status === 401 || err.status === 403)
          ) {
            void endCmsSessionKeepTracking();
            clearSession();
            navigate('/', { replace: true });
            return;
          }
          if (!data && screenId) {
            const cached = loadDisplaySnapshot(screenId);
            if (cached) applyDashboard(cached);
          }
          pollBackoff.current = Math.min(
            pollBackoff.current * 1.5,
            POLL_BACKOFF_MAX_MS,
          );
        }
      } finally {
        if (!cancelled) {
          const base = navigator.onLine ? pollBackoff.current : POLL_OFFLINE_MS;
          timer = window.setTimeout(() => void load(), base);
        }
      }
    }

    void load();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [locationReady, online]);

  // Soft-lock: discourage accidental leave. Cannot block Android system nav / Home.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);

    const guardToken = 'cms-display-kiosk';
    try {
      if (window.history.state?.cmsDisplayKiosk !== true) {
        window.history.pushState(
          { cmsDisplayKiosk: true, guardToken },
          '',
          window.location.href,
        );
      }
    } catch {
      /* ignore */
    }
    const onPopState = () => {
      try {
        window.history.pushState(
          { cmsDisplayKiosk: true, guardToken },
          '',
          window.location.href,
        );
      } catch {
        /* ignore */
      }
    };
    window.addEventListener('popstate', onPopState);

    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('popstate', onPopState);
    };
  }, []);

  // Best-effort browser fullscreen (MDM/kiosk still required on Android).
  useEffect(() => {
    requestDisplayFullscreen(rootRef.current);
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        requestDisplayFullscreen(rootRef.current);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  // Keep phone vertical; optional landscape lock only when ?landscape=1.
  useEffect(() => {
    const mq = window.matchMedia('(orientation: portrait)');
    const sync = () => setViewportPortrait(mq.matches);
    sync();
    mq.addEventListener('change', sync);

    const wantLandscape = searchParams.get('landscape') === '1';
    const tryLock = () => {
      const orientApi = screen.orientation as ScreenOrientation & {
        lock?: (orientation: string) => Promise<void>;
      };
      if (typeof orientApi?.lock !== 'function') return;
      void orientApi
        .lock(wantLandscape ? 'landscape' : 'portrait')
        .catch(() => {
          /* ignored on unsupported browsers */
        });
    };
    tryLock();
    const onVis = () => {
      if (document.visibilityState === 'visible') tryLock();
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      mq.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', onVis);
      try {
        screen.orientation?.unlock?.();
      } catch {
        /* ignore */
      }
    };
  }, [searchParams]);

  useEffect(() => {
    return () => {
      if (longPressTimer.current) window.clearTimeout(longPressTimer.current);
      if (imageTimer.current) window.clearTimeout(imageTimer.current);
      clearOpsHideTimer();
    };
  }, []);

  // Ops chrome (Log out included) visible ~1 min, then auto-hide. Pause while OTP dialog open.
  useEffect(() => {
    if (!opsOpen || logoutConfirmOpen) {
      clearOpsHideTimer();
      return;
    }
    scheduleOpsHide();
    return () => clearOpsHideTimer();
  }, [opsOpen, logoutConfirmOpen]);

  const playing = data?.currentlyPlaying ?? null;
  const mediaUrl = playing?.mediaUrl ?? null;
  const canShowCreative = isPlayableMediaUrl(mediaUrl) && !mediaError;

  // New queue item / creative → clear sticky errors from a previous demo MP4 fail
  // (otherwise canShowCreative stays false and Display stays black).
  useEffect(() => {
    setMediaError(false);
    setImageReadyId(null);
  }, [playing?.id, mediaUrl]);

  useEffect(() => {
    if (!online) return;
    void syncPendingPlaybackEvents().then((synced) => {
      if (synced) void refreshDashboard();
    });
  }, [online]);

  useEffect(() => {
    if (!online || !screenId || !hasSessionCredential(session)) return;
    let cancelled = false;
    const sendHeartbeat = async () => {
      try {
        await api.playerHeartbeat(session.accessToken, {
          queueItemId: playing?.id,
          status: mediaError ? 'error' : playing ? 'playing' : 'idle',
          playbackError: mediaError ? 'media_playback_error' : undefined,
        });
      } catch (error) {
        if (cancelled) return;
        if (
          error instanceof ApiError &&
          (error.status === 401 || error.status === 403)
        ) {
          void endCmsSessionKeepTracking();
          clearSession();
          navigate('/', { replace: true });
        } else {
          console.warn('Display heartbeat will retry', error);
        }
      }
    };
    void sendHeartbeat();
    const timer = window.setInterval(() => void sendHeartbeat(), 20_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [online, screenId, playing?.id, mediaError]);

  async function sendPlaybackEvent(
    event: ReturnType<typeof pendingPlaybackEvents>[number],
  ) {
    if (!hasSessionCredential(session)) return;
    if (event.type === 'start') {
      await api.playerStart(
        session.accessToken,
        event.queueItemId,
        event.occurredAt,
      );
    } else if (event.type === 'complete') {
      await api.playerComplete(
        session.accessToken,
        event.queueItemId,
        event.occurredAt,
      );
    } else {
      await api.playerFail(
        session.accessToken,
        event.queueItemId,
        event.reason,
        event.occurredAt,
      );
    }
  }

  async function syncPendingPlaybackEvents() {
    if (
      !online ||
      !screenId ||
      !hasSessionCredential(session) ||
      playbackSyncInFlight.current
    ) {
      return false;
    }
    playbackSyncInFlight.current = true;
    try {
      for (const event of pendingPlaybackEvents(screenId)) {
        await sendPlaybackEvent(event);
        removePlaybackEvent(screenId, event);
      }
      return true;
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.status === 401 || error.status === 403)
      ) {
        void endCmsSessionKeepTracking();
        clearSession();
        navigate('/', { replace: true });
      } else {
        console.warn('Pending display playback event will be retried', error);
      }
      return false;
    } finally {
      playbackSyncInFlight.current = false;
    }
  }

  async function recordPlaybackStart(queueItemId: string) {
    if (
      !hasSessionCredential(session) ||
      startedPlaybackIds.current.has(queueItemId) ||
      !screenId
    ) {
      return;
    }
    startedPlaybackIds.current.add(queueItemId);
    if (startedPlaybackIds.current.size > 64) {
      const oldest = startedPlaybackIds.current.values().next().value;
      if (oldest) startedPlaybackIds.current.delete(oldest);
    }
    const event = {
      type: 'start' as const,
      queueItemId,
      occurredAt: new Date().toISOString(),
    };
    try {
      queuePlaybackEvent(screenId, event);
    } catch (error) {
      console.error('Playback start could not be saved for synchronization', error);
    }
    if (online) await syncPendingPlaybackEvents();
  }

  function advanceOffline(queueItemId: string, occurredAt: string) {
    if (!screenId || !data) return;
    applyDashboard(advanceOfflineSnapshot(data, queueItemId, occurredAt));
    setMediaError(false);
    setImageReadyId(null);
  }

  async function refreshDashboard() {
    if (!hasSessionCredential(session)) return;
    try {
      const dash = await api.dashboard(session.accessToken);
      applyDashboard(dash);
      setMediaError(false);
      pollBackoff.current = POLL_ONLINE_MS;
    } catch {
      /* keep last frame; poll loop continues */
    }
  }

  async function advanceComplete(queueItemId: string) {
    if (
      !hasSessionCredential(session) ||
      advancingRef.current ||
      !screenId
    ) return;
    advancingRef.current = true;
    const event = {
      type: 'complete' as const,
      queueItemId,
      occurredAt: new Date().toISOString(),
    };
    try {
      queuePlaybackEvent(screenId, event);
      const synced = await syncPendingPlaybackEvents();
      if (synced) {
        await refreshDashboard();
      } else {
        advanceOffline(queueItemId, event.occurredAt);
      }
    } catch (error) {
      console.error('Playback completion could not be persisted', error);
      advanceOffline(queueItemId, event.occurredAt);
    } finally {
      advancingRef.current = false;
    }
  }

  async function advanceFail(queueItemId: string, reason: string) {
    if (
      !hasSessionCredential(session) ||
      advancingRef.current ||
      !screenId
    ) return;
    advancingRef.current = true;
    const event = {
      type: 'fail' as const,
      queueItemId,
      reason,
      occurredAt: new Date().toISOString(),
    };
    try {
      queuePlaybackEvent(screenId, event);
      const synced = await syncPendingPlaybackEvents();
      if (synced) {
        await refreshDashboard();
      } else {
        advanceOffline(queueItemId, event.occurredAt);
      }
    } catch (error) {
      console.error('Playback failure could not be persisted', error);
      advanceOffline(queueItemId, event.occurredAt);
    } finally {
      advancingRef.current = false;
    }
  }

  // Warm upcoming image creatives only (videos stay NetworkOnly — see vite SW).
  useEffect(() => {
    if (canShowCreative && mediaUrl) {
      void warmCreativeUrl(mediaUrl);
    }
    const upcoming = data?.upcomingQueue ?? [];
    for (const item of upcoming) {
      if (!isCampaignExpired(item) && isPlayableMediaUrl(item.mediaUrl)) {
        void warmCreativeUrl(item.mediaUrl);
      }
    }
  }, [canShowCreative, mediaUrl, data?.upcomingQueue]);

  useEffect(() => {
    if (!screenId || !data || !online) return;
    void cacheAssignedVideos(screenId, data).catch((error: unknown) => {
      console.warn('Assigned media could not be cached for offline playback', error);
    });
  }, [screenId, data?.currentlyPlaying?.id, data?.upcomingQueue, online]);

  // Dual-slot video: keep showing previous ad until next slot can play.
  useEffect(() => {
    if (!playing?.id || !isPlayableMediaUrl(mediaUrl)) {
      playingIdRef.current = null;
      setOfflineVideo(null);
      setSlotSrc([null, null]);
      setImageSrc(null);
      setImageReadyId(null);
      return;
    }

    if (!isVideoUrl(mediaUrl)) {
      playingIdRef.current = playing.id;
      setOfflineVideo(null);
      setImageSrc(mediaUrl);
      setSlotSrc([null, null]);
      return;
    }

    setOfflineVideo(null);
    setImageReadyId(null);
    setImageSrc(null);
    if (playingIdRef.current === playing.id) return;

    const gen = ++swapGenRef.current;
    const currentActive = activeSlotRef.current;
    const currentSrc = slotSrc[currentActive];

    // First video or empty: load onto active slot immediately.
    if (!currentSrc) {
      playingIdRef.current = playing.id;
      setSlotSrc((prev) => {
        const next: [string | null, string | null] = [prev[0], prev[1]];
        next[currentActive] = mediaUrl;
        return next;
      });
      requestAnimationFrame(() => {
        void tryPlay(slotRefs[currentActive].current);
      });
      return;
    }

    if (currentSrc === mediaUrl) {
      playingIdRef.current = playing.id;
      void tryPlay(slotRefs[currentActive].current);
      return;
    }

    const inactive: 0 | 1 = currentActive === 0 ? 1 : 0;
    setSlotSrc((prev) => {
      const next: [string | null, string | null] = [prev[0], prev[1]];
      next[inactive] = mediaUrl;
      return next;
    });

    const promote = () => {
      if (swapGenRef.current !== gen) return;
      activeSlotRef.current = inactive;
      playingIdRef.current = playing.id;
      setActiveSlot(inactive);
      void tryPlay(slotRefs[inactive].current);
      const other = slotRefs[currentActive].current;
      try {
        other?.pause();
      } catch {
        /* ignore */
      }
    };

    // Wait a tick so React applies inactive src, then listen for readiness.
    const timer = window.setTimeout(() => {
      if (swapGenRef.current !== gen) return;
      const el = slotRefs[inactive].current;
      if (!el) {
        promote();
        return;
      }
      if (el.readyState >= 3) {
        promote();
        return;
      }
      const onReady = () => {
        el.removeEventListener('canplay', onReady);
        el.removeEventListener('loadeddata', onReady);
        promote();
      };
      el.addEventListener('canplay', onReady);
      el.addEventListener('loadeddata', onReady);
      try {
        el.load();
      } catch {
        /* ignore */
      }
      window.setTimeout(() => {
        el.removeEventListener('canplay', onReady);
        el.removeEventListener('loadeddata', onReady);
        promote();
      }, 3000);
    }, 50);

    return () => {
      window.clearTimeout(timer);
    };
    // slotSrc intentionally omitted — we only react to PLAYING identity/url changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing?.id, mediaUrl]);

  useEffect(() => {
    if (
      !offlineVideo ||
      offlineVideo.queueItemId !== playing?.id ||
      !isVideoUrl(mediaUrl ?? '')
    ) {
      return;
    }
    const video = slotRefs[activeSlotRef.current].current;
    if (!video) return;
    video.load();
    void tryPlay(video);
  }, [offlineVideo, playing?.id]);


  // Warm inactive slot with next queued video while current plays.
  useEffect(() => {
    const upcoming = data?.upcomingQueue ?? [];
    const nextUrl = upcoming.find(
      (item) => isPlayableMediaUrl(item.mediaUrl) && isVideoUrl(item.mediaUrl),
    )?.mediaUrl;
    if (!nextUrl || nextUrl === mediaUrl) return;
    const inactive: 0 | 1 = activeSlotRef.current === 0 ? 1 : 0;
    setSlotSrc((prev) => {
      if (prev[inactive] === nextUrl) return prev;
      // Don't overwrite a slot currently holding the active creative.
      if (prev[inactive] && prev[inactive] === mediaUrl) return prev;
      const next: [string | null, string | null] = [prev[0], prev[1]];
      next[inactive] = nextUrl;
      return next;
    });
  }, [data?.upcomingQueue, mediaUrl, activeSlot]);

  // PLAYING without a valid mediaUrl → fail + promote next (or black idle).
  useEffect(() => {
    if (!playing?.id) {
      missingMediaHandled.current = null;
      return;
    }
    if (isPlayableMediaUrl(playing.mediaUrl)) return;
    if (missingMediaHandled.current === playing.id) return;
    missingMediaHandled.current = playing.id;
    void advanceFail(playing.id, 'missing_media_url');
  }, [playing?.id, playing?.mediaUrl]);

  // Image dwell: after durationSec, complete and advance.
  useEffect(() => {
    if (imageTimer.current) {
      window.clearTimeout(imageTimer.current);
      imageTimer.current = null;
    }
    if (!canShowCreative || !mediaUrl || !playing?.id) return;
    if (isVideoUrl(mediaUrl)) return;
    if (imageReadyId !== playing.id) return;
    const dwellMs = Math.max(
      3_000,
      (playing.durationSec && playing.durationSec > 0
        ? playing.durationSec
        : IMAGE_DEFAULT_DWELL_MS / 1000) * 1000,
    );
    imageTimer.current = window.setTimeout(() => {
      void advanceComplete(playing.id);
    }, dwellMs);
    return () => {
      if (imageTimer.current) {
        window.clearTimeout(imageTimer.current);
        imageTimer.current = null;
      }
    };
  }, [
    canShowCreative,
    mediaUrl,
    playing?.id,
    playing?.durationSec,
    imageReadyId,
  ]);

  // Media load/decode error → fail current and fetch next (or black).
  useEffect(() => {
    if (!mediaError || !playing?.id) return;
    void advanceFail(playing.id, 'media_playback_error');
  }, [mediaError, playing?.id]);

  function clearLongPress() {
    if (longPressTimer.current) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  }

  function startOpsLongPress(clientX: number, clientY: number) {
    clearLongPress();
    if (clientX > OPS_HOTZONE_PX || clientY > OPS_HOTZONE_PX) return;
    longPressTimer.current = window.setTimeout(() => {
      longPressTimer.current = null;
      openOpsChrome();
    }, OPS_LONG_PRESS_MS);
  }

  /** Brief corner tap (hotzone) also reveals ops — same as long-press unlock. */
  function onCornerBriefTap(clientX: number, clientY: number) {
    if (clientX > OPS_HOTZONE_PX || clientY > OPS_HOTZONE_PX) return;
    if (opsOpen || logoutConfirmOpen) return;
    openOpsChrome();
  }

  function blockSurfaceInteraction(e: SyntheticEvent) {
    e.preventDefault();
    e.stopPropagation();
  }

  async function handleVideoError(slot: 0 | 1) {
    if (
      !playing?.id ||
      !mediaUrl ||
      offlineVideo?.queueItemId === playing.id
    ) {
      setMediaError(true);
      return;
    }
    try {
      const localUrl = screenId
        ? await cachedNativeVideoUrl(screenId, {
            id: playing.id,
            mediaUrl,
          })
        : null;
      if (localUrl && activeSlotRef.current === slot) {
        setOfflineVideo({ queueItemId: playing.id, url: localUrl });
        setMediaError(false);
      } else {
        setMediaError(true);
      }
    } catch (error) {
      console.warn('Cached video could not be opened', error);
      setMediaError(true);
    }
  }

  const showVideoFrame = Boolean(
    canShowCreative &&
    mediaUrl &&
    isVideoUrl(mediaUrl) &&
    (slotSrc[0] || slotSrc[1]),
  );
  const showImageFrame = Boolean(canShowCreative && imageSrc);

  if (hasCredential && !locationReady) {
    return (
      <div className="flex h-dvh w-dvw items-center justify-center bg-black px-6 text-center text-[var(--cms-ink)]">
        <div className="max-w-md space-y-4">
          {locationDenied ? (
            <>
              <p className="text-lg font-medium">
                Location access is required to open the Display Screen.
              </p>
              <p className="text-sm text-[var(--cms-muted)]">
                {typeof window !== 'undefined' && !window.isSecureContext
                  ? 'This page is not a secure context (http://LAN-IP). Chrome blocks GPS here. Open CMS over HTTPS (or http://127.0.0.1 on this device), then Retry.'
                  : 'Allow location for this site in the browser (lock icon → Permissions), turn on device Location, then Retry.'}
              </p>
              <button
                type="button"
                className="inline-flex min-h-11 items-center justify-center rounded-xl border border-[var(--cms-border)] px-4 py-3 font-semibold"
                onClick={() => setLocationAttempt((value) => value + 1)}
              >
                Retry
              </button>
            </>
          ) : (
            <p className="text-sm text-[var(--cms-muted)]">
              {locationRequesting
                ? 'Requesting location access…'
                : 'Checking location access…'}
            </p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      className={`display-root display-kiosk relative h-dvh w-dvw overflow-hidden bg-black text-[var(--cms-ink)]${
        opsOpen ? '' : ' display-kiosk--locked'
      }${rotateStage ? ' display-root--portrait-rotate' : ''}`}
      role="presentation"
      onContextMenu={blockSurfaceInteraction}
      onDragStart={blockSurfaceInteraction}
      onClick={(e) => {
        e.preventDefault();
      }}
      onDoubleClick={blockSurfaceInteraction}
      onPointerDown={(e) => {
        if (e.button === 2) {
          e.preventDefault();
          return;
        }
        startOpsLongPress(e.clientX, e.clientY);
      }}
      onPointerUp={(e) => {
        const started = longPressTimer.current != null;
        clearLongPress();
        // Brief corner tap: pointer up before long-press fires → reveal ops ~1 min
        if (started) onCornerBriefTap(e.clientX, e.clientY);
      }}
      onPointerCancel={clearLongPress}
      onPointerLeave={clearLongPress}
      onTouchStart={(e) => {
        // Swallow multi-touch / pinch on the stage; allow single-finger hotzone only
        if (e.touches.length > 1) e.preventDefault();
      }}
      onTouchMove={(e) => {
        e.preventDefault();
        clearLongPress();
      }}
      onTouchEnd={(e) => {
        if (e.touches.length === 0) clearLongPress();
      }}
      onWheel={blockSurfaceInteraction}
      onScroll={blockSurfaceInteraction}
    >
      {/* Signage stage — landscape fullscreen; portrait phones CSS-rotated 90°.
          pointer-events/touch-action none so ads never take gestures; root still gets
          top-left long-press. Only Log out + OTP overlay are interactive. */}
      <div
        className="display-stage absolute inset-0 flex items-center justify-center bg-black"
        aria-hidden="true"
      >
        {showVideoFrame || showImageFrame ? (
          <div
            className="display-frame display-frame--landscape relative overflow-hidden bg-black"
            data-orient="landscape"
          >
            {showVideoFrame ? (
              <>
                {([0, 1] as const).map((slot) => (
                  <video
                    key={`slot-${slot}`}
                    ref={(el) => {
                      slotRefs[slot].current = el;
                      ensureInlineMuted(el);
                    }}
                    className={`display-media absolute inset-0 h-full w-full object-contain bg-black ${
                      activeSlot === slot
                        ? 'z-[1] opacity-100'
                        : 'z-0 opacity-0'
                    }`}
                    src={
                      offlineVideo?.queueItemId === playing?.id &&
                      activeSlot === slot
                        ? offlineVideo.url
                        : (slotSrc[slot] ?? undefined)
                    }
                    muted
                    playsInline
                    preload="auto"
                    autoPlay={activeSlot === slot}
                    controls={false}
                    disablePictureInPicture
                    disableRemotePlayback
                    controlsList="nodownload nofullscreen noremoteplayback noplaybackrate"
                    onContextMenu={blockSurfaceInteraction}
                    onClick={blockSurfaceInteraction}
                    onLoadedData={() => {
                      if (activeSlot === slot)
                        void tryPlay(slotRefs[slot].current);
                    }}
                    onCanPlay={() => {
                      if (activeSlot === slot)
                        void tryPlay(slotRefs[slot].current);
                    }}
                    onPlaying={() => {
                      if (activeSlot === slot && playing?.id) {
                        void recordPlaybackStart(playing.id);
                      }
                    }}
                    onEnded={() => {
                      if (activeSlot === slot && playing?.id) {
                        void advanceComplete(playing.id);
                      }
                    }}
                    onError={() => {
                      if (activeSlot === slot) void handleVideoError(slot);
                    }}
                  />
                ))}
              </>
            ) : (
              <img
                className="display-media absolute inset-0 h-full w-full object-contain bg-black"
                src={imageSrc!}
                alt=""
                draggable={false}
                onLoad={() => {
                  if (playing?.id) {
                    setImageReadyId(playing.id);
                    void recordPlaybackStart(playing.id);
                  }
                }}
                onContextMenu={blockSurfaceInteraction}
                onClick={blockSurfaceInteraction}
                onError={() => setMediaError(true)}
              />
            )}
          </div>
        ) : null}
      </div>

      {/* Compact Log out only — GPS stays silent (notification / native FGS). */}
      {opsOpen ? (
        <div
          className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-start justify-end gap-2 safe-top px-2 py-1.5"
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="display-ops-logout pointer-events-auto rounded border border-[var(--cms-border)] bg-black/75 px-2 py-0.5 text-[10px] font-semibold leading-tight tracking-wide backdrop-blur-md"
            onClick={openLogoutConfirmation}
          >
            Log out
          </button>
        </div>
      ) : null}

      {logoutConfirmOpen ? (
        <div
          className="absolute inset-0 z-30 flex items-center justify-center bg-black/75 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm logout"
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="w-full max-w-[280px] rounded-xl border border-[var(--cms-border)] bg-[var(--cms-bg-elevated)] p-4 shadow-lg">
            <p className="text-center text-sm font-semibold">
              Log out of this vehicle display?
            </p>
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                className="flex-1 rounded-lg border border-[var(--cms-border)] py-2 text-xs font-semibold text-[var(--cms-muted)]"
                onClick={closeLogoutConfirmation}
              >
                Cancel
              </button>
              <button
                type="button"
                className="flex-1 rounded-lg bg-[var(--cms-accent)] py-2 text-xs font-semibold text-white"
                onClick={() => void doLogout()}
              >
                Log out
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
