"use strict";

/**
 * Aggregates verified CMS device playback into campaign_playback_facts and
 * materializes campaigns.playback / campaigns.daily for existing APIs.
 *
 * Rules:
 * - QUEUED (never started) is not playback
 * - starts require cms_ad_queue.started_at
 * - completed = successful COMPLETED only
 * - failed and interrupted are tracked separately
 * - duration from started_at / ended_at
 * - upsert on queue_item_id prevents duplicate counting (offline retries)
 */

const PLAY_STALE_GRACE_MS = 5 * 60 * 1000;

function unwrap(result, context) {
  if (result?.error) {
    const error = new Error(`${context}: ${result.error.message}`);
    error.cause = result.error;
    throw error;
  }
  return result?.data;
}

function istDate(value) {
  if (!value) return null;
  return new Date(value)
    .toLocaleString("en-CA", { timeZone: "Asia/Kolkata" })
    .slice(0, 10);
}

function durationSec(startedAt, endedAt) {
  if (!startedAt || !endedAt) return null;
  const ms = Date.parse(endedAt) - Date.parse(startedAt);
  if (!Number.isFinite(ms) || ms < 0) return null;
  return Math.round(ms / 1000);
}

function historyOutcome(row) {
  return String(row?.outcome || "COMPLETED").toUpperCase();
}

function resolveOutcome({ queueItem, history, now = Date.now() }) {
  const status = String(queueItem?.status || "").toUpperCase();
  const hist = history ? historyOutcome(history) : null;

  if (hist === "COMPLETED" || status === "COMPLETED") {
    return "completed";
  }
  if (hist === "FAILED" || status === "FAILED") {
    return "failed";
  }
  if (hist === "CANCELLED" || status === "CANCELLED") {
    return "interrupted";
  }

  if (!queueItem?.started_at) return null;

  if (status === "PLAYING" || status === "QUEUED") {
    const startedMs = Date.parse(queueItem.started_at);
    const expectedMs =
      (Number(queueItem.duration_sec) > 0
        ? Number(queueItem.duration_sec) * 1000
        : 60_000) + PLAY_STALE_GRACE_MS;
    if (Number.isFinite(startedMs) && now - startedMs > expectedMs) {
      return "interrupted";
    }
    return "playing";
  }

  return "interrupted";
}

function emptyPlayback() {
  return {
    starts: 0,
    completed: 0,
    interrupted: 0,
    failed: 0,
    runningHours: 0,
    activeDevices: 0
  };
}

function summarizeFacts(facts = []) {
  const playback = emptyPlayback();
  const daily = {};
  const active = new Set();

  for (const fact of facts) {
    if (!fact?.started_at) continue;

    playback.starts += 1;
    const dayKey = istDate(fact.started_at);
    if (dayKey) {
      daily[dayKey] = daily[dayKey] || {
        starts: 0,
        completed: 0,
        interrupted: 0,
        failed: 0
      };
      daily[dayKey].starts += 1;
    }

    if (fact.outcome === "completed") {
      playback.completed += 1;
      if (dayKey) daily[dayKey].completed += 1;
    } else if (fact.outcome === "failed") {
      playback.failed += 1;
      if (dayKey) daily[dayKey].failed += 1;
    } else if (fact.outcome === "interrupted") {
      playback.interrupted += 1;
      if (dayKey) daily[dayKey].interrupted += 1;
    } else if (fact.outcome === "playing") {
      const deviceKey = fact.device_id || fact.admin_device_pk || fact.screen_id;
      if (deviceKey) active.add(String(deviceKey));
    }

    const seconds =
      Number(fact.duration_sec) >= 0
        ? Number(fact.duration_sec)
        : durationSec(fact.started_at, fact.ended_at) || 0;
    if (fact.outcome === "completed" || fact.outcome === "failed") {
      playback.runningHours += seconds / 3600;
    }
  }

  playback.runningHours =
    Math.round(playback.runningHours * 1000) / 1000;
  playback.activeDevices = active.size;

  return { playback, daily };
}

