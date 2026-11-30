"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { randomUUID } = require("node:crypto");
const { createCampaignDelivery, istNowParts, scheduleState } = require("../lib/campaign-delivery");

class FakeQuery {
  constructor(database, table) {
    this.database = database;
    this.table = table;
    this.filters = [];
    this.operation = "select";
    this.values = [];
    this.conflict = null;
    this.ignoreDuplicates = false;
    this.sort = null;
  }

  select() { return this; }
  eq(column, value) { this.filters.push(row => row[column] === value); return this; }
  in(column, values) { this.filters.push(row => values.includes(row[column])); return this; }
  lte(column, value) { this.filters.push(row => row[column] <= value); return this; }
  gte(column, value) { this.filters.push(row => row[column] >= value); return this; }
  gt(column, value) { this.filters.push(row => row[column] > value); return this; }
  limit(count) { this.limitCount = count; return this; }
  not(column, operator, value) {
    this.filters.push(row => operator === "is" && value === null ? row[column] !== null : true);
    return this;
  }
  order(column, options) { this.sort = [column, options?.ascending !== false]; return this; }
  insert(values) { this.operation = "insert"; this.values = Array.isArray(values) ? values : [values]; return this; }
  upsert(values, options = {}) {
    this.operation = "upsert";
    this.values = Array.isArray(values) ? values : [values];
    this.conflict = options.onConflict?.split(",") || [];
    this.ignoreDuplicates = options.ignoreDuplicates;
    return this;
  }
  update(values) { this.operation = "update"; this.values = values; return this; }
  maybeSingle() { return Promise.resolve(this.execute(true)); }
  single() { return Promise.resolve(this.execute(true)); }
  then(resolve, reject) { return Promise.resolve(this.execute()).then(resolve, reject); }

  execute(single = false) {
    const records = this.database[this.table] || (this.database[this.table] = []);
    let rows = records.filter(row => this.filters.every(filter => filter(row)));
    if (this.sort) {
      const [column, ascending] = this.sort;
      rows = rows.slice().sort((a, b) => String(a[column]).localeCompare(String(b[column])) * (ascending ? 1 : -1));
    }
    if (this.limitCount) rows = rows.slice(0, this.limitCount);

    if (this.operation === "insert" || this.operation === "upsert") {
      const written = [];
      for (const value of this.values) {
        const conflict = this.operation === "upsert" && this.conflict.length
          ? records.find(row => this.conflict.every(key => row[key] === value[key]))
          : null;
        if (conflict) {
          if (!this.ignoreDuplicates) Object.assign(conflict, value);
          if (!this.ignoreDuplicates) written.push(conflict);
          continue;
        }
        const row = { id: randomUUID(), ...value };
        records.push(row);
        written.push(row);
      }
      rows = written;
    } else if (this.operation === "update") {
      rows.forEach(row => Object.assign(row, this.values));
    }

    if (single) return { data: rows[0] || null, error: null };
    return { data: rows, error: null };
  }
}

