# Phase 10 — Real-device testing matrix

**Rule:** Do **not** mark any row **Pass** unless that scenario was run on physical hardware
with Nest + Admin reachable and results observed. This agent host has **not** executed
these tests. All results below start as **Untested**.

## Prerequisites

| Item | Notes |
|------|--------|
| Nest API | Running; `ADMIN_GPS_URL` + `CMS_GPS_INGEST_KEY` set |
| CMS PWA | Reachable HTTPS or LAN URL in `--dart-define=CMS_PWA_URL` |
| Admin | Live Monitoring open; vehicle mapped for the OTP auto number |
| Android phone | Physical device preferred (OEM battery rules matter) |
| iPhone | Physical device; Location → **Always** |
| Flutter build | Debug or release APK / iOS run from Xcode |

```powershell
$env:Path = "C:\Users\DELL\flutter\bin;" + $env:Path
cd C:\Users\DELL\Downloads\niyoads-platform-modules\cms\niyo_cms_mobile

flutter run `
  --dart-define=CMS_PWA_URL=http://YOUR_LAN_IP:4173 `
  --dart-define=CMS_API_BASE_URL=http://YOUR_LAN_IP:4173
```

CMS browser entry (one link): `http://localhost:4173` or `http://YOUR_LAN_IP:4173`

Use the in-app tracking strip diagnostics (vehicle, last fix, pending uploads, lat/lng).

---

## Test A — Normal tracking

| Step | Action |
|------|--------|
| 1 | Install / run Flutter app |
| 2 | Open NiyoAds WebView CMS |
| 3 | OTP login (existing flow) |
| 4 | Tap **Enable & Start Tracking**; grant location (+ Always on iOS; notifications on Android) |
| 5 | Confirm Nest receives `POST /api/location` with `trk.*` and real lat/lng |
| 6 | Confirm Admin Live shows vehicle Live + auto number |

| Platform | Result | Tester | Date | Notes |
|----------|--------|--------|------|-------|
| Android | **Untested** | | | |
| iOS | **Untested** | | | |

---

## Test B — CMS PWA / WebView closed

| Step | Action |
|------|--------|
| 1 | Start tracking |
| 2 | Navigate away from CMS screen or reload WebView to login; keep app process alive |
| 3 | Do **not** tap Stop Vehicle Tracking |
| 4 | Move phone |
| 5 | Confirm Nest/Admin still receive updates |
| 6 | Confirm Admin marker moves |

| Platform | Result | Tester | Date | Notes |
|----------|--------|--------|------|-------|
| Android | **Untested** | | | Native FGS independent of WebView |
| iOS | **Untested** | | | Core Location stream independent of WebView |

---

## Test C — Flutter app minimized

| Step | Action |
|------|--------|
| 1 | Start tracking |
| 2 | Home / switch to another app |
| 3 | Move phone for 1–2 minutes |
| 4 | Confirm Admin updates continue |

| Platform | Result | Tester | Date | Notes |
|----------|--------|--------|------|-------|
| Android | **Untested** | | | Persistent notification should remain |
| iOS | **Untested** | | | Blue location indicator; Always required |

---

## Test D — Phone screen locked

| Step | Action |
|------|--------|
| 1 | Start tracking |
| 2 | Lock screen |
| 3 | Move phone |
| 4 | Unlock; check Admin last-updated / Nest logs |

| Platform | Result | Tester | Date | Notes |
|----------|--------|--------|------|-------|
| Android | **Untested** | | | OEM may throttle; disable battery optimization |
| iOS | **Untested** | | | Always permission required |

---

## Test E — Internet disconnected

| Step | Action |
|------|--------|
| 1 | Start tracking |
| 2 | Disable Wi‑Fi + mobile data |
| 3 | Move phone; confirm **Pending Uploads** increases |
| 4 | Re-enable network |
| 5 | Confirm pending → 0; Admin shows points with **original** timestamps |

| Platform | Result | Tester | Date | Notes |
|----------|--------|--------|------|-------|
| Android | **Untested** | | | See `OFFLINE_GPS_BUFFERING.md` |
| iOS | **Untested** | | | |

---

## Test F — Multiple vehicles

| Step | Action |
|------|--------|
| 1 | Two phones, two OTP vehicles |
| 2 | Start tracking on both |
| 3 | Confirm Admin shows both independently |

| Result | Tester | Date | Notes |
|--------|--------|------|-------|
| **Untested** | | | |

---

## Test G — Stop tracking

| Step | Action |
|------|--------|
| 1 | Start tracking |
| 2 | Tap **Stop Vehicle Tracking** (or Android notification Stop) |
| 3 | Confirm no new Nest uploads |
| 4 | Confirm Admin → Stale then Offline |
| 5 | Confirm persistent notification removed (Android) |

| Platform | Result | Tester | Date | Notes |
|----------|--------|--------|------|-------|
| Android | **Untested** | | | |
| iOS | **Untested** | | | |

---

## Test H — Force-stop and lifecycle limits

Run separately; expect **Fail / Restricted**, not Pass, for several rows.

| Scenario | Android expected | iOS expected | Result Android | Result iOS |
|----------|------------------|--------------|----------------|------------|
| App force-stopped | Tracking stops; may not auto-resume | Tracking stops | **Untested** | **Untested** |
| Location permission revoked | Stops / errors | Stops | **Untested** | **Untested** |
| GPS / Location services off | Status GPS Disabled | Same | **Untested** | **Untested** |
| Battery empty / phone off | Stops | Stops | **Untested** | **Untested** |
| OEM battery kill | May stop despite FGS | N/A | **Untested** | — |
| Device reboot | Android may restart FGS if prefs active | iOS does **not** auto-resume | **Untested** | **Untested** |
| CMS logout only | Tracking **continues** (trk.*) | Same | **Untested** | **Untested** |

### Honest 24/7 statement

Phone apps **cannot** guarantee uninterrupted tracking after force-stop or power-off.
For guaranteed always-on fleet tracking, use a **vehicle-powered GPS tracker with SIM**.

---

## Platform limitation summary

| Capability | Android | iOS |
|------------|---------|-----|
| Track with WebView closed | Supported (FGS) | Supported with Always |
| Track minimized | Supported (OEM caveats) | Supported with Always |
| Track screen locked | Supported (OEM caveats) | Supported with Always |
| Offline buffer + flush | Yes | Yes |
| Survive force-stop | No | No |
| Survive power-off | No | No |
| Guaranteed 24/7 | No | No |

---

## Sign-off

| Role | Name | Date | Devices tested |
|------|------|------|----------------|
| Tester | | | |
| Reviewer | | | |

When filling results, attach Nest request timestamps and Admin screenshots where possible.
