import { config } from "dotenv";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

config({ path: join(dirname(fileURLToPath(import.meta.url)), "..", ".env") });
const require = createRequire(import.meta.url);
const { createClient } = require("@supabase/supabase-js");

const sb = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY,
  { auth: { persistSession: false } }
);

const adminUrl = (process.env.ADMIN_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
const secret = process.env.CRON_SECRET;
const campaignId = "c5d205946";

const parts = Object.fromEntries(
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  })
    .formatToParts(new Date())
    .filter(p => p.type !== "literal")
    .map(p => [p.type, p.value])
);

let minute = Number(parts.minute) - 2;
let hour = Number(parts.hour);
if (minute < 0) {
  minute += 60;
  hour = (hour + 23) % 24;
}
const end = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;

const { data: before, error: upErr } = await sb
  .from("campaigns")
  .update({ end_time: end })
  .eq("id", campaignId)
  .select("id,status,start_time,end_time")
  .maybeSingle();
if (upErr) {
  console.error("update failed", upErr.message);
  process.exit(1);
}
console.log("updated", before);

const run = await fetch(`${adminUrl}/api/campaign-delivery/run`, {
  headers: { Authorization: `Bearer ${secret}` }
});
const summary = await run.json();
console.log("cron", { http: run.status, status: summary.status, expired: summary.campaignsExpired, errors: summary.errors });

const { data: after } = await sb
  .from("campaigns")
  .select("id,status,end_time")
  .eq("id", campaignId)
  .maybeSingle();
console.log("after", after);

const { data: asg } = await sb
  .from("campaign_device_assignments")
  .select("id,status,queue_item_id")
  .eq("campaign_id", campaignId);
console.log("assignments", asg);

const again = await fetch(`${adminUrl}/api/campaign-delivery/run`, {
  headers: { Authorization: `Bearer ${secret}` }
});
const summary2 = await again.json();
const { data: after2 } = await sb
  .from("campaigns")
  .select("status")
  .eq("id", campaignId)
  .maybeSingle();
console.log("second_cron", {
  status: summary2.status,
  activated: summary2.campaignsActivated,
  campaignStatus: after2?.status
});

const ok =
  after?.status === "Completed" &&
  after2?.status === "Completed" &&
  (summary2.campaignsActivated || 0) === 0;
console.log(ok ? "PASS expire_and_no_reactivate" : "FAIL expire_and_no_reactivate");
process.exit(ok ? 0 : 1);