function fixture({ failFirstRequest = false } = {}) {
  const today = istNowParts().date;
  const campaign = {
    id: "c12345678",
    owner_id: "owner-1",
    name: "Spring offer",
    location: "location-1",
    autos_booked: 2,
    ad_duration: 15,
    status: "Pending Approval",
    start_date: today,
    end_date: today,
    start_time: "00:00",
    end_time: "23:59",
    media: { url: "https://cdn.example/creative.mp4" }
  };
  const db = {
    campaigns: [campaign],
    locations: [{ id: "location-1", name: "Central" }],
    users: [{ id: "owner-1", name: "Advertiser", company: "Example Co" }],
    admin_vehicles: [
      { id: "admin-1", payload: { no: "KA01AA0001", area: "Central", status: "Active" } },
      { id: "admin-2", payload: { no: "KA01AA0002", area: "Central", status: "Active" } }
    ],
    vehicle_cms_link: [
      { admin_vehicle_id: "admin-1", admin_device_id: "device-1", cms_vehicle_id: "11111111-1111-4111-8111-111111111111", cms_screen_id: "33333333-3333-4333-8333-333333333331", status: "Active" },
      { admin_vehicle_id: "admin-2", admin_device_id: "device-2", cms_vehicle_id: "22222222-2222-4222-8222-222222222222", cms_screen_id: "33333333-3333-4333-8333-333333333332", status: "Active" }
    ],
    cms_vehicles: [
      { id: "11111111-1111-4111-8111-111111111111", auto_number: "KA01AA0001", status: "active" },
      { id: "22222222-2222-4222-8222-222222222222", auto_number: "KA01AA0002", status: "active" }
    ],
    cms_screens: [
      { id: "33333333-3333-4333-8333-333333333331", vehicle_id: "11111111-1111-4111-8111-111111111111", is_active: true },
      { id: "33333333-3333-4333-8333-333333333332", vehicle_id: "22222222-2222-4222-8222-222222222222", is_active: true }
    ],
    cms_operators: [
      { id: "operator-1", vehicle_id: "11111111-1111-4111-8111-111111111111", is_active: true },
      { id: "operator-2", vehicle_id: "22222222-2222-4222-8222-222222222222", is_active: true }
    ],
    cms_screen_assignments: [
      { operator_id: "operator-1", screen_id: "33333333-3333-4333-8333-333333333331" },
      { operator_id: "operator-2", screen_id: "33333333-3333-4333-8333-333333333332" }
    ],
    admin_dm_devices: [
      { id: "device-pk-1", device_id: "device-1", vehicle_id: "admin-1", vehicle_no: "KA01AA0001", lifecycle_status: "active" },
      { id: "device-pk-2", device_id: "device-2", vehicle_id: "admin-2", vehicle_no: "KA01AA0002", lifecycle_status: "active" }
    ],
    cms_device_status: [
      { screen_id: "33333333-3333-4333-8333-333333333331", online: false },
      { screen_id: "33333333-3333-4333-8333-333333333332", online: false }
    ],
    campaign_target_vehicles: [],
    campaign_device_assignments: [],
    campaign_delivery_attempts: [],
    campaign_delivery_runs: [],
    campaign_playback_facts: [],
    cms_playback_history: [],
    cms_ad_queue: []
  };
  const supabase = { from: table => new FakeQuery(db, table) };
  const requests = [];
  let shouldFail = failFirstRequest;
  const delivery = createCampaignDelivery({
    supabase,
    decideCampaign: async id => {
      campaign.status = "Scheduled";
      return campaign;
    },
    playbackAggregation: { run: async () => ({ upsertedFacts: 0 }) },
    env: { CMS_QUEUE_API_URL: "https://cms.example/api", CMS_INTERNAL_KEY: "server-secret" },
    fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body);
      requests.push({ url, options, body });
      if (url.endsWith("/queue/cancel")) {
        const item = db.cms_ad_queue.find(row => row.id === body.queueItemId);
        if (item?.status === "QUEUED") item.status = "CANCELLED";
        return {
          ok: true,
          status: 201,
          text: async () => JSON.stringify({
            cancelledId: item?.status === "CANCELLED" ? item.id : null,
            status: item?.status
          })
        };
      }
      if (shouldFail) {
        shouldFail = false;
        return {
          ok: false,
          status: 503,
          text: async () => JSON.stringify({ message: "temporarily unavailable" })
        };
      }
      const item = {
        id: randomUUID(),
        externalAdId: body.ads[0].externalAdId,
        screen_id: body.screenId,
        status: "QUEUED"
      };
      db.cms_ad_queue.push(item);
      return {
        ok: true,
        status: 201,
        text: async () => JSON.stringify({ enqueued: [{ id: item.id, externalAdId: item.externalAdId }] })
      };
    }
  });
  return { db, requests, delivery, campaign };
}

test("campaign scheduling prevents pending, paused, and out-of-hours playback", () => {
  const now = new Date("2026-11-23T04:30:00.000Z");
  const campaign = {
    status: "Scheduled",
    media: { url: "https://cdn.example/ad.mp4" },
    start_date: "2026-11-23",
    end_date: "2026-11-23",
    start_time: "09:00",
    end_time: "17:00",
    ad_duration: 15
  };
  assert.equal(scheduleState({ ...campaign, status: "Pending Approval" }, now), "inactive");
  assert.equal(scheduleState({ ...campaign, status: "Paused" }, now), "inactive");
  assert.equal(scheduleState(campaign, now), "active");
  assert.equal(scheduleState({ ...campaign, start_time: "11:00" }, now), "outside_hours");
  assert.equal(
    scheduleState({ ...campaign, start_date: "2026-11-22", end_date: "2026-11-22" }, now),
    "expired"
  );

  const overnight = {
    ...campaign,
    start_time: "20:00",
    end_time: "06:00"
  };
  assert.equal(scheduleState(overnight, new Date("2026-11-23T15:30:00.000Z")), "active");
  assert.equal(scheduleState(overnight, new Date("2026-11-24T00:30:00.000Z")), "active");
  assert.equal(scheduleState(overnight, new Date("2026-11-24T02:00:00.000Z")), "expired");
});

