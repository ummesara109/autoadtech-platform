"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { randomUUID } = require("node:crypto");
const {
  canTransition,
  assertTransition,
  lifecyclePhase,
  createLifecycleSync,
  STATUSES
} = require("../lib/campaign-lifecycle");
const { createCampaignDelivery, scheduleState } = require("../lib/campaign-delivery");

class FakeQuery {
  constructor(database, table) {
    this.database = database;
    this.table = table;
    this.filters = [];
    this.operation = "select";
    this.values = null;
    this.conflict = null;
  }
  select() { return this; }
  eq(column, value) { this.filters.push(row => row[column] === value); return this; }
  in(column, values) { this.filters.push(row => values.includes(row[column])); return this; }
  not(column, operator, value) {
    this.filters.push(row => operator === "is" && value === null ? row[column] !== null : true);
    return this;
  }
  lte() { return this; }
  gte() { return this; }
  gt(column, value) { this.filters.push(row => row[column] > value); return this; }
  limit(count) { this.limitCount = count; return this; }
  order() { return this; }
  insert(values) {
    this.operation = "insert";
    this.values = Array.isArray(values) ? values : [values];
    return this;
  }
  upsert(values, options = {}) {
    this.operation = "upsert";
    this.values = Array.isArray(values) ? values : [values];
    this.conflict = options.onConflict?.split(",") || [];
    return this;
  }
  update(values) { this.operation = "update"; this.values = values; return this; }
  maybeSingle() { return Promise.resolve(this.execute(true)); }
  single() { return Promise.resolve(this.execute(true)); }
  then(resolve, reject) { return Promise.resolve(this.execute()).then(resolve, reject); }
  execute(single = false) {
    const records = this.database[this.table] || (this.database[this.table] = []);
    let rows = records.filter(row => this.filters.every(filter => filter(row)));
    if (this.limitCount) rows = rows.slice(0, this.limitCount);
    if (this.operation === "insert" || this.operation === "upsert") {
      const written = [];
      for (const value of this.values) {
        const conflict = this.operation === "upsert" && this.conflict.length
          ? records.find(row => this.conflict.every(key => row[key] === value[key]))
          : null;
        if (conflict) {
          Object.assign(conflict, value);
          written.push(conflict);
          continue;
        }
        const row = { id: value.id || randomUUID(), ...value };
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

test("pending approval can become scheduled or rejected only", () => {
  assert.equal(canTransition("Pending Approval", "Scheduled"), true);
  assert.equal(canTransition("Pending Approval", "Rejected"), true);
  assert.equal(canTransition("Pending Approval", "Active"), false);
  assert.throws(() => assertTransition("Completed", "Active"), /Invalid campaign status/);
});

test("lifecyclePhase reflects allocation without inventing impressions", () => {
  assert.equal(
    lifecyclePhase({ status: "Pending Approval" }, []),
    "Pending Approval"
  );
  assert.equal(
    lifecyclePhase({ status: "Scheduled" }, [{ status: "pending" }]),
    "Allocating Devices"
  );
  assert.equal(
    lifecyclePhase({ status: "Scheduled" }, [{ status: "queued" }]),
    "Scheduled"
  );
  assert.equal(lifecyclePhase({ status: "Active" }, []), "Active");
});

test("syncFromSchedule activates only when delivery started and schedule is live", async () => {
  const today = new Date().toLocaleString("en-CA", { timeZone: "Asia/Kolkata" }).slice(0, 10);
  const db = {
    campaigns: [{
      id: "c1",
      status: "Scheduled",
      media: { url: "https://cdn.example/a.mp4" },
      ad_duration: 15,
      start_date: today,
      end_date: today,
      start_time: "00:00",
      end_time: "23:59"
    }]
  };
  const lifecycle = createLifecycleSync({
    supabase: { from: table => new FakeQuery(db, table) },
    scheduleState
  });
  const assignments = new Map([["c1", [{ status: "queued" }]]]);
  const result = await lifecycle.syncFromSchedule(db.campaigns, assignments);
  assert.equal(result.activated, 1);
  assert.equal(db.campaigns[0].status, "Active");
});

test("temporary failed assignments do not mark the campaign Failed", async () => {
  const today = new Date().toLocaleString("en-CA", { timeZone: "Asia/Kolkata" }).slice(0, 10);
  const db = {
    campaigns: [{
      id: "c-temp",
      status: "Scheduled",
      media: { url: "https://cdn.example/a.mp4" },
      ad_duration: 15,
      start_date: today,
      end_date: today,
      start_time: "00:00",
      end_time: "23:59"
    }]
  };
  const lifecycle = createLifecycleSync({
    supabase: { from: table => new FakeQuery(db, table) },
    scheduleState
  });
  await lifecycle.syncFromSchedule(db.campaigns, new Map([["c-temp", [{
    status: "failed",
    attempt_count: 2,
    next_retry_at: new Date(Date.now() + 60_000).toISOString()
  }]]]));
  assert.equal(db.campaigns[0].status, "Scheduled");
});

test("exhausted failed assignments mark the campaign Failed", async () => {
  const today = new Date().toLocaleString("en-CA", { timeZone: "Asia/Kolkata" }).slice(0, 10);
  const db = {
    campaigns: [{
      id: "c-perm",
      status: "Scheduled",
      media: { url: "https://cdn.example/a.mp4" },
      ad_duration: 15,
      start_date: today,
      end_date: today,
      start_time: "00:00",
      end_time: "23:59"
    }]
  };
  const lifecycle = createLifecycleSync({
    supabase: { from: table => new FakeQuery(db, table) },
    scheduleState
  });
  await lifecycle.syncFromSchedule(db.campaigns, new Map([["c-perm", [{
    status: "failed",
    attempt_count: 8,
    next_retry_at: null
  }]]]));
  assert.equal(db.campaigns[0].status, "Failed");
});

test("expired Active campaign becomes Completed and cannot return to Active", async () => {
  const db = {
    campaigns: [{
      id: "c-exp",
      status: "Active",
      media: { url: "https://cdn.example/a.mp4" },
      ad_duration: 15,
      start_date: "2020-01-01",
      end_date: "2020-01-01",
      start_time: "09:00",
      end_time: "17:00"
    }]
  };
  const lifecycle = createLifecycleSync({
    supabase: { from: table => new FakeQuery(db, table) },
    scheduleState
  });
  const result = await lifecycle.syncFromSchedule(db.campaigns, new Map());
  assert.equal(result.completed, 1);
  assert.equal(db.campaigns[0].status, "Completed");
  assert.equal(canTransition("Completed", "Active"), false);
});

test("rejected campaigns are never queued to CMS", async () => {
  const today = new Date().toLocaleString("en-CA", { timeZone: "Asia/Kolkata" }).slice(0, 10);
  const campaign = {
    id: "crej001",
    owner_id: "owner-1",
    name: "Rejected ad",
    status: "Pending Approval",
    location: "location-1",
    autos_booked: 1,
    ad_duration: 15,
    start_date: today,
    end_date: today,
    start_time: "00:00",
    end_time: "23:59",
    media: { url: "https://cdn.example/a.mp4" },
    budget: 1000
  };
  const db = {
    campaigns: [campaign],
    locations: [{ id: "location-1", name: "Central" }],
    users: [{ id: "owner-1", name: "Adv", company: "Co" }],
    admin_vehicles: [],
    vehicle_cms_link: [],
    cms_vehicles: [],
    cms_screens: [],
    cms_operators: [],
    cms_screen_assignments: [],
    admin_dm_devices: [],
    campaign_target_vehicles: [],
    campaign_device_assignments: [],
    campaign_delivery_attempts: [],
    cms_ad_queue: [],
    invoices: [],
    campaign_playback_facts: [],
    cms_playback_history: []
  };
  const requests = [];
  const delivery = createCampaignDelivery({
    supabase: { from: table => new FakeQuery(db, table) },
    decideCampaign: async (id, decision, reason) => {
      const row = db.campaigns.find(c => c.id === id);
      row.status = decision;
      row.rejection_reason = reason;
      return row;
    },
    env: { CMS_QUEUE_API_URL: "https://cms.example/api", CMS_INTERNAL_KEY: "secret" },
    fetchImpl: async (url, options) => {
      requests.push({ url, body: JSON.parse(options.body) });
      return { ok: true, status: 201, text: async () => "{}" };
    },
    playbackAggregation: { run: async () => ({ upsertedFacts: 0 }) }
  });

  await delivery.reject("crej001", "Creative policy");
  assert.equal(campaign.status, "Rejected");
  assert.equal(campaign.rejection_reason, "Creative policy");
  assert.equal(requests.length, 0);
  assert.equal(db.cms_ad_queue.length, 0);
});

test("duplicate approval does not create a second CMS queue when already scheduled", async () => {
  const today = new Date().toLocaleString("en-CA", { timeZone: "Asia/Kolkata" }).slice(0, 10);
  const campaign = {
    id: "cdup001",
    owner_id: "owner-1",
    name: "Dup",
    status: "Scheduled",
    location: "location-1",
    autos_booked: 1,
    ad_duration: 15,
    start_date: today,
    end_date: today,
    start_time: "00:00",
    end_time: "23:59",
    media: { url: "https://cdn.example/a.mp4" },
    budget: 1000
  };
  const screen = "33333333-3333-4333-8333-333333333331";
  const cmsVehicle = "11111111-1111-4111-8111-111111111111";
  const db = {
    campaigns: [campaign],
    locations: [{ id: "location-1", name: "Central" }],
    users: [{ id: "owner-1", name: "Adv", company: "Co", email: "a@b.co" }],
    admin_vehicles: [{ id: "admin-1", payload: { no: "KA01AA0001", area: "Central", status: "Active" } }],
    vehicle_cms_link: [{
      admin_vehicle_id: "admin-1",
      admin_device_id: "device-1",
      cms_vehicle_id: cmsVehicle,
      cms_screen_id: screen,
      status: "Active"
    }],
    cms_vehicles: [{ id: cmsVehicle, auto_number: "KA01AA0001", status: "active" }],
    cms_screens: [{ id: screen, vehicle_id: cmsVehicle, is_active: true }],
    cms_operators: [{ id: "op-1", vehicle_id: cmsVehicle, is_active: true }],
    cms_screen_assignments: [{ operator_id: "op-1", screen_id: screen }],
    admin_dm_devices: [{
      id: "device-pk-1",
      device_id: "device-1",
      vehicle_id: "admin-1",
      vehicle_no: "KA01AA0001",
      lifecycle_status: "active"
    }],
    campaign_target_vehicles: [{
      id: "t1",
      campaign_id: campaign.id,
      admin_vehicle_id: "admin-1",
      vehicle_no: "KA01AA0001",
      admin_device_pk: "device-pk-1",
      device_id: "device-1",
      cms_vehicle_id: cmsVehicle,
      screen_id: screen,
      start_date: today,
      end_date: today,
      start_time: "00:00",
      end_time: "23:59",
      status: "reserved"
    }],
    campaign_device_assignments: [{
      id: "a1",
      campaign_id: campaign.id,
      target_vehicle_id: "t1",
      admin_device_pk: "device-pk-1",
      device_id: "device-1",
      vehicle_no: "KA01AA0001",
      cms_vehicle_id: cmsVehicle,
      screen_id: screen,
      queue_item_id: "q1",
      status: "queued",
      attempt_count: 1
    }],
    campaign_delivery_attempts: [],
    cms_ad_queue: [{ id: "q1", screen_id: screen, external_ad_id: campaign.id, status: "QUEUED" }],
    invoices: [],
    campaign_playback_facts: [],
    cms_playback_history: []
  };
  let decideCalls = 0;
  const requests = [];
  const delivery = createCampaignDelivery({
    supabase: { from: table => new FakeQuery(db, table) },
    decideCampaign: async () => {
      decideCalls += 1;
      return campaign;
    },
    env: { CMS_QUEUE_API_URL: "https://cms.example/api", CMS_INTERNAL_KEY: "secret" },
    fetchImpl: async (url, options) => {
      requests.push({ url, body: JSON.parse(options.body || "{}") });
      return {
        ok: true,
        status: 201,
        text: async () => JSON.stringify({ enqueued: [{ id: "q1" }] })
      };
    },
    playbackAggregation: { run: async () => ({ upsertedFacts: 0 }) }
  });

  await delivery.approve(campaign.id);
  await delivery.approve(campaign.id);
  assert.equal(decideCalls, 0, "already Scheduled campaigns must not re-decide");
  assert.equal(db.campaign_target_vehicles.length, 1);
  assert.equal(db.campaign_device_assignments.length, 1);
});
