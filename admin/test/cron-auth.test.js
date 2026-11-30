"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { verifyCronSecret } = require("../lib/cron-auth");
const { createCampaignDelivery } = require("../lib/campaign-delivery");
const { randomUUID } = require("node:crypto");

test("scheduler auth succeeds with the correct secret", () => {
  const result = verifyCronSecret(
    { headers: { authorization: "Bearer super-secret" } },
    { CRON_SECRET: "super-secret" }
  );
  assert.equal(result.ok, true);
});

test("scheduler rejects missing or incorrect secrets", () => {
  assert.equal(
    verifyCronSecret({ headers: {} }, { CRON_SECRET: "super-secret" }).ok,
    false
  );
  assert.equal(
    verifyCronSecret(
      { headers: { authorization: "Bearer wrong" } },
      { CRON_SECRET: "super-secret" }
    ).code,
    401
  );
  assert.equal(
    verifyCronSecret(
      { headers: { authorization: "Bearer x" } },
      {}
    ).code,
    503
  );
});

class FakeQuery {
  constructor(database, table) {
    this.database = database;
    this.table = table;
    this.filters = [];
    this.operation = "select";
    this.values = null;
    this.limitCount = null;
  }
  select() { return this; }
  eq(column, value) { this.filters.push(row => row[column] === value); return this; }
  in(column, values) { this.filters.push(row => values.includes(row[column])); return this; }
  gt(column, value) { this.filters.push(row => row[column] > value); return this; }
  gte() { return this; }
  lte() { return this; }
  not() { return this; }
  order() { return this; }
  limit(n) { this.limitCount = n; return this; }
  insert(values) {
    this.operation = "insert";
    this.values = Array.isArray(values) ? values : [values];
    return this;
  }
  update(values) { this.operation = "update"; this.values = values; return this; }
  maybeSingle() { return Promise.resolve(this.execute(true)); }
  then(resolve, reject) { return Promise.resolve(this.execute()).then(resolve, reject); }
  execute(single = false) {
    const records = this.database[this.table] || (this.database[this.table] = []);
    let rows = records.filter(row => this.filters.every(f => f(row)));
    if (this.limitCount) rows = rows.slice(0, this.limitCount);
    if (this.operation === "insert") {
      const written = this.values.map(v => {
        const row = { id: randomUUID(), ...v };
        records.push(row);
        return row;
      });
      rows = written;
    } else if (this.operation === "update") {
      rows.forEach(row => Object.assign(row, this.values));
    }
    if (single) return { data: rows[0] || null, error: null };
    return { data: rows, error: null };
  }
}

test("concurrent scheduler executions skip when a lock is held", async () => {
  const now = Date.now();
  const db = {
    campaign_delivery_runs: [{
      id: "run-1",
      status: "running",
      started_at: new Date(now).toISOString(),
      locked_until: new Date(now + 60_000).toISOString()
    }],
    campaigns: [],
    campaign_device_assignments: [],
    users: [],
    cms_ad_queue: [],
    campaign_playback_facts: [],
    cms_playback_history: []
  };
  const delivery = createCampaignDelivery({
    supabase: { from: table => new FakeQuery(db, table) },
    decideCampaign: async () => null,
    playbackAggregation: { run: async () => ({ upsertedFacts: 0 }) }
  });
  const summary = await delivery.runDue();
  assert.equal(summary.status, "skipped");
  assert.equal(summary.executionId, "run-1");
  assert.match(summary.errors[0], /already in progress/i);
});

test("campaign does not activate before schedule start (Asia/Kolkata)", () => {
  const { scheduleState } = require("../lib/campaign-delivery");
  const tomorrow = new Date();
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 2);
  const date = tomorrow.toLocaleString("en-CA", { timeZone: "Asia/Kolkata" }).slice(0, 10);
  const state = scheduleState({
    status: "Scheduled",
    media: { url: "https://cdn.example/a.mp4" },
    ad_duration: 15,
    start_date: date,
    end_date: date,
    start_time: "09:00",
    end_time: "21:00"
  });
  assert.equal(state, "not_started");
});
