"use strict";

const {
  createLifecycleSync,
  lifecyclePhase,
  STATUSES
} = require("./campaign-lifecycle");
const { isLifecycleCampaignEligible } = require("./device-identity");

const RETRY_BASE_MS = 30 * 1000;
const RETRY_MAX_MS = 60 * 60 * 1000;

function failure(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function unwrap(result, context) {
  if (result.error) {
    const error = new Error(`${context}: ${result.error.message}`);
    error.cause = result.error;
    throw error;
  }
  return result.data;
}

function normalized(value) {
  return String(value || "").trim().toLocaleLowerCase("en");
}

function normalizedAutoNumber(value) {
  return String(value || "").replace(/[^a-z0-9]/gi, "").toUpperCase();
}

function requestedAutoNumbers(value, count) {
  if (value == null || (Array.isArray(value) && value.length === 0)) return null;
  if (!Array.isArray(value)) {
    throw failure(400, "Auto Numbers must be provided as a list.");
  }
  const numbers = value.map(normalizedAutoNumber);
  if (numbers.some(number => !number)) {
    throw failure(400, "Enter a valid Auto Number for every selected vehicle.");
  }
  if (new Set(numbers).size !== numbers.length) {
    throw failure(400, "Each selected Auto Number must be unique.");
  }
  if (numbers.length !== count) {
    throw failure(400, `Select exactly ${count} Auto Number(s) for this campaign.`);
  }
  return numbers;
}

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value || "") &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

function validTime(value) {
  const match = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value || "");
  return !!match &&
    Number(match[1]) < 24 &&
    Number(match[2]) < 60 &&
    Number(match[3] || 0) < 60;
}

function timeOfDay(value) {
  return value.slice(0, 5);
}

function addDate(value, days) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function reservationEndDate(campaign) {
  return timeOfDay(campaign.end_time) < timeOfDay(campaign.start_time)
    ? addDate(campaign.end_date, 1)
    : campaign.end_date;
}

function scheduleExpiresAt(campaign) {
  const [year, month, day] = reservationEndDate(campaign).split("-").map(Number);
  const [hour, minute, second = 0] = campaign.end_time.split(":").map(Number);
  const utc = Date.UTC(year, month - 1, day, hour, minute, second) - 330 * 60_000;
  return new Date(utc).toISOString();
}

