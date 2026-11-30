/**
 * Native Capacitor GPS bridge — DISABLED for PWA-only product mode.
 *
 * Stage 2 Kotlin FGS / niyoads-silent-gps remains in the repo for reference but
 * must not be registered for the CMS Display PWA. Tracking uses browser
 * geolocation (silentGps.ts) with OTP Bearer auth only.
 *
 * Re-enable only with VITE_ENABLE_NATIVE_GPS=true AND an intentional APK build.
 */

export function installNativeGpsBridge() {
  // No-op: do not attach window.NiyoAdsGps for the PWA product.
  if (typeof window === 'undefined') return;
  if (window.NiyoAdsGps) {
    try {
      delete window.NiyoAdsGps;
    } catch {
      window.NiyoAdsGps = undefined;
    }
  }
}
