#!/usr/bin/env node
/**
 * Local / external scheduler helper.
 * Calls GET /api/campaign-delivery/run every 5 minutes (or once with --once).
 *
 * Usage:
 *   npm run cron:delivery -- --once
 *   npm run cron:delivery
 *   CRON_SECRET=... ADMIN_URL=http://127.0.0.1:3000 node scripts/run-campaign-delivery-cron.mjs --once
 */
import { config } from "dotenv";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

config({ path: join(dirname(fileURLToPath(import.meta.url)), "..", ".env") });

const secret = process.env.CRON_SECRET;
const base = (process.env.ADMIN_URL || process.env.ADMIN_API_URL || "http://127.0.0.1:3000")
  .replace(/\/$/, "");
const once = process.argv.includes("--once");
const intervalMs = Number(process.env.CRON_INTERVAL_MS || 5 * 60 * 1000);

if (!secret) {
  console.error("Set CRON_SECRET in the environment.");
  process.exit(1);
}

async function tick() {
  const url = `${base}/api/campaign-delivery/run`;
  const started = Date.now();
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${secret}` }
    });
    const text = await response.text();
    let body;
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = { raw: text };
    }
    console.log(
      JSON.stringify({
        at: new Date().toISOString(),
        http: response.status,
        ms: Date.now() - started,
        executionId: body.executionId,
        status: body.status,
        campaignsActivated: body.campaignsActivated,
        campaignsExpired: body.campaignsExpired,
        successfulAssignments: body.successfulAssignments,
        failedAssignments: body.failedAssignments,
        errors: body.errors || []
      })
    );
    if (!response.ok) process.exitCode = 1;
  } catch (error) {
    console.error(JSON.stringify({ at: new Date().toISOString(), error: error.message }));
    process.exitCode = 1;
  }
}

await tick();
if (!once) {
  setInterval(tick, intervalMs);
  console.log(`Scheduling every ${intervalMs}ms against ${base}`);
}