test("approving a campaign assigns its two mapped screens once and tracks playback acknowledgements", async () => {
  const { db, requests, delivery } = fixture();
  await delivery.approve("c12345678");

  assert.equal(db.campaigns[0].status, "Scheduled");
  assert.equal(db.campaign_target_vehicles.length, 2);
  assert.equal(db.campaign_device_assignments.length, 2);
  assert.equal(requests.length, 2);
  assert.deepEqual(new Set(requests.map(request => request.body.screenId)), new Set([
    "33333333-3333-4333-8333-333333333331",
    "33333333-3333-4333-8333-333333333332"
  ]));
  const [year, month, day] = istNowParts().date.split("-").map(Number);
  const expectedExpiry = new Date(
    Date.UTC(year, month - 1, day, 23, 59) - 330 * 60_000
  ).toISOString();
  for (const request of requests) {
    assert.equal(request.url, "https://cms.example/api/queue/assign");
    assert.equal(request.options.headers["x-cms-internal-key"], "server-secret");
    assert.deepEqual(request.body.ads[0], {
      title: "Spring offer",
      advertiser: "Example Co",
      durationSec: 15,
      externalAdId: "c12345678",
      mediaUrl: "https://cdn.example/creative.mp4",
      expiresAt: expectedExpiry
    });
  }
  assert.ok(db.campaign_device_assignments.every(item => item.status === "queued"));

  await delivery.approve("c12345678");
  assert.equal(requests.length, 2);
  assert.equal(db.campaign_device_assignments.length, 2);

  db.cms_ad_queue[0].status = "PLAYING";
  db.cms_ad_queue[0].started_at = new Date().toISOString();
  await delivery.list();
  assert.equal(db.campaign_device_assignments.find(item => item.queue_item_id === db.cms_ad_queue[0].id).status, "delivered");

  db.cms_ad_queue[0].status = "COMPLETED";
  await delivery.list();
  assert.equal(db.campaign_device_assignments.find(item => item.queue_item_id === db.cms_ad_queue[0].id).status, "completed");
});

test("approving a campaign can target the requested eligible Auto Number", async () => {
  const { db, requests, delivery, campaign } = fixture();
  campaign.autos_booked = 1;

  const result = await delivery.approve(campaign.id, [" ka01-aa0002 "]);

  assert.equal(result.selectedVehicles, 1);
  assert.deepEqual(db.campaign_target_vehicles.map(item => item.vehicle_no), ["KA01AA0002"]);
  assert.deepEqual(requests.map(request => request.body.screenId), [
    "33333333-3333-4333-8333-333333333332"
  ]);
});

test("campaign approval rejects duplicate, incomplete, and ineligible Auto Number selections", async () => {
  const { db, delivery, campaign } = fixture();

  await assert.rejects(
    delivery.approve(campaign.id, ["KA01AA0001", " ka01-aa0001 "]),
    /Each selected Auto Number must be unique/
  );
  await assert.rejects(
    delivery.approve(campaign.id, ["KA01AA0001"]),
    /Select exactly 2 Auto Number/
  );
  await assert.rejects(
    delivery.approve(campaign.id, ["KA01AA0001", "KA09ZZ9999"]),
    /not eligible or available/
  );

  assert.equal(campaign.status, "Pending Approval");
  assert.equal(db.campaign_target_vehicles.length, 0);
  assert.equal(db.campaign_device_assignments.length, 0);
});

test("unapproved campaigns and offline-but-registered devices are never dropped or delivered early", async () => {
  const { db, requests, delivery, campaign } = fixture();
  await delivery.runDue();
  assert.equal(requests.length, 0);

  campaign.status = "Scheduled";
  campaign.start_date = "2999-01-01";
  campaign.end_date = "2999-01-01";
  const selected = await delivery.approve("c12345678");
  assert.equal(selected.selectedVehicles, 2);
  assert.equal(requests.length, 0);

  campaign.start_date = istNowParts().date;
  campaign.end_date = istNowParts().date;
  await delivery.runDue();
  assert.equal(requests.length, 2);
  assert.ok(db.campaign_device_assignments.every(item => item.status === "queued"));

  db.cms_ad_queue[1].status = "PLAYING";
  db.cms_ad_queue[1].started_at = new Date().toISOString();
  await delivery.runDue();
  assert.equal(db.campaign_device_assignments.find(item => item.queue_item_id === db.cms_ad_queue[1].id).status, "delivered");
});

