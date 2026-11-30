# Phase 11 — Android APK/AAB + iOS IPA build & install

App IDs:

| Platform | ID |
|----------|-----|
| Android `applicationId` | `com.niyoads.cmsmobile` |
| iOS bundle id | `com.niyoads.cmsmobile` |

The app has production URL defaults. Override the PWA and native GPS API
independently only when needed:

```bash
--dart-define=CMS_PWA_URL=https://cms-sigma-blue.vercel.app
--dart-define=CMS_API_BASE_URL=https://cms-sigma-blue.vercel.app
```

---

## Environment variables / dart-defines

| Define | Required | Purpose |
|--------|----------|---------|
| `CMS_PWA_URL` | Optional | CMS PWA; defaults to `https://cms-sigma-blue.vercel.app` |
| `CMS_API_BASE_URL` | Optional | Native GPS/Nest API; separately defaults to the production CMS origin |
| `GPS_INTERVAL_MS` | Optional | Default `5000` |
| `GPS_DISTANCE_FILTER_M` | Optional | Default `10` |

**Never** put Supabase service-role keys or `CMS_GPS_INGEST_KEY` in the Flutter app.

Server-side (Nest / Admin) still needs existing env: `ADMIN_GPS_URL`, `CMS_GPS_INGEST_KEY`, Supabase keys on Nest only.

---

## Android — APK (sideload) + AAB (Play Store)

### Requirements

- Windows/macOS/Linux with Flutter stable
- Android SDK (Flutter doctor should be green for Android)
- JDK 17+

### Build commands

```powershell
$env:Path = "C:\Users\DELL\flutter\bin;" + $env:Path
cd C:\Users\DELL\Downloads\niyoads-platform-modules\cms\niyo_cms_mobile

flutter pub get

flutter build apk --release `
  --dart-define=CMS_PWA_URL=https://cms-sigma-blue.vercel.app `
  --dart-define=CMS_API_BASE_URL=https://cms-sigma-blue.vercel.app

flutter build appbundle --release `
  --dart-define=CMS_PWA_URL=https://cms-sigma-blue.vercel.app `
  --dart-define=CMS_API_BASE_URL=https://cms-sigma-blue.vercel.app
```

### Output paths

| Artifact | Path |
|----------|------|
| APK | `build/app/outputs/flutter-apk/app-release.apk` |
| AAB | `build/app/outputs/bundle/release/app-release.aab` |

### Signing

Default `android/app/build.gradle.kts` uses **debug signing** so local `--release` works.  
For Play Store / production:

1. Create a keystore (`keytool -genkey ...`)
2. Add `android/key.properties` (do **not** commit secrets)
3. Wire `signingConfigs.release` in `build.gradle.kts`

### Install APK on Android phone

1. Copy `app-release.apk` to the phone
2. Enable Install from unknown sources / Files
3. Open the APK and install
4. Open **NiyoAds** → allow Location (and **Allow all the time**) + Notifications
5. Log in via CMS OTP → **Enable & Start Tracking**
6. Confirm persistent notification: “NiyoAds vehicle tracking”

ADB alternative:

```powershell
adb install -r build\app\outputs\flutter-apk\app-release.apk
```

### Play Store (AAB)

1. Build signed AAB (release keystore)
2. Upload `app-release.aab` in Play Console
3. Complete Data safety / location permission declarations (background location policy)

---

## iOS — IPA preparation (macOS required)

**This Windows machine cannot produce a signed IPA.**  
Do **not** claim an IPA exists until it is built and signed on macOS.

### Requirements

| Item | Notes |
|------|--------|
| macOS | Required |
| Xcode | Current stable with iOS SDK |
| Apple Developer account | Required for device/TestFlight/App Store |
| App ID | `com.niyoads.cmsmobile` in Apple Developer portal |
| Capabilities | Background Modes → Location updates |
| Signing | Development / Distribution certificate |
| Provisioning profile | Matching App ID + devices (Ad Hoc) or App Store |

### Xcode one-time setup

1. Open `ios/Runner.xcworkspace` (or `flutter open ios` / Xcode)
2. Signing & Capabilities → Team + bundle `com.niyoads.cmsmobile`
3. Confirm Background Modes include **Location updates**
4. Confirm Info.plist location usage strings (already in repo)

### Build IPA

```bash
cd cms/niyo_cms_mobile
flutter pub get
flutter build ipa --release \
--dart-define=CMS_PWA_URL=https://cms-sigma-blue.vercel.app \
--dart-define=CMS_API_BASE_URL=https://cms-sigma-blue.vercel.app
```

IPA typically lands under:

`build/ios/ipa/*.ipa`

### Install on iPhone

| Method | Use |
|--------|-----|
| Xcode → Run on device | Dev testing |
| TestFlight | Internal/external testers |
| Apple Configurator / Apple Business | Enterprise / Ad Hoc |

On first launch: Settings → NiyoAds → Location → **Always**, then Enable & Start Tracking in-app.

---

## Build status

| Artifact | Status |
|----------|--------|
| APK | Built by team (Phase 11) — typically `build/app/outputs/flutter-apk/app-release.apk` |
| AAB | Built by team (Phase 11) — typically `build/app/outputs/bundle/release/app-release.aab` |
| IPA | Only if built on **macOS** with signing — do not claim otherwise |

---

## Related docs

- Real-device matrix: [`REAL_DEVICE_TESTING.md`](REAL_DEVICE_TESTING.md)
- Offline buffer: [`OFFLINE_GPS_BUFFERING.md`](OFFLINE_GPS_BUFFERING.md)
- Admin live map: [`ADMIN_LIVE_MAP.md`](ADMIN_LIVE_MAP.md)
