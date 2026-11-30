# NiyoAds CMS Mobile (`niyo_cms_mobile`)

One Flutter codebase for **Android + iOS**. Hosts the existing CMS PWA in a WebView and runs **native background GPS** independently of the WebView.

Existing CMS browser PWA (`cms/frontend`) is unchanged and remains reachable by URL.

## Phase status

| Phase | Status |
|-------|--------|
| 2 Platform scaffold + Android/iOS GPS permissions | **Done** |
| 3 CMS PWA WebView | **Done** |
| 4 OTP → `trk.*` handoff | **Done** |
| 5 Android FGS GPS | **Done** |
| 6 iOS Core Location background | **Done** |
| 7 Nest `/api/location` upload | Done (via Phases 5–6) |
| 8 Admin live map auto-updates | **Done** (existing 1s poll + Flutter source labels) |
| 9 Offline GPS buffering | **Done** |
| 10 Real-device test matrix | **Docs ready** (all scenarios **Untested** until hardware run) |
| 11 Android APK/AAB + iOS IPA prep | **Done** (see [`docs/BUILD_AND_INSTALL.md`](docs/BUILD_AND_INSTALL.md)) |

## Identifiers

| Platform | ID |
|----------|-----|
| Android `applicationId` | `com.niyoads.cmsmobile` |
| iOS bundle id | `com.niyoads.cmsmobile` |

## Server URLs