test("paused campaigns cancel queued items without interrupting playback", async () => {
  const { db, delivery } = fixture();
  await delivery.approve("c12345678");
  db.cms_ad_queue[0].status = "PLAYING";
  db.cms_ad_queue[0].started_at = new Date().toISOString();
  db.campaigns[0].status = "Paused";

  await delivery.runDue();

  assert.equal(db.cms_ad_queue[0].status, "PLAYING");
  assert.equal(db.cms_ad_queue[1].status, "CANCELLED");
  assert.equal(
    db.campaign_device_assignments.find(item => item.queue_item_id === db.cms_ad_queue[0].id).status,
    "delivered"
  );
  assert.equal(
    db.campaign_device_assignments.find(item => item.queue_item_id === db.cms_ad_queue[1].id).status,
    "cancelled"
  );
});

test("temporary CMS failures are recorded and retried without creating duplicate queue items", async () => {
  const { db, requests, delivery } = fixture({ failFirstRequest: true });
  await delivery.approve("c12345678");

  const failed = db.campaign_device_assignments.find(item => item.status === "failed");
  assert.ok(failed);
  assert.equal(failed.attempt_count, 1);
  assert.equal(db.campaign_delivery_attempts.find(item => item.assignment_id === failed.id).status, "failed");
  failed.next_retry_at = new Date(0).toISOString();

  await delivery.runDue();
  assert.equal(failed.status, "queued");
  assert.equal(failed.attempt_count, 2);
  assert.equal(requests.length, 3);
  assert.equal(db.cms_ad_queue.length, 2);
});

test("overlapping reservations prevent selecting the same vehicle for another campaign", async () => {
  const { db, delivery, campaign } = fixture();
  db.campaign_target_vehicles.push({
    id: randomUUID(),
    campaign_id: "another-campaign",
    cms_vehicle_id: "11111111-1111-4111-8111-111111111111",
    start_date: campaign.start_date,
    end_date: campaign.end_date,
    status: "reserved"
  });

  await assert.rejects(
    delivery.approve(campaign.id),
    /only 1 eligible, available mapped vehicles/
  );
  assert.equal(campaign.status, "Pending Approval");
  assert.equal(db.campaign_device_assignments.length, 0);
});

test("expired campaign is stopped and is not reactivated by a later run", async () => {
  const { db, delivery, campaign } = fixture();
  await delivery.approve(campaign.id);
  assert.ok(db.cms_ad_queue.length >= 1);

  campaign.start_date = "2020-01-01";
  campaign.end_date = "2020-01-01";
  campaign.start_time = "09:00";
  campaign.end_time = "17:00";
  campaign.status = "Active";

  const first = await delivery.runDue();
  assert.ok(first.campaignsExpired >= 1 || first.lifecycle?.completed >= 1);
  assert.equal(db.campaigns[0].status, "Completed");
  // Natural schedule end → assignment completed (not cancelled)
  assert.ok(
    db.campaign_device_assignments.every(item =>
      ["completed", "failed"].includes(item.status)
    )
  );
  assert.ok(
    db.campaign_device_assignments.every(
      item => item.status !== "cancelled" && !item.last_error
    )
  );
  assert.ok(db.cms_ad_queue.some(item => item.status === "CANCELLED"));

  const beforeStatus = db.campaigns[0].status;
  const second = await delivery.runDue();
  assert.equal(db.campaigns[0].status, beforeStatus);
  assert.equal(db.campaigns[0].status, "Completed");
  assert.equal(second.successfulAssignments, 0);
});

test("rejected campaign marks open assignments cancelled, not completed", async () => {
  const { db, delivery, campaign } = fixture();
  await delivery.approve(campaign.id);
  campaign.status = "Rejected";
  campaign.rejection_reason = "Creative policy";
  await delivery.runDue();
  assert.ok(
    db.campaign_device_assignments.every(item => item.status === "cancelled")
  );
  assert.ok(
    db.campaign_device_assignments.every(item =>
      /Campaign is Rejected/i.test(String(item.last_error || ""))
    )
  );
});