function istNowParts(date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    })
      .formatToParts(date)
      .filter(part => part.type !== "literal")
      .map(part => [part.type, part.value])
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`
  };
}

/** Campaign ended by schedule (or already Completed) — not a manual cancel. */
function isNaturalCampaignEnd(campaign, state) {
  return (
    campaign.status === "Completed" ||
    campaign.status === "Expired" ||
    state === "expired"
  );
}

/** Hard stop that should mark assignments cancelled (not completed). */
function isForcedCampaignStop(campaign) {
  return ["Rejected", "Failed", "Cancelled", "Canceled"].includes(
    campaign.status
  );
}

/**
 * Close an open assignment after stopping CMS delivery.
 * Natural schedule end → completed; reject/fail/cancel → cancelled.
 */
function assignmentClosePatch(assignment, { outcome, note }) {
  const now = new Date().toISOString();
  const patch = {
    status: outcome,
    next_retry_at: null,
    updated_at: now
  };
  if (outcome === "completed") {
    patch.completed_at = assignment.completed_at || now;
    patch.last_error = null;
  } else {
    patch.last_error = note || null;
  }
  return patch;
}

/** Prior bug: natural end wrote status=cancelled + "Campaign is Completed." */
function isMislabeledNaturalEnd(assignment) {
  if (!assignment || assignment.status !== "cancelled") return false;
  const err = String(assignment.last_error || "");
  return (
    /^Campaign is Completed\.?$/i.test(err) ||
    err === "expired" ||
    /^Campaign ended/i.test(err)
  );
}

function scheduleState(campaign, now = new Date()) {
  if (!["Scheduled", "Approved", "Active"].includes(campaign.status)) {
    return "inactive";
  }
  if (!campaign.media || typeof campaign.media.url !== "string" ||
      !/^https?:\/\//i.test(campaign.media.url)) {
    return "missing_creative";
  }
  if (
    !Number.isInteger(Number(campaign.ad_duration)) ||
    Number(campaign.ad_duration) < 5 ||
    Number(campaign.ad_duration) > 60
  ) {
    return "invalid_duration";
  }
  if (
    !validDate(campaign.start_date) ||
    !validDate(campaign.end_date) ||
    campaign.end_date < campaign.start_date ||
    !validTime(campaign.start_time) ||
    !validTime(campaign.end_time)
  ) {
    return "invalid_schedule";
  }
  const current = istNowParts(now);
  const startTime = timeOfDay(campaign.start_time);
  const endTime = timeOfDay(campaign.end_time);
  const overnight = endTime < startTime;
  const finalDate = overnight ? addDate(campaign.end_date, 1) : campaign.end_date;
  if (current.date < campaign.start_date) return "not_started";
  if (current.date > finalDate) return "expired";
  if (current.date === campaign.start_date && current.time < startTime) {
    return "outside_hours";
  }
  if (current.date === finalDate && current.time > endTime) {
    return "expired";
  }
  const withinHours = overnight
    ? current.time >= startTime || current.time <= endTime
    : current.time >= startTime && current.time <= endTime;
  if (!withinHours) {
    return "outside_hours";
  }
  return "active";
}

function createCampaignDelivery({
  supabase,
  decideCampaign,
  fetchImpl = global.fetch,
  env = process.env,
  playbackAggregation = null
}) {
  const playback =
    playbackAggregation ||
    require("./playback-aggregation").createPlaybackAggregation({ supabase });
  const lifecycle = createLifecycleSync({ supabase, scheduleState });
  async function getCampaign(id) {
    const { data, error } = await supabase
      .from("campaigns")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error) throw new Error(`Campaign lookup failed: ${error.message}`);
    if (!data) throw failure(404, "Campaign not found.");
    return data;
  }

  async function resolveTargets(campaign, selectedAutoNumbers) {
    const [{ data: location, error: locationError }, vehicleResult, linkResult,
      cmsVehicleResult, screenResult, operatorResult, screenAssignmentResult,
      deviceResult, conflictResult] = await Promise.all([
      supabase.from("locations").select("id, name").eq("id", campaign.location).maybeSingle(),
      supabase.from("admin_vehicles").select("id, payload"),
      supabase.from("vehicle_cms_link").select("*").eq("status", "Active"),
      supabase.from("cms_vehicles").select("id, auto_number, status").eq("status", "active"),
      supabase.from("cms_screens").select("id, vehicle_id, is_active").eq("is_active", true),
      supabase.from("cms_operators").select("id, vehicle_id, is_active").eq("is_active", true),
      supabase.from("cms_screen_assignments").select("operator_id, screen_id"),
      supabase.from("admin_dm_devices")
        .select("id, device_id, vehicle_no, vehicle_id, lifecycle_status, activated_at")
        .in("lifecycle_status", ["active", "activated"]),
      supabase.from("campaign_target_vehicles")
        .select("cms_vehicle_id, campaign_id")
        .eq("status", "reserved")
        .lte("start_date", reservationEndDate(campaign))
        .gte("end_date", campaign.start_date)
    ]);

    if (locationError) throw new Error(`Campaign location lookup failed: ${locationError.message}`);
    if (!location) throw failure(409, "Campaign target location no longer exists.");
    const vehicles = unwrap(vehicleResult, "Admin vehicle lookup failed");
    const links = unwrap(linkResult, "Vehicle/CMS mapping lookup failed");
    const cmsVehicles = unwrap(cmsVehicleResult, "CMS vehicle lookup failed");
    const screens = unwrap(screenResult, "CMS screen lookup failed");
    const operators = unwrap(operatorResult, "CMS operator lookup failed");
    const screenAssignments = unwrap(screenAssignmentResult, "CMS screen assignment lookup failed");
    const devices = unwrap(deviceResult, "Registered display lookup failed");
    const conflicts = unwrap(conflictResult, "Campaign inventory lookup failed");

    const occupied = new Set(
      conflicts
        .filter(row => row.campaign_id !== campaign.id)
        .map(row => String(row.cms_vehicle_id))
    );
    const cmsVehicleById = new Map(cmsVehicles.map(row => [String(row.id), row]));
    const screensByVehicle = new Map();
    screens.forEach(screen => {
      const key = String(screen.vehicle_id);
      if (!screensByVehicle.has(key)) screensByVehicle.set(key, []);
      screensByVehicle.get(key).push(screen);
    });
    const operatorsByVehicle = new Map();
    operators.forEach(operator => {
      const key = String(operator.vehicle_id);
      if (!operatorsByVehicle.has(key)) operatorsByVehicle.set(key, new Set());
      operatorsByVehicle.get(key).add(String(operator.id));
    });
    const linksByAdminVehicle = new Map();
    links.forEach(link => {
      const key = String(link.admin_vehicle_id);
      if (!linksByAdminVehicle.has(key)) linksByAdminVehicle.set(key, []);
      linksByAdminVehicle.get(key).push(link);
    });
    const adminVehicleById = new Map(
      vehicles.map(row => [String(row.id), row.payload || {}])
    );
    const wantedLocation = normalized(location.name);
    const eligible = [];

    for (const device of devices) {
      // Lifecycle gate: only active/activated DM devices get new allocations.
      // Offline heartbeat does not block reservation (autos are often offline
      // until the trip starts); suspended/maintenance/revoked never allocate.
      if (!isLifecycleCampaignEligible(device.lifecycle_status)) continue;

      const adminVehicleId = String(device.vehicle_id || "");
      const adminVehicle = adminVehicleById.get(adminVehicleId);
      if (!adminVehicle || normalized(adminVehicle.status) !== "active") continue;
      if (
        normalized(adminVehicle.area) !== wantedLocation &&
        normalized(adminVehicle.area) !== normalized(campaign.location)
      ) continue;

      const link = (linksByAdminVehicle.get(adminVehicleId) || []).find(item =>
        item.admin_device_id &&
        [String(device.device_id), String(device.id)].includes(String(item.admin_device_id))
      );
      if (!link || !link.cms_vehicle_id || !link.cms_screen_id) continue;

      const cmsVehicle = cmsVehicleById.get(String(link.cms_vehicle_id));
      const mappedScreens = screensByVehicle.get(String(link.cms_vehicle_id)) || [];
      const screen = mappedScreens.find(item =>
        String(item.id) === String(link.cms_screen_id)
      );
      if (!cmsVehicle || !screen || occupied.has(String(cmsVehicle.id))) continue;
      const activeOperators = operatorsByVehicle.get(String(cmsVehicle.id)) || new Set();
      if (!screenAssignments.some(item =>
        String(item.screen_id) === String(screen.id) &&
        activeOperators.has(String(item.operator_id))
      )) continue;
      if (device.vehicle_no && String(device.vehicle_no) !== String(adminVehicle.no)) continue;

      eligible.push({
        adminVehicleId,
        vehicleNo: String(adminVehicle.no || cmsVehicle.auto_number || ""),
        devicePk: String(device.id),
        deviceId: String(device.device_id),
        cmsVehicleId: String(cmsVehicle.id),
        screenId: String(screen.id)
      });
    }

    eligible.sort((a, b) => a.vehicleNo.localeCompare(b.vehicleNo));
    const requested = Number(campaign.autos_booked);
    if (!Number.isInteger(requested) || requested < 1) {
      throw failure(409, "Campaign has an invalid requested vehicle count.");
    }
    if (selectedAutoNumbers) {
      const eligibleByNumber = new Map(
        eligible.map(target => [normalizedAutoNumber(target.vehicleNo), target])
      );
      const selected = selectedAutoNumbers.map(number => eligibleByNumber.get(number));
      const unavailable = selectedAutoNumbers.filter((number, index) => !selected[index]);
      if (unavailable.length) {
        throw failure(
          409,
          `Selected Auto Number(s) are not eligible or available for this campaign location: ${unavailable.join(", ")}.`
        );
      }
      return selected;
    }
    if (eligible.length < requested) {
      throw failure(
        409,
        `Campaign requests ${requested} vehicles, but only ${eligible.length} eligible, available mapped vehicles were found in ${location.name}.`
      );
    }
    return eligible.slice(0, requested);
  }

  async function ensureTargets(campaign, selectedAutoNumbers) {
    const { data: existing, error: existingError } = await supabase
      .from("campaign_target_vehicles")
      .select("*")
      .eq("campaign_id", campaign.id)
      .eq("status", "reserved");
    if (existingError) throw new Error(`Campaign target lookup failed: ${existingError.message}`);
    if (existing && existing.length) {
      if (selectedAutoNumbers) {
        const existingNumbers = new Set(
          existing.map(target => normalizedAutoNumber(target.vehicle_no))
        );
        if (
          existingNumbers.size !== selectedAutoNumbers.length ||
          selectedAutoNumbers.some(number => !existingNumbers.has(number))
        ) {
          throw failure(409, "This campaign already has different vehicle targets.");
        }
      }
      return existing;
    }

    const selected = await resolveTargets(campaign, selectedAutoNumbers);
    const rows = selected.map(target => ({
      campaign_id: campaign.id,
      admin_vehicle_id: target.adminVehicleId,
      vehicle_no: target.vehicleNo,
      admin_device_pk: target.devicePk,
      device_id: target.deviceId,
      cms_vehicle_id: target.cmsVehicleId,
      screen_id: target.screenId,
      start_date: campaign.start_date,
      end_date: reservationEndDate(campaign),
      start_time: campaign.start_time,
      end_time: campaign.end_time,
      status: "reserved"
    }));

    const { error } = await supabase
      .from("campaign_target_vehicles")
      .insert(rows);
    if (error) {
      if (error.code === "23P01" || error.code === "23505") {
        throw failure(409, "One or more vehicles were assigned to another overlapping campaign. Refresh and retry approval.");
      }
      throw new Error(`Campaign target creation failed: ${error.message}`);
    }

    const { data, error: readError } = await supabase
      .from("campaign_target_vehicles")
      .select("*")
      .eq("campaign_id", campaign.id)
      .eq("status", "reserved");
    if (readError) throw new Error(`Campaign target read failed: ${readError.message}`);
    return data || [];
  }

  async function ensureAssignments(campaign, targets) {
    if (!targets.length) return [];
    const rows = targets.map(target => ({
      campaign_id: campaign.id,
      target_vehicle_id: target.id,
      admin_device_pk: target.admin_device_pk,
      device_id: target.device_id,
      vehicle_no: target.vehicle_no,
      cms_vehicle_id: target.cms_vehicle_id,
      screen_id: target.screen_id,
      status: "pending",
      next_retry_at: new Date().toISOString()
    }));
    const { error } = await supabase
      .from("campaign_device_assignments")
      .upsert(rows, { onConflict: "campaign_id,screen_id", ignoreDuplicates: true });
    if (error) throw new Error(`Campaign assignment creation failed: ${error.message}`);
    const { data, error: readError } = await supabase
      .from("campaign_device_assignments")
      .select("*")
      .eq("campaign_id", campaign.id);
    if (readError) throw new Error(`Campaign assignment read failed: ${readError.message}`);
    return data || [];
  }

  async function requestCmsQueue(campaign, assignment) {
    if (!env.CMS_QUEUE_API_URL || !env.CMS_INTERNAL_KEY) {
      throw new Error("Campaign delivery is not configured: set CMS_QUEUE_API_URL and CMS_INTERNAL_KEY on the Admin server.");
    }
    const base = env.CMS_QUEUE_API_URL.replace(/\/+$/, "");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    let response;
    try {
      response = await fetchImpl(`${base}/queue/assign`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-cms-internal-key": env.CMS_INTERNAL_KEY
        },
        body: JSON.stringify({
          screenId: assignment.screen_id,
          vehicleId: assignment.cms_vehicle_id,
          ads: [{
            title: campaign.name,
            advertiser: assignment.advertiser_name || campaign.advertiser_name || "",
            durationSec: Number(campaign.ad_duration),
            externalAdId: String(campaign.id),
            mediaUrl: campaign.media.url,
            expiresAt: scheduleExpiresAt(campaign)
          }]
        }),
        signal: controller.signal
      });
    } finally {
      clearTimeout(timeout);
    }
    const raw = await response.text();
    let payload;
    try {
      payload = raw ? JSON.parse(raw) : {};
    } catch {
      throw new Error(`CMS queue returned invalid JSON (HTTP ${response.status}).`);
    }
    if (!response.ok) {
      throw new Error(`CMS queue rejected assignment (HTTP ${response.status}): ${payload.message || payload.error || "request failed"}`);
    }
    const queueItem = (payload.enqueued || []).find(item =>
      item.externalAdId === String(campaign.id)
    );
    if (!queueItem || !queueItem.id) {
      throw new Error("CMS accepted the request without returning the campaign queue item.");
    }
    return queueItem;
  }

  async function cancelCmsQueue(assignment) {
    if (!env.CMS_QUEUE_API_URL || !env.CMS_INTERNAL_KEY) {
      throw new Error("Campaign delivery is not configured: set CMS_QUEUE_API_URL and CMS_INTERNAL_KEY on the Admin server.");
    }
    const base = env.CMS_QUEUE_API_URL.replace(/\/+$/, "");
    const response = await fetchImpl(`${base}/queue/cancel`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-cms-internal-key": env.CMS_INTERNAL_KEY
      },
      body: JSON.stringify({
        screenId: assignment.screen_id,
        vehicleId: assignment.cms_vehicle_id,
        queueItemId: assignment.queue_item_id
      })
    });
    const raw = await response.text();
    let payload;
    try {
      payload = raw ? JSON.parse(raw) : {};
    } catch {
      throw new Error(`CMS queue returned invalid cancellation JSON (HTTP ${response.status}).`);
    }
    if (!response.ok) {
      throw new Error(`CMS queue cancellation failed (HTTP ${response.status}): ${payload.message || payload.error || "request failed"}`);
    }
    return payload;
  }

  async function dispatch(campaign, assignment) {
    const now = new Date();
    if (scheduleState(campaign, now) !== "active") return;
    if (assignment.queue_item_id) return;
    if (assignment.status === "failed" && assignment.attempt_count >= 8) return;
    if (assignment.next_retry_at && Date.parse(assignment.next_retry_at) > now.getTime()) return;

    const attemptNo = Number(assignment.attempt_count || 0) + 1;
    const attemptId = `${assignment.id}-${attemptNo}`;
    const startedAt = now.toISOString();
    const attemptRow = {
      id: attemptId,
      assignment_id: assignment.id,
      attempt_no: attemptNo,
      status: "started",
      requested_at: startedAt
    };
    const { error: attemptCountError } = await supabase
      .from("campaign_device_assignments")
      .update({ attempt_count: attemptNo, updated_at: startedAt })
      .eq("id", assignment.id);
    if (attemptCountError) throw new Error(`Delivery attempt count could not be saved: ${attemptCountError.message}`);
    const { error: attemptError } = await supabase
      .from("campaign_delivery_attempts")
      .insert(attemptRow);
    if (attemptError) throw new Error(`Delivery attempt could not be recorded: ${attemptError.message}`);

    let queueItem = null;
    let failureReason = null;
    try {
      queueItem = await requestCmsQueue(campaign, {
        ...assignment,
        advertiser_name: campaign.advertiser_name
      });
    } catch (error) {
      failureReason = error.message || String(error);
    }

    if (failureReason) {
      const retryDelay = Math.min(RETRY_BASE_MS * (2 ** (attemptNo - 1)), RETRY_MAX_MS);
      const nextRetryAt = new Date(Date.now() + retryDelay).toISOString();
      const { error: updateError } = await supabase
        .from("campaign_delivery_attempts")
        .update({
          status: "failed",
          completed_at: new Date().toISOString(),
          error: failureReason.slice(0, 1000)
        })
        .eq("id", attemptId);
      if (updateError) throw new Error(`Failed delivery attempt could not be updated: ${updateError.message}`);
      const { error: assignmentError } = await supabase
        .from("campaign_device_assignments")
        .update({
          status: "failed",
          last_error: failureReason.slice(0, 1000),
          next_retry_at: attemptNo >= 8 ? null : nextRetryAt,
          updated_at: new Date().toISOString()
        })
        .eq("id", assignment.id);
      if (assignmentError) throw new Error(`Failed assignment could not be updated: ${assignmentError.message}`);
      return false;
    }

    const { error: attemptUpdateError } = await supabase
      .from("campaign_delivery_attempts")
      .update({
        status: "accepted",
        completed_at: new Date().toISOString(),
        response: { queueItemId: queueItem.id }
      })
      .eq("id", attemptId);
    if (attemptUpdateError) throw new Error(`Accepted delivery attempt could not be updated: ${attemptUpdateError.message}`);
    const { error: assignmentUpdateError } = await supabase
      .from("campaign_device_assignments")
      .update({
        status: "queued",
        queue_item_id: queueItem.id,
        last_error: null,
        next_retry_at: null,
        queued_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      })
      .eq("id", assignment.id);
    if (assignmentUpdateError) throw new Error(`Queued campaign assignment could not be updated: ${assignmentUpdateError.message}`);
    return true;
  }

  async function reconcileQueue() {
    const { data: assignments, error } = await supabase
      .from("campaign_device_assignments")
      .select("id, queue_item_id, status, delivered_at, completed_at")
      .not("queue_item_id", "is", null)
      .in("status", ["queued", "delivered"]);
    if (error) throw new Error(`Campaign queue reconciliation failed: ${error.message}`);
    const rows = assignments || [];
    if (!rows.length) return;

    const queueIds = [...new Set(rows.map(row => row.queue_item_id).filter(Boolean))];
    const { data: queueItems, error: queueError } = await supabase
      .from("cms_ad_queue")
      .select("id, status, started_at, ended_at")
      .in("id", queueIds);
    if (queueError) throw new Error(`CMS playback status lookup failed: ${queueError.message}`);
    const queueById = new Map((queueItems || []).map(item => [String(item.id), item]));

    for (const assignment of rows) {
      const item = queueById.get(String(assignment.queue_item_id));
      if (!item) continue;
      const state = String(item.status).toUpperCase();
      let updates = null;
      if (state === "PLAYING" && item.started_at && assignment.status !== "delivered") {
        updates = {
          status: "delivered",
          delivered_at: item.started_at || new Date().toISOString(),
          updated_at: new Date().toISOString()
        };
      } else if (state === "COMPLETED") {
        updates = {
          status: "completed",
          delivered_at: assignment.delivered_at || item.started_at || item.ended_at,
          completed_at: item.ended_at || new Date().toISOString(),
          updated_at: new Date().toISOString()
        };
      } else if (state === "FAILED" || state === "CANCELLED") {
        updates = {
          status: state.toLowerCase(),
          last_error: state === "FAILED" ? "CMS playback failed." : "CMS queue item was cancelled.",
          updated_at: new Date().toISOString()
        };
      }
      if (updates) {
        const { error: updateError } = await supabase
          .from("campaign_device_assignments")
          .update(updates)
          .eq("id", assignment.id);
        if (updateError) throw new Error(`Campaign playback status update failed: ${updateError.message}`);
      }
    }
  }

  const LOCK_MS = 4 * 60 * 1000;

  async function claimSchedulerLock() {
    const now = new Date();
    const lockedUntil = new Date(now.getTime() + LOCK_MS).toISOString();
    try {
      const { data: active, error: activeError } = await supabase
        .from("campaign_delivery_runs")
        .select("id, locked_until, status")
        .eq("status", "running")
        .gt("locked_until", now.toISOString())
        .order("started_at", { ascending: false })
        .limit(1);
      if (activeError) {
        if (/campaign_delivery_runs|does not exist|schema cache/i.test(activeError.message)) {
          return { id: null, skipped: false, lockUnavailable: true };
        }
        throw new Error(`Scheduler lock lookup failed: ${activeError.message}`);
      }
      if ((active || []).length) {
        return { id: active[0].id, skipped: true };
      }
      const { data: inserted, error: insertError } = await supabase
        .from("campaign_delivery_runs")
        .insert({
          status: "running",
          started_at: now.toISOString(),
          locked_until: lockedUntil
        })
        .select("id, started_at")
        .maybeSingle();
      if (insertError) {
        if (/campaign_delivery_runs|does not exist|schema cache/i.test(insertError.message)) {
          return { id: null, skipped: false, lockUnavailable: true };
        }
        throw new Error(`Scheduler lock claim failed: ${insertError.message}`);
      }
      return { id: inserted?.id || null, skipped: false, startedAt: inserted?.started_at || now.toISOString() };
    } catch (error) {
      if (/campaign_delivery_runs|does not exist|schema cache/i.test(error.message)) {
        return { id: null, skipped: false, lockUnavailable: true };
      }
      throw error;
    }
  }

  async function finishSchedulerLock(runId, status, summary, errorMessage) {
    if (!runId) return;
    await supabase
      .from("campaign_delivery_runs")
      .update({
        status,
        completed_at: new Date().toISOString(),
        locked_until: new Date().toISOString(),
        summary,
        error: errorMessage ? String(errorMessage).slice(0, 1000) : null
      })
      .eq("id", runId);
  }

  async function runDue() {
    const startedAt = new Date().toISOString();
    const errors = [];
    const lock = await claimSchedulerLock();
    if (lock.skipped) {
      return {
        executionId: lock.id,
        startedAt,
        completedAt: new Date().toISOString(),
        status: "skipped",
        campaignsChecked: 0,
        campaignsActivated: 0,
        campaignsExpired: 0,
        assignmentsProcessed: 0,
        successfulAssignments: 0,
        failedAssignments: 0,
        retryAttempts: 0,
        playbackRecordsReconciled: 0,
        errors: ["Another campaign-delivery run is already in progress."]
      };
    }

    const executionId = lock.id || `local-${Date.now()}`;
    let playbackSync = null;
    let lifecycleSync = { activated: 0, completed: 0 };
    let accepted = 0;
    let failedAssignments = 0;
    let retryAttempts = 0;
    let assignmentsProcessed = 0;
    let campaignsChecked = 0;
    let expiredCampaigns = 0;

    try {
      try {
        await reconcileQueue();
      } catch (error) {
        errors.push(`reconcileQueue: ${error.message}`);
      }

      // Backward-compatible heal: natural end used to write cancelled + "Campaign is Completed."
      try {
        const { data: mislabeled } = await supabase
          .from("campaign_device_assignments")
          .select("id, status, last_error, completed_at")
          .eq("status", "cancelled")
          .in("last_error", [
            "Campaign is Completed.",
            "Campaign is Completed",
            "expired"
          ]);
        for (const row of mislabeled || []) {
          if (!isMislabeledNaturalEnd(row)) continue;
          const now = new Date().toISOString();
          await supabase
            .from("campaign_device_assignments")
            .update({
              status: "completed",
              last_error: null,
              completed_at: row.completed_at || now,
              next_retry_at: null,
              updated_at: now
            })
            .eq("id", row.id);
        }
      } catch (error) {
        errors.push(`healNaturalEnd: ${error.message}`);
      }

      try {
        playbackSync = await playback.run();
      } catch (error) {
        playbackSync = {
          error: error.message,
          note: "Verified playback aggregation skipped."
        };
        errors.push(`playback: ${error.message}`);
      }

      const { data: campaigns, error: campaignError } = await supabase
        .from("campaigns")
        .select("*")
        .in("status", [
          "Scheduled",
          "Approved",
          "Active",
          "Paused",
          "Rejected",
          "Cancelled",
          "Canceled",
          "Expired",
          "Completed",
          "Failed"
        ]);
      if (campaignError) throw new Error(`Campaign dispatch lookup failed: ${campaignError.message}`);
      campaignsChecked = (campaigns || []).length;

      const ownerIds = [...new Set((campaigns || []).map(campaign => campaign.owner_id).filter(Boolean))];
      let owners = [];
      if (ownerIds.length) {
        const { data, error } = await supabase
          .from("users")
          .select("id, name, company")
          .in("id", ownerIds);
        if (error) throw new Error(`Campaign advertiser lookup failed: ${error.message}`);
        owners = data || [];
      }
      const ownerById = new Map(owners.map(owner => [String(owner.id), owner]));
      const campaignById = new Map((campaigns || []).map(campaign => {
        const owner = ownerById.get(String(campaign.owner_id)) || {};
        return [String(campaign.id), {
          ...campaign,
          advertiser_name: owner.company || owner.name || ""
        }];
      }));

      const { data: assignments, error: assignmentError } = await supabase
        .from("campaign_device_assignments")
        .select("*")
        .in("status", ["pending", "failed", "queued", "delivered"]);
      if (assignmentError) throw new Error(`Pending assignment lookup failed: ${assignmentError.message}`);
      assignmentsProcessed = (assignments || []).length;

      const assignmentsByCampaign = new Map();
      (assignments || []).forEach(assignment => {
        const key = String(assignment.campaign_id);
        if (!assignmentsByCampaign.has(key)) assignmentsByCampaign.set(key, []);
        assignmentsByCampaign.get(key).push(assignment);
      });

      try {
        lifecycleSync = await lifecycle.syncFromSchedule(
          [...campaignById.values()],
          assignmentsByCampaign
        );
      } catch (error) {
        lifecycleSync = { error: error.message };
        errors.push(`lifecycle: ${error.message}`);
      }

      for (const assignment of assignments || []) {
        try {
          const campaign = campaignById.get(String(assignment.campaign_id));
          if (!campaign) continue;

          const state = scheduleState(campaign);
          const naturalEnd = isNaturalCampaignEnd(campaign, state);
          const forcedStop = isForcedCampaignStop(campaign);
          const terminal =
            naturalEnd ||
            forcedStop ||
            ["Expired", "Completed"].includes(campaign.status) ||
            state === "expired";

          // Never deliver rejected / completed / failed / cancelled campaigns.
          if (
            ["Rejected", "Completed", "Failed", "Cancelled", "Canceled", "Expired"].includes(
              campaign.status
            ) ||
            naturalEnd
          ) {
            if (["pending", "failed", "queued", "delivered"].includes(assignment.status)) {
              if (assignment.queue_item_id && ["queued", "delivered"].includes(assignment.status)) {
                try { await cancelCmsQueue(assignment); } catch (_) { /* still close assignment */ }
              }
              const outcome = naturalEnd || campaign.status === "Completed" || campaign.status === "Expired"
                ? "completed"
                : "cancelled";
              const note =
                outcome === "cancelled"
                  ? `Campaign is ${campaign.status}.`
                  : null;
              const patch = assignmentClosePatch(assignment, { outcome, note });
              await supabase
                .from("campaign_device_assignments")
                .update(patch)
                .eq("id", assignment.id);
              assignment.status = outcome;
              if (outcome === "completed") expiredCampaigns += 1;
            }
            if (terminal) {
              const { error: targetError } = await supabase
                .from("campaign_target_vehicles")
                .update({ status: "released" })
                .eq("campaign_id", campaign.id)
                .eq("status", "reserved");
              if (targetError) throw new Error(`Campaign inventory release failed: ${targetError.message}`);
            }
            continue;
          }

          if (terminal) {
            expiredCampaigns += 1;
            if (["pending", "failed"].includes(assignment.status)) {
              const outcome = naturalEnd ? "completed" : "cancelled";
              const note = naturalEnd
                ? null
                : forcedStop
                  ? `Campaign is ${campaign.status}.`
                  : state;
              const { error } = await supabase
                .from("campaign_device_assignments")
                .update(assignmentClosePatch(assignment, { outcome, note }))
                .eq("id", assignment.id);
              if (error) throw new Error(`Expired assignment update failed: ${error.message}`);
              assignment.status = outcome;
            }
          }

          // Pause / outside hours: stop queued CMS items; keep PLAYING until CMS finishes.
          // Natural end already handled above. Paused → cancel unplayed queue as cancelled.
          if (
            state !== "active" &&
            assignment.queue_item_id &&
            ["queued", "delivered"].includes(assignment.status)
          ) {
            let queueState;
            try {
              queueState = await cancelCmsQueue(assignment);
            } catch (error) {
              const { error: updateError } = await supabase
                .from("campaign_device_assignments")
                .update({
                  last_error: `Queue cancellation pending: ${String(error.message || error).slice(0, 900)}`,
                  updated_at: new Date().toISOString()
                })
                .eq("id", assignment.id);
              if (updateError) throw new Error(`Queue cancellation error could not be recorded: ${updateError.message}`);
              continue;
            }
            if (queueState.status === "CANCELLED" || queueState.cancelledId) {
              const paused = campaign.status === "Paused";
              const outcome = naturalEnd ? "completed" : "cancelled";
              const note = naturalEnd
                ? null
                : paused
                  ? "Campaign paused — unplayed queue stopped."
                  : "Campaign is not currently active.";
              const { error: updateError } = await supabase
                .from("campaign_device_assignments")
                .update(assignmentClosePatch(assignment, { outcome, note }))
                .eq("id", assignment.id);
              if (updateError) throw new Error(`Campaign cancellation state could not be saved: ${updateError.message}`);
              assignment.status = outcome;
            }
          }

          if (terminal) {
            const { error: targetError } = await supabase
              .from("campaign_target_vehicles")
              .update({ status: "released" })
              .eq("campaign_id", campaign.id)
              .eq("status", "reserved");
            if (targetError) throw new Error(`Campaign inventory release failed: ${targetError.message}`);
            continue;
          }

          // Asia/Kolkata schedule gate — do not activate/dispatch before start.
          if (state !== "active") continue;

          if (["pending", "failed"].includes(assignment.status)) {
            if (assignment.status === "failed") retryAttempts += 1;
            if (!campaign.advertiser_name) {
              const { error } = await supabase
                .from("campaign_device_assignments")
                .update({
                  status: "failed",
                  last_error: "Campaign advertiser name is unavailable.",
                  next_retry_at: null,
                  updated_at: new Date().toISOString()
                })
                .eq("id", assignment.id);
              if (error) throw new Error(`Campaign advertiser validation failed: ${error.message}`);
              failedAssignments += 1;
              continue;
            }
            const ok = await dispatch(campaign, assignment);
            if (ok) accepted += 1;
            else failedAssignments += 1;
          }
        } catch (error) {
          failedAssignments += 1;
          errors.push(`assignment ${assignment.id}: ${error.message}`);
        }
      }

      const summary = {
        executionId,
        startedAt,
        completedAt: new Date().toISOString(),
        status: errors.length ? "completed_with_errors" : "completed",
        campaignsChecked,
        campaignsActivated: lifecycleSync.activated || 0,
        campaignsExpired: (lifecycleSync.completed || 0) + expiredCampaigns,
        assignmentsProcessed,
        successfulAssignments: accepted,
        failedAssignments,
        retryAttempts,
        playbackRecordsReconciled: playbackSync?.upsertedFacts || 0,
        queueRequests: accepted,
        processed: assignmentsProcessed,
        playback: playbackSync,
        lifecycle: lifecycleSync,
        errors
      };
      await finishSchedulerLock(lock.id, "completed", summary, null);
      return summary;
    } catch (error) {
      const summary = {
        executionId,
        startedAt,
        completedAt: new Date().toISOString(),
        status: "failed",
        campaignsChecked,
        campaignsActivated: lifecycleSync.activated || 0,
        campaignsExpired: lifecycleSync.completed || 0,
        assignmentsProcessed,
        successfulAssignments: accepted,
        failedAssignments,
        retryAttempts,
        playbackRecordsReconciled: playbackSync?.upsertedFacts || 0,
        errors: [...errors, error.message]
      };
      await finishSchedulerLock(lock.id, "failed", summary, error.message);
      throw error;
    }
  }

  async function approve(campaignId, vehicleNumbers) {
    const campaign = await getCampaign(campaignId);
    if (!["Pending Approval", "Scheduled", "Approved", "Active"].includes(campaign.status)) {
      throw failure(409, "Only pending or previously approved campaigns can be assigned.");
    }
    const selectedAutoNumbers = requestedAutoNumbers(
      vehicleNumbers,
      Number(campaign.autos_booked)
    );
    if (!campaign.media || typeof campaign.media.url !== "string" ||
        !/^https?:\/\//i.test(campaign.media.url)) {
      throw failure(409, "Campaign creative is unavailable.");
    }
    const { data: advertiser, error: advertiserError } = await supabase
      .from("users")
      .select("id, name, company")
      .eq("id", campaign.owner_id)
      .maybeSingle();
    if (advertiserError) throw new Error(`Campaign advertiser lookup failed: ${advertiserError.message}`);
    if (!advertiser || !(advertiser.company || advertiser.name)) {
      throw failure(409, "Campaign advertiser name is unavailable.");
    }
    if (
      !validDate(campaign.start_date) ||
      !validDate(campaign.end_date) ||
      campaign.end_date < campaign.start_date ||
      !validTime(campaign.start_time) ||
      !validTime(campaign.end_time) ||
      !Number.isInteger(Number(campaign.ad_duration)) ||
      Number(campaign.ad_duration) < 5 ||
      Number(campaign.ad_duration) > 60
    ) {
      throw failure(409, "Campaign schedule or advertisement duration is invalid.");
    }
    if (scheduleState({ ...campaign, status: "Scheduled" }) === "expired") {
      throw failure(409, "Campaign end date or operating hours have already passed.");
    }
    const targets = await ensureTargets(campaign, selectedAutoNumbers);
    if (campaign.status === "Pending Approval") {
      await decideCampaign(campaign.id, "Scheduled");
    }
    const approvedCampaign = await getCampaign(campaign.id);
    const assignments = await ensureAssignments(approvedCampaign, targets);
    const delivery = await runDue();
    return {
      campaign: approvedCampaign,
      selectedVehicles: targets.length,
      assignments,
      delivery
    };
  }

  async function reject(campaignId, reason) {
    const clean = String(reason || "").trim();
    if (!clean) throw failure(400, "Enter a rejection reason.");
    return decideCampaign(campaignId, "Rejected", clean);
  }

  async function retry(assignmentId) {
    const { data: assignment, error } = await supabase
      .from("campaign_device_assignments")
      .select("id, queue_item_id")
      .eq("id", assignmentId)
      .maybeSingle();
    if (error) throw new Error(`Assignment lookup failed: ${error.message}`);
    if (!assignment) throw failure(404, "Campaign assignment not found.");
    if (assignment.queue_item_id) {
      throw failure(409, "This ad is already in the CMS queue; playback failures are not re-enqueued.");
    }
    const { error: updateError } = await supabase
      .from("campaign_device_assignments")
      .update({
        status: "pending",
        next_retry_at: new Date().toISOString(),
        last_error: null,
        updated_at: new Date().toISOString()
      })
      .eq("id", assignmentId);
    if (updateError) throw new Error(`Assignment retry could not be scheduled: ${updateError.message}`);
    return runDue();
  }

  async function list() {
    await runDue();
    const [{ data: campaigns, error: campaignError },
      { data: assignments, error: assignmentError },
      { data: targets, error: targetError }] = await Promise.all([
      supabase.from("campaigns").select("*").order("submitted_at", { ascending: false }),
      supabase.from("campaign_device_assignments").select("*"),
      supabase.from("campaign_target_vehicles").select("campaign_id, cms_vehicle_id")
    ]);
    if (campaignError) throw new Error(`Campaign delivery list failed: ${campaignError.message}`);
    if (assignmentError) throw new Error(`Campaign assignments could not be loaded: ${assignmentError.message}`);
    if (targetError) throw new Error(`Campaign vehicle targets could not be loaded: ${targetError.message}`);

    const ownerIds = [...new Set((campaigns || []).map(item => item.owner_id).filter(Boolean))];
    let owners = [];
    if (ownerIds.length) {
      const { data, error } = await supabase
        .from("users")
        .select("id, name, email, company")
        .in("id", ownerIds);
      if (error) throw new Error(`Campaign advertiser lookup failed: ${error.message}`);
      owners = data || [];
    }
    const ownerById = new Map(owners.map(owner => [String(owner.id), owner]));
    const assignmentsByCampaign = new Map();
    (assignments || []).forEach(assignment => {
      const key = String(assignment.campaign_id);
      if (!assignmentsByCampaign.has(key)) assignmentsByCampaign.set(key, []);
      assignmentsByCampaign.get(key).push(assignment);
    });
    const targetsByCampaign = new Map();
    (targets || []).forEach(target => {
      const key = String(target.campaign_id);
      targetsByCampaign.set(key, (targetsByCampaign.get(key) || 0) + 1);
    });

    const output = (campaigns || []).map(campaign => {
      const owner = ownerById.get(String(campaign.owner_id)) || {};
      const items = assignmentsByCampaign.get(String(campaign.id)) || [];
      const media = campaign.media || {};
      return {
        id: campaign.id,
        name: campaign.name,
        description: campaign.description || "",
        advertiser: owner.company || owner.name || "",
        advertiserEmail: owner.email || "",
        advertiserName: owner.name || "",
        company: owner.company || "",
        status: campaign.status,
        phase: lifecyclePhase(campaign, items),
        location: campaign.location,
        budget: Number(campaign.budget) || 0,
        adDuration: campaign.ad_duration,
        frequency: campaign.frequency,
        autosBooked: campaign.autos_booked,
        selectedVehicles: targetsByCampaign.get(String(campaign.id)) || 0,
        assignedDevices: items.filter(item => {
          const st = isMislabeledNaturalEnd(item) ? "completed" : item.status;
          return ["queued", "delivered", "completed"].includes(st);
        }).length,
        pendingAssignments: items.filter(item => item.status === "pending").length,
        failedAssignments: items.filter(item => ["failed"].includes(item.status)).length,
        cancelledAssignments: items.filter(item =>
          item.status === "cancelled" && !isMislabeledNaturalEnd(item)
        ).length,
        completedAssignments: items.filter(item =>
          item.status === "completed" || isMislabeledNaturalEnd(item)
        ).length,
        startDate: campaign.start_date,
        endDate: campaign.end_date,
        startTime: campaign.start_time,
        endTime: campaign.end_time,
        submittedAt: campaign.submitted_at,
        decidedAt: campaign.decided_at,
        rejectionReason: campaign.rejection_reason || "",
        media: {
          url: media.url || "",
          type: media.type || "",
          name: media.name || ""
        },
        assignments: items.map(item => {
          const healed = isMislabeledNaturalEnd(item);
          const status = healed ? "completed" : item.status;
          return {
            id: item.id,
            vehicleNo: item.vehicle_no,
            deviceId: item.device_id,
            screenId: item.screen_id,
            status,
            attemptCount: item.attempt_count || 0,
            retryable:
              !item.queue_item_id &&
              status === "failed" &&
              (item.attempt_count || 0) < 8,
            // Only surface real failures — not natural completion notes
            lastError:
              healed || status === "completed"
                ? null
                : item.last_error || null,
            completedAt: item.completed_at || null
          };
        })
      };
    });
    return {
      campaigns: output,
      authoritative: "campaigns",
      note: "Advertiser campaigns table is authoritative. admin_campaigns is legacy demo CRM only.",
      totals: {
        selectedVehicles: (targets || []).length,
        assignedDevices: (assignments || []).filter(item =>
          ["queued", "delivered", "completed"].includes(item.status)
        ).length,
        pendingAssignments: (assignments || []).filter(item =>
          item.status === "pending"
        ).length,
        failedAssignments: (assignments || []).filter(item => item.status === "failed").length,
        pendingApproval: output.filter(c => c.status === STATUSES.PENDING_APPROVAL).length
      }
    };
  }

  return {
    approve,
    reject,
    retry,
    list,
    runDue,
    syncPlayback: () => playback.run(),
    playbackReport: () => playback.platformReport()
  };
}

module.exports = {
  createCampaignDelivery,
  scheduleState,
  istNowParts,
  isNaturalCampaignEnd,
  isForcedCampaignStop,
  isMislabeledNaturalEnd,
  assignmentClosePatch
};
