"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  summarizeFacts,
  materializeOwnerPlayback
} = require("./playback-materialize");

test("owner materialize only updates that advertiser's campaigns", async () => {
  const campaigns = [
    {
      id: "c1",
      owner_id: "owner-a",
      playback: { starts: 0, completed: 0 },
      daily: {}
    },
    {
      id: "c2",
      owner_id: "owner-b",
      playback: { starts: 9, completed: 9 },
      daily: {}
    }
  ];

  const facts = [
    {
      campaign_id: "c1",
      started_at: "2026-11-25T04:30:00.000Z",
      duration_sec: 12,
      outcome: "completed",
      device_id: "d1"
    }
  ];

  const supabase = {
    from(table) {
      if (table === "campaign_playback_facts") {
        return {
          select() {
            return {
              in() {
                return Promise.resolve({ data: facts, error: null });
              }
            };
          }
        };
      }
      if (table === "campaigns") {
        return {
          update(values) {
            return {
              eq(column, value) {
                return {
                  eq(column2, value2) {
                    const row = campaigns.find(
                      c => c[column] === value && c[column2] === value2
                    );
                    if (row) Object.assign(row, values);
                    return Promise.resolve({ data: row, error: null });
                  }
                };
              }
            };
          }
        };
      }
      throw new Error(`unexpected table ${table}`);
    }
  };

  const updated = await materializeOwnerPlayback(
    supabase,
    "owner-a",
    campaigns
  );

  assert.equal(updated.find(c => c.id === "c1").playback.completed, 1);
  assert.equal(updated.find(c => c.id === "c2").playback.completed, 9);
});

test("summarizeFacts keeps failed separate from interrupted", () => {
  const { playback } = summarizeFacts([
    {
      started_at: "2026-11-25T04:30:00.000Z",
      outcome: "failed",
      duration_sec: 5
    },
    {
      started_at: "2026-11-25T04:31:00.000Z",
      outcome: "interrupted",
      duration_sec: null
    }
  ]);
  assert.equal(playback.starts, 2);
  assert.equal(playback.failed, 1);
  assert.equal(playback.interrupted, 1);
  assert.equal(playback.completed, 0);
});