test("permanent assignment failure stops retrying after max attempts", async () => {
  const { db, delivery, campaign } = fixture();
  campaign.status = "Scheduled";
  const assignment = {
    id: "assign-perm-1",
    campaign_id: campaign.id,
    screen_id: "33333333-3333-4333-8333-333333333331",
    cms_vehicle_id: "11111111-1111-4111-8111-111111111111",
    device_id: "device-1",
    vehicle_no: "KA01AA0001",
    status: "failed",
    attempt_count: 8,
    next_retry_at: null,
    last_error: "CMS permanently unavailable",
    queue_item_id: null
  };
  db.campaign_device_assignments.push(assignment);
  const beforeAttempts = db.campaign_delivery_attempts.length;
  await delivery.runDue();
  assert.equal(assignment.attempt_count, 8);
  assert.equal(db.campaign_delivery_attempts.length, beforeAttempts);
  assert.equal(assignment.queue_item_id, null);
});

test("one failed assignment does not stop processing other campaigns", async () => {
  const { db, delivery, campaign } = fixture();
  const today = istNowParts().date;
  const other = {
    ...campaign,
    id: "c99999999",
    name: "Other campaign",
    status: "Scheduled"
  };
  db.campaigns.push(other);
  db.campaign_device_assignments.push(
    {
      id: "bad-assign",
      campaign_id: campaign.id,
      screen_id: "33333333-3333-4333-8333-333333333331",
      cms_vehicle_id: "11111111-1111-4111-8111-111111111111",
      status: "pending",
      attempt_count: 0,
      queue_item_id: null
    },
    {
      id: "good-assign",
      campaign_id: other.id,
      screen_id: "33333333-3333-4333-8333-333333333332",
      cms_vehicle_id: "22222222-2222-4222-8222-222222222222",
      status: "pending",
      attempt_count: 0,
      queue_item_id: null
    }
  );
  campaign.status = "Scheduled";
  campaign.owner_id = "missing-owner";
  other.owner_id = "owner-1";
  other.start_date = today;
  other.end_date = today;
  other.start_time = "00:00";
  other.end_time = "23:59";
  other.media = { url: "https://cdn.example/other.mp4" };
  other.ad_duration = 15;

  const summary = await delivery.runDue();
  assert.ok(summary.executionId);
  assert.ok(["completed", "completed_with_errors"].includes(summary.status));
  assert.equal(db.campaign_device_assignments.find(a => a.id === "good-assign").status, "queued");
  assert.equal(db.cms_ad_queue.length, 1);
});

test("duplicate concurrent runDue skips while lock is held", async () => {
  const { db, delivery } = fixture();
  db.campaign_delivery_runs.push({
    id: "held-run",
    status: "running",
    started_at: new Date().toISOString(),
    locked_until: new Date(Date.now() + 120_000).toISOString()
  });
  const summary = await delivery.runDue();
  assert.equal(summary.status, "skipped");
  assert.equal(summary.executionId, "held-run");
});

test("scheduler recovers after a stale failed lock window", async () => {
  const { db, delivery, campaign } = fixture();
  db.campaign_delivery_runs.push({
    id: "stale-run",
    status: "running",
    started_at: new Date(Date.now() - 10 * 60_000).toISOString(),
    locked_until: new Date(Date.now() - 60_000).toISOString()
  });
  campaign.status = "Scheduled";
  await delivery.approve(campaign.id);
  const summary = await delivery.runDue();
  assert.notEqual(summary.status, "skipped");
  assert.ok(summary.successfulAssignments >= 1 || summary.assignmentsProcessed >= 1);
});

test("runDue returns a structured execution summary", async () => {
  const { delivery } = fixture();
  const summary = await delivery.runDue();
  for (const key of [
    "executionId",
    "startedAt",
    "completedAt",
    "status",
    "campaignsChecked",
    "campaignsActivated",
    "campaignsExpired",
    "assignmentsProcessed",
    "successfulAssignments",
    "failedAssignments",
    "retryAttempts",
    "playbackRecordsReconciled",
    "errors"
  ]) {
    assert.ok(key in summary, `missing ${key}`);
  }
  assert.equal(Array.isArray(summary.errors), true);
});

test("maintenance and suspended devices are not allocated on approve", async () => {
  const { db, delivery, campaign } = fixture();
  db.admin_dm_devices.forEach(d => {
    d.lifecycle_status = "maintenance";
  });
  await assert.rejects(
    delivery.approve(campaign.id),
    /only 0 eligible|eligible, available mapped vehicles/i
  );
  assert.equal(db.campaign_device_assignments.length, 0);

  db.admin_dm_devices.forEach(d => {
    d.lifecycle_status = "suspended";
  });
  await assert.rejects(
    delivery.approve(campaign.id),
    /only 0 eligible|eligible, available mapped vehicles/i
  );
});
