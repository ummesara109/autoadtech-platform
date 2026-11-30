"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { randomUUID } = require("node:crypto");
const {
  createPlaybackAggregation,
  summarizeFacts,
  resolveOutcome,
  durationSec
} = require("../lib/playback-aggregation");

class FakeQuery {
  constructor(database, table) {
    this.database = database;
    this.table = table;
    this.filters = [];
    this.operation = "select";
    this.values = [];
    this.conflict = null;
  }

  select() { return this; }
  eq(column, value) { this.filters.push(row => row[column] === value); return this; }
  in(column, values) {
    this.filters.push(row => values.includes(row[column]));
    return this;
  }
  not(column, operator, value) {
    this.filters.push(row =>
      operator === "is" && value === null ? row[column] !== null : true
    );
    return this;
  }
  upsert(values, options = {}) {
    this.operation = "upsert";
    this.values = Array.isArray(values) ? values : [values];
    this.conflict = options.onConflict?.split(",") || [];
    return this;
  }
  update(values) {
    this.operation = "update";
    this.values = values;
    return this;
  }
  then(resolve, reject) {
    return Promise.resolve(this.execute()).then(resolve, reject);
  }

  execute(single = false) {
    const records = this.database[this.table] || (this.database[this.table] = []);
    let rows = records.filter(row => this.filters.every(filter => filter(row)));

    if (this.operation === "upsert") {
      const written = [];
      for (const value of this.values) {
        const conflict = this.conflict.length
          ? records.find(row =>
              this.conflict.every(key => row[key] === value[key])
            )
          : null;
        if (conflict) {
          Object.assign(conflict, value);
          written.push(conflict);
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

function fixture() {
  const campaignId = "cplay0001";
  const queueA = "11111111-1111-4111-8111-111111111111";
  const queueB = "22222222-2222-4222-8222-222222222222";
  const queueC = "33333333-3333-4333-8333-333333333333";
  const started = "2026-11-25T04:30:00.000Z";
  const ended = "2026-11-25T04:30:15.000Z";

  const db = {
    campaigns: [
      {
        id: campaignId,
        owner_id: "owner-1",
        name: "Demo",
        playback: {
          starts: 0,
          completed: 0,
          interrupted: 0,
          failed: 0,
          runningHours: 0,
          activeDevices: 0
        },
        daily: {}
      }
    ],
    campaign_device_assignments: [
      {
        id: "asg-1",
        campaign_id: campaignId,
        queue_item_id: queueA,
        admin_device_pk: "dev-pk-1",
        device_id: "device-1",
        vehicle_no: "KA01AA0001",
        cms_vehicle_id: "v1",
        screen_id: "s1",
        status: "delivered"
      },
      {
        id: "asg-2",
        campaign_id: campaignId,
        queue_item_id: queueB,
        admin_device_pk: "dev-pk-2",
        device_id: "device-2",
        vehicle_no: "KA01AA0002",
        cms_vehicle_id: "v2",
        screen_id: "s2",
        status: "delivered"
      },
      {
        id: "asg-3",
        campaign_id: campaignId,
        queue_item_id: queueC,
        admin_device_pk: "dev-pk-3",
        device_id: "device-3",
        vehicle_no: "KA01AA0003",
        cms_vehicle_id: "v3",
        screen_id: "s3",
        status: "queued"
      }
    ],
    cms_ad_queue: [
      {
        id: queueA,
        status: "COMPLETED",
        started_at: started,
        ended_at: ended,
        duration_sec: 15,
        external_ad_id: campaignId,
        screen_id: "s1",
        vehicle_id: "v1"
      },
      {
        id: queueB,
        status: "PLAYING",
        started_at: started,
        ended_at: null,
        duration_sec: 15,
        external_ad_id: campaignId,
        screen_id: "s2",
        vehicle_id: "v2"
      },
      {
        id: queueC,
        status: "QUEUED",
        started_at: null,
        ended_at: null,
        duration_sec: 15,
        external_ad_id: campaignId,
        screen_id: "s3",
        vehicle_id: "v3"
      }
    ],
    cms_playback_history: [
      {
        id: "hist-1",
        queue_item_id: queueA,
        started_at: started,
        ended_at: ended,
        outcome: "COMPLETED"
      }
    ],
    campaign_playback_facts: []
  };

  const supabase = { from: table => new FakeQuery(db, table) };
  const aggregation = createPlaybackAggregation({
    supabase,
    now: () => Date.parse("2026-11-25T04:30:05.000Z")
  });

  return { db, aggregation, campaignId, queueA, queueB, queueC, started, ended };
}

test("durationSec uses recorded timestamps", () => {
  assert.equal(
    durationSec("2026-11-25T04:30:00.000Z", "2026-11-25T04:30:15.000Z"),
    15
  );
});

test("queued ads without started_at are not playback", () => {
  assert.equal(
    resolveOutcome({
      queueItem: { status: "QUEUED", started_at: null, duration_sec: 15 }
    }),
    null
  );
});

test("incomplete playback counts as start/playing, not completed", async () => {
  const { aggregation, db, campaignId, queueB } = fixture();
  // Only keep the in-progress device play
  db.campaign_device_assignments = db.campaign_device_assignments.filter(
    row => row.queue_item_id === queueB
  );
  db.cms_ad_queue = db.cms_ad_queue.filter(row => row.id === queueB);
  db.cms_playback_history = [];

  const result = await aggregation.run();
  assert.equal(result.upsertedFacts, 1);
  assert.equal(result.totals.starts, 1);
  assert.equal(result.totals.completed, 0);
  assert.equal(result.totals.interrupted, 0);
  assert.equal(db.campaigns[0].playback.starts, 1);
  assert.equal(db.campaigns[0].playback.completed, 0);
  assert.equal(db.campaigns[0].id, campaignId);
});

test("completed playback increments completed and duration hours", async () => {
  const { aggregation, db, queueA } = fixture();
  db.campaign_device_assignments = db.campaign_device_assignments.filter(
    row => row.queue_item_id === queueA
  );
  db.cms_ad_queue = db.cms_ad_queue.filter(row => row.id === queueA);

  const result = await aggregation.run();
  assert.equal(result.totals.starts, 1);
  assert.equal(result.totals.completed, 1);
  assert.equal(result.totals.failed, 0);
  assert.ok(result.totals.runningHours > 0);
  assert.equal(db.campaign_playback_facts.length, 1);
  assert.equal(db.campaign_playback_facts[0].outcome, "completed");
  assert.equal(db.campaign_playback_facts[0].duration_sec, 15);
});

test("duplicate complete sync does not double-count", async () => {
  const { aggregation, db, queueA } = fixture();
  db.campaign_device_assignments = db.campaign_device_assignments.filter(
    row => row.queue_item_id === queueA
  );
  db.cms_ad_queue = db.cms_ad_queue.filter(row => row.id === queueA);

  await aggregation.run();
  await aggregation.run();

  assert.equal(db.campaign_playback_facts.length, 1);
  assert.equal(db.campaigns[0].playback.starts, 1);
  assert.equal(db.campaigns[0].playback.completed, 1);
});

test("failed playback is tracked separately from interrupted", async () => {
  const { aggregation, db, queueA } = fixture();
  db.campaign_device_assignments = db.campaign_device_assignments.filter(
    row => row.queue_item_id === queueA
  );
  db.cms_ad_queue = db.cms_ad_queue.filter(row => row.id === queueA);
  db.cms_ad_queue[0].status = "FAILED";
  db.cms_playback_history[0].outcome = "FAILED";

  const result = await aggregation.run();
  assert.equal(result.totals.failed, 1);
  assert.equal(result.totals.interrupted, 0);
  assert.equal(result.totals.completed, 0);
  assert.equal(result.totals.starts, 1);
});

test("multiple devices sum into one campaign", async () => {
  const { aggregation, db, queueA, queueB } = fixture();
  // Complete both devices
  db.cms_ad_queue.find(row => row.id === queueB).status = "COMPLETED";
  db.cms_ad_queue.find(row => row.id === queueB).ended_at =
    "2026-11-25T04:30:20.000Z";
  db.cms_playback_history.push({
    id: "hist-2",
    queue_item_id: queueB,
    started_at: "2026-11-25T04:30:00.000Z",
    ended_at: "2026-11-25T04:30:20.000Z",
    outcome: "COMPLETED"
  });
  // Drop queued-only device
  db.campaign_device_assignments = db.campaign_device_assignments.filter(
    row => row.queue_item_id === queueA || row.queue_item_id === queueB
  );

  const result = await aggregation.run();
  assert.equal(result.totals.starts, 2);
  assert.equal(result.totals.completed, 2);
  assert.equal(db.campaigns[0].playback.starts, 2);
  assert.equal(db.campaigns[0].playback.completed, 2);
  assert.equal(db.campaign_playback_facts.length, 2);
});

test("summarizeFacts ignores rows without starts", () => {
  const summary = summarizeFacts([
    { started_at: null, outcome: "completed" },
    {
      started_at: "2026-11-25T04:30:00.000Z",
      ended_at: "2026-11-25T04:30:10.000Z",
      duration_sec: 10,
      outcome: "completed",
      device_id: "d1"
    }
  ]);
  assert.equal(summary.playback.starts, 1);
  assert.equal(summary.playback.completed, 1);
});

test("stale playing becomes interrupted", () => {
  assert.equal(
    resolveOutcome({
      queueItem: {
        status: "PLAYING",
        started_at: "2026-11-25T03:00:00.000Z",
        duration_sec: 15
      },
      now: Date.parse("2026-11-25T04:30:00.000Z")
    }),
    "interrupted"
  );
});
