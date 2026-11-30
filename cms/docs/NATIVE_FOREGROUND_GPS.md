# Native Android Foreground GPS — Architecture & Install

## Architecture assessment (inspected, not assumed)

| Question | Finding |
|----------|---------|
| What is CMS on Android? | **Capacitor 7 WebView app** (`com.niyoads.autodisplay`) wrapping the same React Display UI. Separately, the web build is also a **Chrome-installable PWA**. Not a TWA. |
| OTP flow | Unchanged: Auto Number → OTP → Nest session (`accessToken`) in WebView `localStorage` via `session.ts`. |
| Location permission | Display requests permission; on native, Capacitor plugin also requests fine + optional background + notifications. |
| Browser GPS | `silentGps.ts` `watchPosition` — **only while the WebView/page is alive**. Does **not** survive PWA close. |
| Native GPS | Capacitor plugin `niyoads-silent-gps`: **Foreground Location Service** posts to Nest `POST /api/location` with the same Bearer session. Continues when UI is minimised/closed/screen locked (subject to OEM battery rules). |
| Nest / Supabase | Existing `LocationController` → `cms_vehicle_location` + forward to Admin `cms_admin_vehicle_gps` (+ history). |
| Admin Live | Polls `/api/live`; shows auto icon for **live** CMS GPS only. Independent of ad player status. |
| Session ↔ GPS | Nest `AuthGuard` binds each POST to the OTP vehicle; one session cannot write another vehicle’s location. |

```
OTP (CMS WebView) ──token──► NiyoAdsSilentGps.start()
                                    │
                                    ▼
                         LocationForegroundService (FGS)
                         + persistent notification
                         + offline queue
                                    │
                                    ▼
                         Nest POST /api/location (Bearer)
                                    │
                                    ▼
                         Admin Live Monitoring
```

**Chrome PWA alone cannot meet “tracking after close”.** Use the **Capacitor APK** for production background GPS.

## Security

- Token passed once over the Capacitor bridge into **EncryptedSharedPreferences** (not URLs, not logs).
- FGS never invents coordinates.
- Tracking starts only after OTP + location permission.
- Logout / Stop tracking / 401 clears prefs and stops FGS.
- No Supabase service-role key on device.

## Env

```bash
# frontend/.env (baked into APK build)
VITE_NATIVE_API_URL=https://your-cms-api.example.com
# or LAN for lab: http://192.168.1.13:4100  (cleartext allowed in debug network config)
```

## Build & install

```bash
cd cms
npm install
npm run build:android    # builds web + cap sync android
npm run android:open     # Android Studio
```

Run on a **physical device**. Grant location (and “Allow all the time” when prompted), notifications.

## Stop / recovery

| Event | Behaviour |
|-------|-----------|
| Logout / Stop tracking | FGS stops, notification removed, prefs cleared |
| 401/403 from Nest | FGS stops |
| Offline | Fixes queued on device; flushed when online |
| Reboot | Restarts FGS only if tracking was active and session prefs remain |
| Force-stop / permission revoke | Tracking stops; **not** guaranteed to resume |

## Test matrix (fill on real hardware)

Do not mark Pass without a physical Android device.

| # | Scenario | Result |
|---|----------|--------|
| 1 | OTP + permission | _untested_ |
| 2 | CMS open → GPS | _untested_ |
| 3 | CMS minimised → GPS | _untested_ |
| 4 | CMS closed → GPS | _untested_ |
| 5 | Screen locked → GPS | _untested_ |
| 6 | Notification visible | _untested_ |
| 7 | Admin Live updates | _untested_ |
| 8 | Offline queue | _untested_ |
| 9 | Online flush | _untested_ |
| 10 | Logout stops | _untested_ |
| 11 | Permission revoke stops | _untested_ |
| 12 | Interrupt → Stale/Offline | _untested_ |

## Player vs GPS

- **Vehicle GPS:** Live / Stale / Offline (Admin Live from `device_gps`)
- **CMS Player / ads:** unchanged heartbeat & playback reporting — **not** inferred from GPS
