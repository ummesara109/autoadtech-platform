# PWA-only live vehicle tracking

## Product mode

CMS Display is a **React + Vite PWA**. Live GPS uses the browser Geolocation API only.

- **No APK** required for tracking
- **No** Kotlin foreground service / Capacitor FGS for production
- Nest tracking-credential (`trk.*`) APIs remain in the backend for security/history but are **not** used by the PWA client (credentials are never stored in frontend JS)

## Data flow

1. Operator opens CMS PWA over **HTTPS** (or localhost) and completes OTP login  
2. Display requests location permission  
3. `silentGps.ts` runs `navigator.geolocation.watchPosition` + interval refresh  
4. Fixes post to Nest `POST /api/location` with the **OTP Bearer**  
5. Nest persists `cms_vehicle_location` and forwards to Admin `POST /api/cms/gps`  
6. Admin Live Monitoring polls `GET /api/live` (~1s) and moves Leaflet markers  

## Cadence

| Setting | Default |
|---------|---------|
| Steady post interval | `VITE_GPS_POST_INTERVAL_MS` or **5s** |
| Move-accelerated post | **1.5s** after ~**5 m** movement |
| Admin online/fresh threshold | `CMS_GPS_ONLINE_MS` or **90s** |

## Status separation (Admin)

| Field | Meaning |
|-------|---------|
| GPS tracking | Live / Stale / Offline from freshness + `tracking_active` |
| CMS session | OTP session active vs logged out |
| Advertisement | Playing / Stopped from current-ad piggyback |

## Browser / OS limits (honest)

| Scenario | Expected behaviour |
|----------|--------------------|
| CMS PWA open + authorised + permission granted | Continuous GPS uploads; Admin markers move |
| Tab in background (not killed) | May continue briefly; Android/iOS often **throttle or suspend** timers and geolocation |
| Browser / PWA fully closed or OS force-stop | **GPS stops**. Last fix remains; Admin shows **Stale** then **Offline** |
| Network disconnect | Fixes queue in `localStorage` and flush when online |
| Location permission denied | Display blocks with retry; no GPS posts |
| CMS logout | Browser watch cleared + `POST /api/location/stop` → GPS **Offline**; ads/session cleared separately |

**Do not claim** background tracking after the browser is closed. That required the Stage 2 Android FGS, which is out of product scope for PWA-only mode.

## Stage 2 Android artefacts (kept, not product-path)

| Artefact | Status |
|----------|--------|
| `cms/plugins/niyoads-silent-gps` | Left in repo; not registered by PWA |
| `installNativeGpsBridge` | No-op unless future `VITE_ENABLE_NATIVE_GPS=true` experiment |
| `cms_device_tracking_credentials` migration | Kept; Nest mint/revoke unchanged |
| Capacitor `server.url` live-reload | Removed from default config |

## How to test (PWA)

1. Serve CMS over HTTPS (Cloudflare tunnel or deployed host)  
2. Open CMS on the phone browser / Add to Home Screen  
3. Login with OTP, allow location  
4. Confirm Nest/Admin receive `source=device_gps`, `location_source=browser`  
5. Open Admin → Live fleet tracking — vehicle appears and moves without page refresh  
6. Logout — GPS status becomes Offline; CMS session Logged out  
