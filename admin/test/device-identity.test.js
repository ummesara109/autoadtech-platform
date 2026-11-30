"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  isLifecycleCampaignEligible,
  preferredDeviceId,
  devicePk
} = require("../lib/device-identity");
const {
  overview,
  _setStoreForTests
} = require("../lib/device-mgmt");

test("only active/activated lifecycles are campaign-eligible", () => {
  assert.equal(isLifecycleCampaignEligible("active"), true);
  assert.equal(isLifecycleCampaignEligible("activated"), true);
  assert.equal(isLifecycleCampaignEligible("maintenance"), false);
  assert.equal(isLifecycleCampaignEligible("suspended"), false);
  assert.equal(isLifecycleCampaignEligible("revoked"), false);
  assert.equal(isLifecycleCampaignEligible("registered"), false);
  assert.equal(isLifecycleCampaignEligible("pending_activation"), false);
});

test("preferred device id prefers ADM- marker then CMS plate", () => {
  assert.equal(preferredDeviceId("KA01AB5678", "ADM-ABC"), "ADM-ABC");
  assert.equal(preferredDeviceId("KA01AB5678", "CMS-OLD"), "CMS-KA01AB5678");
});

test("devicePk is stable for the same vehicle+plate", () => {
  assert.equal(devicePk("10", "KA01AB5678"), devicePk("10", "KA01AB5678"));
  assert.notEqual(devicePk("10", "KA01AB5678"), devicePk("11", "KA01AB5678"));
});

test("overview online/offline comes from persisted heartbeat age", () => {
  const now = Date.now();
  _setStoreForTests({
    devices: [
      {
        id: "d1",
        device_id: "ADM-1",
        name: "A",
        device_type: "display",
        platform: "android",
        vehicle_no: "KA01AB0001",
        vehicle_id: "1",
        registered_at: new Date(now).toISOString(),
        lifecycle_status: "active",
        updated_at: new Date(now).toISOString()
      },
      {
        id: "d2",
        device_id: "ADM-2",
        name: "B",
        device_type: "display",
        platform: "android",
        vehicle_no: null,
        vehicle_id: null,
        registered_at: new Date(now).toISOString(),
        lifecycle_status: "maintenance",
        updated_at: new Date(now).toISOString()
      },
      {
        id: "d3",
        device_id: "ADM-3",
        name: "C",
        device_type: "display",
        platform: "android",
        vehicle_no: "KA01AB0003",
        vehicle_id: "3",
        registered_at: new Date(now).toISOString(),
        lifecycle_status: "active",
        updated_at: new Date(now).toISOString()
      }
    ],
    telemetry: [
      {
        device_pk: "d1",
        last_heartbeat_at: new Date(now - 5_000).toISOString(),
        player_status: "playing"
      },
      {
        device_pk: "d3",
        last_heartbeat_at: new Date(now - 10 * 60_000).toISOString(),
        player_status: "idle",
        error_code: "E1",
        error_message: "panel fault"
      }
    ],
    credentials: [],
    commands: [],
    activity: [],
    assignments: [],
    maintenance: [],
    config: [
      {
        device_pk: "d1",
        offline_timeout_sec: 90,
        heartbeat_interval_sec: 30
      },
      {
        device_pk: "d3",
        offline_timeout_sec: 90,
        heartbeat_interval_sec: 30
      }
    ],
    config_history: [],
    heartbeats: []
  });

  const o = overview();
  assert.equal(o.total, 3);
  assert.equal(o.online, 1, `online expected 1 got ${o.online}`);
  assert.equal(o.offline, 1, `offline expected 1 got ${o.offline}`);
  assert.equal(o.maintenance, 1);
  assert.equal(o.available, 2);
  assert.equal(o.faulty, 1);
  assert.equal(o.mqttRealtime, false);
  assert.match(o.note, /heartbeat/i);
});