function createPlaybackAggregation({ supabase, now = () => Date.now() }) {
  async function loadAssignments() {
    const { data, error } = await supabase
      .from("campaign_device_assignments")
      .select(
        "id, campaign_id, queue_item_id, admin_device_pk, device_id, vehicle_no, cms_vehicle_id, screen_id, status"
      )
      .not("queue_item_id", "is", null);
    return unwrap({ data, error }, "Playback assignment lookup failed") || [];
  }

  async function loadQueue(ids) {
    if (!ids.length) return [];
    const { data, error } = await supabase
      .from("cms_ad_queue")
      .select(
        "id, status, started_at, ended_at, duration_sec, external_ad_id, screen_id, vehicle_id"
      )
      .in("id", ids);
    return unwrap({ data, error }, "Playback queue lookup failed") || [];
  }

  async function loadHistory(ids) {
    if (!ids.length) return [];
    const { data, error } = await supabase
      .from("cms_playback_history")
      .select("id, queue_item_id, started_at, ended_at, outcome")
      .in("queue_item_id", ids);
    return unwrap({ data, error }, "Playback history lookup failed") || [];
  }

  function buildFact(assignment, queueItem, history, clock) {
    if (!queueItem?.started_at) return null;

    const outcome = resolveOutcome({ queueItem, history, now: clock });
    if (!outcome) return null;

    const startedAt = queueItem.started_at;
    const endedAt =
      queueItem.ended_at ||
      history?.ended_at ||
      (outcome === "playing" ? null : null);
    const seconds = durationSec(startedAt, endedAt);

    return {
      queue_item_id: queueItem.id,
      campaign_id: assignment.campaign_id || queueItem.external_ad_id,
      assignment_id: assignment.id || null,
      admin_device_pk: assignment.admin_device_pk || null,
      device_id: assignment.device_id || null,
      vehicle_no: assignment.vehicle_no || null,
      cms_vehicle_id: assignment.cms_vehicle_id || queueItem.vehicle_id || null,
      screen_id: assignment.screen_id || queueItem.screen_id || null,
      history_id: history?.id || null,
      started_at: startedAt,
      ended_at: endedAt,
      duration_sec: seconds,
      outcome,
      source: history ? "cms_history" : "cms_queue",
      synced_at: new Date(clock).toISOString()
    };
  }

  async function upsertFacts(facts) {
    if (!facts.length) return 0;
    const { error } = await supabase
      .from("campaign_playback_facts")
      .upsert(facts, { onConflict: "queue_item_id" });
    if (error) {
      throw new Error(`Playback fact upsert failed: ${error.message}`);
    }
    return facts.length;
  }

  async function syncFacts() {
    const clock = now();
    const assignments = await loadAssignments();
    const queueIds = [
      ...new Set(
        assignments.map(row => row.queue_item_id).filter(Boolean).map(String)
      )
    ];
    const [queueItems, historyRows] = await Promise.all([
      loadQueue(queueIds),
      loadHistory(queueIds)
    ]);

    const queueById = new Map(
      (queueItems || []).map(item => [String(item.id), item])
    );
    const historyByQueue = new Map();
    for (const row of historyRows || []) {
      if (!row.queue_item_id) continue;
      const key = String(row.queue_item_id);
      const prev = historyByQueue.get(key);
      if (!prev || Date.parse(row.ended_at || 0) >= Date.parse(prev.ended_at || 0)) {
        historyByQueue.set(key, row);
      }
    }

    const facts = [];
    for (const assignment of assignments) {
      const queueItem = queueById.get(String(assignment.queue_item_id));
      if (!queueItem) continue;
      const history = historyByQueue.get(String(queueItem.id)) || null;
      const fact = buildFact(assignment, queueItem, history, clock);
      if (fact?.campaign_id) facts.push(fact);
    }

    const written = await upsertFacts(facts);
    return { scanned: assignments.length, written, facts };
  }

  async function loadFactsForCampaigns(campaignIds) {
    if (!campaignIds?.length) {
      const { data, error } = await supabase
        .from("campaign_playback_facts")
        .select("*");
      return unwrap({ data, error }, "Playback facts lookup failed") || [];
    }
    const { data, error } = await supabase
      .from("campaign_playback_facts")
      .select("*")
      .in("campaign_id", campaignIds);
    return unwrap({ data, error }, "Playback facts lookup failed") || [];
  }

  async function materializeCampaigns(campaignIds) {
    let ids = campaignIds;
    if (!ids?.length) {
      const facts = await loadFactsForCampaigns();
      ids = [...new Set(facts.map(f => f.campaign_id).filter(Boolean))];
      if (!ids.length) {
        return { campaigns: 0, playback: emptyPlayback() };
      }
      const grouped = new Map();
      for (const fact of facts) {
        const list = grouped.get(fact.campaign_id) || [];
        list.push(fact);
        grouped.set(fact.campaign_id, list);
      }
      let updated = 0;
      const platform = emptyPlayback();
      for (const [campaignId, list] of grouped) {
        const { playback, daily } = summarizeFacts(list);
        const { error } = await supabase
          .from("campaigns")
          .update({ playback, daily })
          .eq("id", campaignId);
        if (error) {
          throw new Error(
            `Campaign playback materialize failed: ${error.message}`
          );
        }
        updated += 1;
        platform.starts += playback.starts;
        platform.completed += playback.completed;
        platform.interrupted += playback.interrupted;
        platform.failed += playback.failed;
        platform.runningHours += playback.runningHours;
        platform.activeDevices += playback.activeDevices;
      }
      platform.runningHours =
        Math.round(platform.runningHours * 1000) / 1000;
      return { campaigns: updated, playback: platform };
    }

    const facts = await loadFactsForCampaigns(ids);
    const grouped = new Map(ids.map(id => [String(id), []]));
    for (const fact of facts) {
      const key = String(fact.campaign_id);
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(fact);
    }

    let updated = 0;
    const platform = emptyPlayback();
    for (const [campaignId, list] of grouped) {
      const { playback, daily } = summarizeFacts(list);
      const { error } = await supabase
        .from("campaigns")
        .update({ playback, daily })
        .eq("id", campaignId);
      if (error) {
        throw new Error(
          `Campaign playback materialize failed: ${error.message}`
        );
      }
      updated += 1;
      platform.starts += playback.starts;
      platform.completed += playback.completed;
      platform.interrupted += playback.interrupted;
      platform.failed += playback.failed;
      platform.runningHours += playback.runningHours;
      platform.activeDevices += playback.activeDevices;
    }
    platform.runningHours =
      Math.round(platform.runningHours * 1000) / 1000;
    return { campaigns: updated, playback: platform };
  }

  async function run() {
    const sync = await syncFacts();
    const materialize = await materializeCampaigns();
    return {
      scannedAssignments: sync.scanned,
      upsertedFacts: sync.written,
      campaignsUpdated: materialize.campaigns,
      totals: materialize.playback,
      note: "Verified device playback only. Not audience impressions or estimated reach."
    };
  }

  async function platformReport() {
    const facts = await loadFactsForCampaigns();
    const { playback, daily } = summarizeFacts(facts);
    const byCampaign = new Map();
    for (const fact of facts) {
      const list = byCampaign.get(fact.campaign_id) || [];
      list.push(fact);
      byCampaign.set(fact.campaign_id, list);
    }
    const campaigns = [];
    for (const [campaignId, list] of byCampaign) {
      campaigns.push({
        id: campaignId,
        ...summarizeFacts(list).playback,
        devices: new Set(
          list.map(f => f.device_id || f.screen_id).filter(Boolean)
        ).size
      });
    }
    return {
      verifiedPlayback: playback,
      daily,
      campaigns,
      note: "Verified device playback only. Not audience impressions or estimated reach."
    };
  }

  return {
    syncFacts,
    materializeCampaigns,
    run,
    platformReport,
    summarizeFacts,
    resolveOutcome,
    buildFact
  };
}

module.exports = {
  createPlaybackAggregation,
  summarizeFacts,
  resolveOutcome,
  durationSec,
  istDate,
  emptyPlayback,
  PLAY_STALE_GRACE_MS
};
