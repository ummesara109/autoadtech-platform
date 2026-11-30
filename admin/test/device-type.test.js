"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");

const dm = require("../lib/device-mgmt");

test("writable device types are only display and other", () => {
  assert.deepEqual(dm.DEVICE_TYPES, ["display", "other"]);
  assert.equal(dm.assertWritableDeviceType("display"), "display");
  assert.equal(dm.assertWritableDeviceType("Display"), "display");
  assert.equal(dm.assertWritableDeviceType("OTHER"), "other");
  assert.equal(dm.assertWritableDeviceType(""), "display");
  assert.equal(dm.assertWritableDeviceType(undefined), "display");
});

test("legacy tablet and android_player are rejected for new writes", () => {
  assert.throws(() => dm.assertWritableDeviceType("tablet"), /Display or Other/);
  assert.throws(
    () => dm.assertWritableDeviceType("android_player"),
    /Display or Other/
  );
  assert.throws(() => dm.assertWritableDeviceType("Android Player"), /Display or Other/);
});

test("legacy device types remain listed for backward-compatible display", () => {
  assert.ok(dm.LEGACY_DEVICE_TYPES.includes("tablet"));
  assert.ok(dm.LEGACY_DEVICE_TYPES.includes("android_player"));
});