The app defaults to the deployed CMS PWA at
[`https://cms-sigma-blue.vercel.app`](https://cms-sigma-blue.vercel.app).
The CMS PWA and native GPS/Nest API are separate settings, even when they use
the same production origin. **Change server URL** in the app only changes and
persists the PWA URL; it does not change the GPS API.

## Dart-defines

```bash
flutter run \
  --dart-define=CMS_PWA_URL=https://cms-sigma-blue.vercel.app \
  --dart-define=CMS_API_BASE_URL=https://cms-sigma-blue.vercel.app \
  --dart-define=GPS_INTERVAL_MS=5000 \
  --dart-define=GPS_DISTANCE_FILTER_M=10
```

These URLs have production defaults, so the APK can be built without URL
defines. Override them separately only when the production API is hosted at a
different origin.

## Temporary browser testing

The Flutter Web target displays the existing CMS PWA in a browser iframe. OTP,
vehicle authentication, backend access, and real browser GPS stay in the CMS
PWA; no APK is needed.

Start the Flutter web development server in PowerShell:

```powershell
$env:Path = "C:\Users\DELL\flutter\bin;" + $env:Path
Set-Location C:\Users\DELL\Downloads\niyoads-platform-modules\cms\niyo_cms_mobile
flutter run -d web-server --web-hostname 0.0.0.0 --web-port 8080
```

For a temporary HTTPS link that works on both phones and allows browser
geolocation, open a second terminal and run:

```powershell
cloudflared tunnel --url http://localhost:8080
```

Open the generated `https://…trycloudflare.com` URL on Android Chrome and iPhone
Safari. Keep both terminals running; the temporary URL stops working when the
tunnel or Flutter server stops.

For LAN-only access, connect both phones and the PC to the same Wi-Fi and open
`http://<PC-LAN-IP>:8080`. Allow the port through Windows Firewall if prompted.
However, browser geolocation generally requires HTTPS; use the temporary HTTPS
tunnel for GPS testing.

Browser GPS uses the phones' real location and requires permission. It runs only
while the CMS page is active; mobile browsers may pause tracking when the tab is
backgrounded, the screen is locked, or the browser is closed. Native Android
foreground-service and iOS background-location behavior is not available in a
browser.

**Local CMS — one link only:** [http://localhost:4173](http://localhost:4173)  
(Vite serves the PWA and proxies `/api` to Nest; you do not open `:4100` in the browser.)

On **Android emulator**, `127.0.0.1` / `localhost` are auto-mapped to `10.0.2.2`.
On a **physical phone**, use your PC LAN IP for that same CMS origin:

```bash
flutter run \
  --dart-define=CMS_PWA_URL=http://192.168.1.13:4173 \
  --dart-define=CMS_API_BASE_URL=http://192.168.1.13:4173
```

## CMS WebView (Phase 3)

- Loads existing `cms/frontend` PWA — no CMS rebuild
- JS enabled, inline media autoplay for ads
- WebView geolocation prompt allowed (browser GPS while page open only)
- `NiyoAdsNative` JS channel for session hooks
- Fullscreen toggle for display; tracking strip stays independent of WebView lifecycle
- Browser CMS URL continues to work outside the app

## Auth handoff (Phase 4)

1. Driver completes existing CMS OTP inside the WebView
2. Flutter reads `localStorage['cms.session.v1']` (poll + JS hook)
3. Driver taps **Enable Vehicle Tracking** (consent)
4. App calls `POST /api/location/tracking-credential` with OTP Bearer
5. Opaque `trk.*` stored in encrypted secure storage — **never** returned to the WebView
6. CMS logout / WebView close does **not** revoke tracking
7. **Stop Vehicle Tracking** revokes Nest credential + clears local secret

No Nest/Supabase schema changes. No service-role keys on device.

## Android FGS GPS (Phase 5)

1. After OTP + **Enable & Start Tracking**, Flutter starts a location foreground service
2. Persistent notification: “NiyoAds vehicle tracking”
3. Real GPS via `geolocator` → `POST /api/location` with `trk.*` (`locationSource=android_fgs`)
4. Offline queue in SharedPreferences; flush on reconnect; original `recordedAt` preserved
5. Continues when CMS WebView is closed / app minimized / screen locked (OEM limits apply)
6. Notification **Stop tracking** / in-app **Stop Vehicle Tracking** stops FGS and revokes credential
7. Force-stop / permission revoke / empty battery are **not** guaranteed to resume

## iOS Core Location (Phase 6)

1. **Enable & Start Tracking** starts `Geolocator` stream with `AppleSettings(allowBackgroundLocationUpdates: true)`
2. Requires **Location → Always** (+ blue status-bar indicator while active)
3. Uploads real fixes to Nest with `locationSource=ios_core_location` and `trk.*`
4. Same offline queue / original timestamps / reconnect flush as Android
5. Independent of CMS WebView open/closed
6. **Not** guaranteed 24/7 — force-quit, power-off, revoked permission, and iOS suspension stop tracking

IPA build still requires macOS + Xcode + Apple Developer signing (Phase 11).

## Admin live map (Phase 8)

Existing Admin Live Monitoring already auto-updates via `GET /api/live` every **1s** (no WebSocket). Flutter GPS flows Nest → Admin ingest unchanged. See [`docs/ADMIN_LIVE_MAP.md`](docs/ADMIN_LIVE_MAP.md).

## Offline buffering (Phase 9)

App-private JSONL queue, FIFO + dedupe, original timestamps, reconnect flush on Android + iOS. See [`docs/OFFLINE_GPS_BUFFERING.md`](docs/OFFLINE_GPS_BUFFERING.md).

## Real-device testing (Phase 10)

Full matrix A–H (WebView closed, minimized, locked, offline, multi-vehicle, stop, force-stop):
[`docs/REAL_DEVICE_TESTING.md`](docs/REAL_DEVICE_TESTING.md).

**No scenario is marked Pass in-repo** — physical Android/iPhone runs required. In-app **Copy diagnostics** helps capture results.

## Android background GPS (configured)

- Fine / coarse / background location permissions
- `FOREGROUND_SERVICE` + `FOREGROUND_SERVICE_LOCATION`
- Persistent notification service via `flutter_foreground_task`
- Boot / package-replaced receivers for recovery when OS allows
- Cleartext allowed for LAN Nest lab only (use HTTPS in production)

## iOS background GPS (configured)

- `NSLocationWhenInUseUsageDescription`
- `NSLocationAlwaysAndWhenInUseUsageDescription`
- `UIBackgroundModes`: `location`, `fetch`, `processing`
- Local networking ATS exception for lab HTTP

**Honest limit:** iOS does not guarantee uninterrupted 24/7 tracking. Force-stop, power-off, revoked permission, and aggressive battery policies stop tracking.

## Flutter SDK note

This machine uses Flutter at `C:\Users\DELL\flutter`. Add that `bin` folder to PATH, or:

```powershell
$env:Path = "C:\Users\DELL\flutter\bin;" + $env:Path
```

## Build (later phases)

```bash
cd cms/niyo_cms_mobile
flutter pub get
flutter build apk --release
flutter build appbundle --release
# IPA requires macOS + Xcode + signing:
flutter build ipa --release
```
