"use strict";

/**
 * Unify Admin DM device identity with vehicle_cms_link.
 * Authoritative campaign/CMS identity: admin_dm_devices.device_id
 * (legacy admin_devices.dev remains a Live map marker via marker_dev_id).
 */

const crypto = require("crypto");
const cmsGps = require("./cms-gps");

function getSupabase() {
  try {
    if (
      !process.env.SUPABASE_URL ||
      !(process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY)
    ) {
      return null;
    }
    return require("../config/supabase");
  } catch (_) {
    return null;
  }
}

function devicePk(vehicleId, autoNorm) {
  const digest = crypto
    .createHash("sha1")
    .update(`dm-identity:${vehicleId}:${autoNorm}`)
    .digest("hex")
    .slice(0, 12);
  return `dev-id-${digest}`;
}

function preferredDeviceId(autoNorm, markerDev) {
  if (markerDev && String(markerDev).startsWith("ADM-")) {
    return String(markerDev).slice(0, 32);
  }
  return `CMS-${autoNorm}`.slice(0, 32);
}

/**
 * Ensure an active admin_dm_devices row for a vehicle and return its device_id.
 * Additive only — never deletes. Reuses existing active row when present.
 */
async function ensureDmDeviceForVehicle({
  vehicleId,
  vehicleNo,
  markerDevId = null,
  name = null
}) {
  const sb = getSupabase();
  if (!sb || !vehicleId || !vehicleNo) {
    return { deviceId: markerDevId || null, created: false, skipped: true };
  }

  const autoNorm = cmsGps.normalizeAutoNumber(vehicleNo);
  const { data: existing, error: findErr } = await sb
    .from("admin_dm_devices")
    .select("id, device_id, lifecycle_status, marker_dev_id")
    .eq("vehicle_id", String(vehicleId))
    .in("lifecycle_status", [
      "active",
      "activated",
      "pending_activation",
      "registered",
      "maintenance"
    ])
    .order("registered_at", { ascending: false })
    .limit(1);

  if (findErr && !/schema cache|does not exist/i.test(findErr.message)) {
    throw new Error(`DM device lookup failed: ${findErr.message}`);
  }

  if (existing && existing.length) {
    const row = existing[0];
    if (markerDevId && !row.marker_dev_id) {
      await sb
        .from("admin_dm_devices")
        .update({
          marker_dev_id: String(markerDevId),
          updated_at: new Date().toISOString()
        })
        .eq("id", row.id);
    }
    return {
      deviceId: row.device_id,
      devicePk: row.id,
      created: false,
      skipped: false
    };
  }

  const now = new Date().toISOString();
  const deviceId = preferredDeviceId(autoNorm, markerDevId);
  const id = devicePk(vehicleId, autoNorm);
  const row = {
    id,
    device_id: deviceId,
    name: name || `${autoNorm} display`,
    device_type: "display",
    platform: "android",
    vehicle_no: String(vehicleNo),
    vehicle_id: String(vehicleId),
    marker_dev_id: markerDevId ? String(markerDevId) : null,
    registered_at: now,
    activated_at: now,
    lifecycle_status: "active",
    notes: "Provisioned via Admin↔CMS vehicle mapping",
    updated_at: now
  };

  const { error: upsertErr } = await sb
    .from("admin_dm_devices")
    .upsert(row, { onConflict: "id" });
  if (upsertErr) {
    if (/schema cache|does not exist/i.test(upsertErr.message)) {
      return { deviceId: markerDevId || deviceId, created: false, skipped: true };
    }
    throw new Error(`DM device upsert failed: ${upsertErr.message}`);
  }

  return { deviceId, devicePk: id, created: true, skipped: false };
}

/** Lifecycle values that may receive new campaign allocations. */
function isLifecycleCampaignEligible(lifecycleStatus) {
  const s = String(lifecycleStatus || "").toLowerCase();
  return s === "active" || s === "activated";
}

module.exports = {
  ensureDmDeviceForVehicle,
  isLifecycleCampaignEligible,
  preferredDeviceId,
  devicePk
};
