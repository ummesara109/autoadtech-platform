#!/usr/bin/env node
/**
 * Ensure every Active Admin vehicle is CMS-mapped for campaign delivery:
 * - cms_vehicles / operators / screens / assignments
 * - vehicle_cms_link (correct admin_vehicle_id + admin_device_id)
 * - admin_dm_devices row (active) so resolveTargets can select it
 *
 * Usage: node scripts/map-all-locations-to-cms.mjs
 */
import { createRequire } from "node:module";
import { config } from "dotenv";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

config({ path: join(dirname(fileURLToPath(import.meta.url)), "..", ".env") });

const require = createRequire(import.meta.url);
const { createClient } = require("@supabase/supabase-js");
const cmsProvision = require("../lib/cms-provision");
const cmsGps = require("../lib/cms-gps");

const url = process.env.SUPABASE_URL;
const key =
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
if (!url || !key) {
  console.error("Missing SUPABASE_URL / service role key");
  process.exit(1);
}

const sb = createClient(url, key, { auth: { persistSession: false } });

function devicePk(vehicleId, autoNorm) {
  const digest = createHash("sha1")
    .update(`dm:${vehicleId}:${autoNorm}`)
    .digest("hex")
    .slice(0, 12);
  return `dev-map-${digest}`;
}

async function ensureDevice({ vehicleId, vehicleNo, preferredDeviceId }) {
  const autoNorm = cmsGps.normalizeAutoNumber(vehicleNo);
  const { data: existing } = await sb
    .from("admin_dm_devices")
    .select("id, device_id, vehicle_id, lifecycle_status")
    .eq("vehicle_id", String(vehicleId))
    .in("lifecycle_status", ["active", "activated"])
    .limit(1);
  if (existing?.length) {
    return existing[0];
  }

  const deviceId = preferredDeviceId || `CMS-${autoNorm}`.slice(0, 32);
  const id = devicePk(vehicleId, autoNorm);
  const now = new Date().toISOString();
  const row = {
    id,
    device_id: deviceId,
    name: `${autoNorm} display`,
    device_type: "android_tablet",
    platform: "android",
    vehicle_no: vehicleNo,
    vehicle_id: String(vehicleId),
    marker_dev_id: deviceId,
    lifecycle_status: "active",
    registered_at: now,
    activated_at: now,
    updated_at: now
  };
  const { error } = await sb.from("admin_dm_devices").upsert(row, {
    onConflict: "id"
  });
  if (error) throw new Error(`admin_dm_devices upsert failed: ${error.message}`);
  return row;
}

async function main() {
  const { data: vehicles, error } = await sb
    .from("admin_vehicles")
    .select("id, payload");
  if (error) throw error;

  const active = (vehicles || [])
    .map(row => {
      const id = String(row.id);
      const existingPhone = String(row.payload?.phone || "").replace(/\D/g, "");
      // Local mapping only: provision requires a 10-digit Indian mobile.
      const demoPhone = `98${String(100000000 + (Number(id) || 0)).slice(-8)}`;
      return {
        id,
        no: row.payload?.no,
        owner: row.payload?.owner || row.payload?.owner_name || "Operator",
        phone:
          existingPhone.length === 10 ||
          existingPhone.length === 12 ||
          existingPhone.length === 11
            ? row.payload.phone
            : demoPhone,
        area: row.payload?.area || "",
        status: row.payload?.status || "Active"
      };
    })
    .filter(
      v =>
        v.no &&
        String(v.status).toLowerCase() === "active"
    );

  const db = { devices: [], partners: [], vehicles: active };
  const results = [];

  for (const vehicle of active) {
    try {
      const provisioned = await cmsProvision.provisionVehicleForCms(db, vehicle);
      const device = await ensureDevice({
        vehicleId: vehicle.id,
        vehicleNo: vehicle.no,
        preferredDeviceId: provisioned.adminDeviceId
      });
      await cmsGps.upsertLinkRow({
        id: `link-${cmsGps.normalizeAutoNumber(vehicle.no).toLowerCase()}`,
        auto_number_norm: cmsGps.normalizeAutoNumber(vehicle.no),
        admin_vehicle_id: vehicle.id,
        admin_device_id: device.device_id,
        cms_vehicle_id: provisioned.cmsVehicleId,
        cms_screen_id: provisioned.cmsScreenId,
        status: "Active"
      });
      results.push({
        ok: true,
        area: vehicle.area,
        no: vehicle.no,
        adminVehicleId: vehicle.id,
        deviceId: device.device_id,
        cmsVehicleId: provisioned.cmsVehicleId,
        cmsScreenId: provisioned.cmsScreenId
      });
      console.log(
        `OK  ${vehicle.area || "(no area)"} · ${vehicle.no} → device ${device.device_id}`
      );
    } catch (err) {
      results.push({
        ok: false,
        area: vehicle.area,
        no: vehicle.no,
        error: err.message
      });
      console.error(`FAIL ${vehicle.area || "(no area)"} · ${vehicle.no}: ${err.message}`);
    }
  }

  const byArea = {};
  for (const row of results.filter(r => r.ok)) {
    byArea[row.area || "(none)"] = (byArea[row.area || "(none)"] || 0) + 1;
  }
  console.log(
    JSON.stringify(
      {
        mapped: results.filter(r => r.ok).length,
        failed: results.filter(r => !r.ok).length,
        byArea
      },
      null,
      2
    )
  );
}

await main();
