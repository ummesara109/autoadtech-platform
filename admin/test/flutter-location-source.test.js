"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const cmsGps = require("../lib/cms-gps");

test("parseCoords accepts Flutter Android FGS locationSource", () => {
  const parsed = cmsGps.parseCoords({
    lat: 12.9716,
    lng: 77.5946,
    accuracy: 8,
    speedKmh: 22.5,
    headingDeg: 180,
    recordedAt: "2026-01-01T10:00:00.000Z",
    deviceId: "android-device-1",
    trackingSessionId: "sess-android-1",
    locationSource: "android_fgs",
    source: "device_gps"
  });
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.location_source, "android_fgs");
  assert.equal(parsed.speed_kmh, 22.5);
  assert.equal(parsed.heading_deg, 180);
  assert.equal(parsed.tracking_session_id, "sess-android-1");
});

test("parseCoords accepts Flutter iOS Core Location locationSource", () => {
  const parsed = cmsGps.parseCoords({
    lat: 12.98,
    lng: 77.6,
    accuracy: 12,
    recordedAt: "2026-01-01T10:00:05.000Z",
    deviceId: "ios-device-1",
    trackingSessionId: "sess-ios-1",
    locationSource: "ios_core_location",
    source: "device_gps"
  });
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.location_source, "ios_core_location");
  assert.equal(parsed.recordedAt, "2026-01-01T10:00:05.000Z");
});

test("parseCoords rejects non-device_gps source (heartbeat must stay separate)", () => {
  const parsed = cmsGps.parseCoords({
    lat: 12.97,
    lng: 77.59,
    source: "heartbeat"
  });
  assert.ok(parsed.error);
  assert.equal(parsed.code, 400);
});
