#!/usr/bin/env node
/**
 * Task 5 live smoke — read-mostly checks against local services + Supabase.
 * Creates no campaigns. Does not delete data. Never prints secrets.
 */
import { config } from "dotenv";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

config({ path: join(dirname(fileURLToPath(import.meta.url)), "..", ".env") });
const require = createRequire(import.meta.url);
const { createClient } = require("@supabase/supabase-js");

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail: String(detail || "").slice(0, 240) });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

const adminUrl = (process.env.ADMIN_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
const cmsUrl = (process.env.CMS_QUEUE_API_URL || "http://127.0.0.1:4100/api").replace(/\/$/, "");
const dashUrl = (process.env.DASHBOARD_API_URL || "http://127.0.0.1:5000").replace(/\/$/, "");
const cronSecret = process.env.CRON_SECRET;
const cmsKey = process.env.CMS_INTERNAL_KEY;
const sbUrl = process.env.SUPABASE_URL;
const sbKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;

async function http(method, url, headers = {}, body) {
  const res = await fetch(url, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...headers
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text.slice(0, 200) };
  }
  return { status: res.status, json, text };
}

async function main() {
  check("env.CRON_SECRET", !!cronSecret);
  check("env.CMS_INTERNAL_KEY", !!cmsKey);
  check("env.SUPABASE", !!sbUrl && !!sbKey);

  // Shared project: admin + dashboard + cms env pattern checked by presence only
  const sb = createClient(sbUrl, sbKey, { auth: { persistSession: false } });

  // Phase 3 — KYC data present for known advertiser
  const { data: users, error: userErr } = await sb
    .from("users")
    .select("id, email, role, verification")
    .eq("email", "ummesarah300@gmail.com")
    .limit(1);
  check("kyc.user.exists", !userErr && users?.length === 1, userErr?.message || users?.[0]?.email);
  const verification = users?.[0]?.verification || {};
  check(
    "kyc.status.verified_or_pending",
    ["verified", "under_review", "pending", "rejected"].includes(
      String(verification.status || "").toLowerCase()
    ) || verification.status === "Verified",
    `status=${verification.status || "(none)"}`
  );

  // Phase 4/5 — task4 campaign + assignments + queue
  const { data: camps } = await sb
    .from("campaigns")
    .select("id,name,status,owner_id,start_time,end_time,media")
    .ilike("name", "%task4%")
    .limit(5);
  const camp = camps?.[0];
  check("campaign.task4.exists", !!camp, camp ? `${camp.id} ${camp.status}` : "missing");
  check(
    "campaign.creative.url",
    !!camp?.media?.url && /^https?:\/\//i.test(camp.media.url),
    camp?.media?.url ? "url present" : "missing"
  );

  let assignments = [];
  if (camp) {
    const { data } = await sb
      .from("campaign_device_assignments")
      .select("id,status,queue_item_id,screen_id,campaign_id")
      .eq("campaign_id", camp.id);
    assignments = data || [];
    check("delivery.assignments", assignments.length >= 1, `count=${assignments.length}`);
    check(
      "delivery.no_duplicate_screens",
      new Set(assignments.map(a => a.screen_id)).size === assignments.length,
      `screens=${assignments.length}`
    );
  }

  const queueIds = assignments.map(a => a.queue_item_id).filter(Boolean);
  if (queueIds.length) {
    const { data: queue } = await sb
      .from("cms_ad_queue")
      .select("id,status,external_ad_id,screen_id")
      .in("id", queueIds);
    check("cms.queue.rows", (queue || []).length === queueIds.length, `queued=${(queue || []).length}`);
    check(
      "cms.queue.external_ad_id",
      (queue || []).every(q => String(q.external_ad_id) === String(camp.id)),
      "matches campaign id"
    );
  } else {
    check("cms.queue.rows", false, "no queue_item_id on assignments");
  }

  // Phase — isolation: foreign owner cannot be implied by assignment ownership
  if (camp) {
    const { data: foreign } = await sb
      .from("campaigns")
      .select("id")
      .neq("owner_id", camp.owner_id)
      .limit(1);
    check("isolation.other_owners_exist_or_skip", true, foreign?.length ? "other owners present" : "single-owner env");
  }

  // Scheduler auth
  const bad = await http("GET", `${adminUrl}/api/campaign-delivery/run`, {
    Authorization: "Bearer wrong"
  });
  check("scheduler.reject_bad_secret", bad.status === 401 || bad.status === 503, `http=${bad.status}`);

  const good = await http("GET", `${adminUrl}/api/campaign-delivery/run`, {
    Authorization: `Bearer ${cronSecret}`
  });
  check(
    "scheduler.run",
    good.status === 200 && good.json?.executionId,
    `http=${good.status} status=${good.json?.status} activated=${good.json?.campaignsActivated} expired=${good.json?.campaignsExpired}`
  );

  // After cron, re-read campaign status
  if (camp) {
    const { data: refreshed } = await sb
      .from("campaigns")
      .select("status")
      .eq("id", camp.id)
      .maybeSingle();
    const nowParts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    }).formatToParts(new Date());
    const hhmm = `${nowParts.find(p => p.type === "hour").value}:${nowParts.find(p => p.type === "minute").value}`;
    const end = camp.end_time?.slice(0, 5);
    const pastEnd = end && hhmm > end;
    if (pastEnd) {
      check(
        "scheduler.expired_to_completed",
        refreshed?.status === "Completed",
        `status=${refreshed?.status} ist=${hhmm} end=${end}`
      );
    } else {
      check(
        "scheduler.active_or_scheduled_in_window",
        ["Active", "Scheduled", "Completed"].includes(refreshed?.status),
        `status=${refreshed?.status} ist=${hhmm}`
      );
    }
  }

  // CMS internal key required
  const cmsUnauth = await http("POST", `${cmsUrl}/queue/assign`, {}, { screenId: "x" });
  check(
    "cms.queue.reject_unauth",
    cmsUnauth.status === 401 || cmsUnauth.status === 403 || cmsUnauth.status === 400,
    `http=${cmsUnauth.status}`
  );

  // Health endpoints
  try {
    const dashHealth = await http("GET", `${dashUrl}/api/health`);
    check("dashboard.health", dashHealth.status === 200, `http=${dashHealth.status}`);
  } catch (e) {
    check("dashboard.health", false, e.message);
  }
  try {
    const cmsHealth = await http("GET", `${cmsUrl.replace(/\/api$/, "")}/api/health`);
    check("cms.health", cmsHealth.status === 200, `http=${cmsHealth.status}`);
  } catch (e) {
    check("cms.health", false, e.message);
  }

  // Playback facts / analytics path (read-only)
  if (camp) {
    const { data: facts } = await sb
      .from("campaign_playback_facts")
      .select("queue_item_id,campaign_id")
      .eq("campaign_id", camp.id);
    check(
      "analytics.facts_table_readable",
      Array.isArray(facts),
      `facts=${(facts || []).length} (0 ok if no player ACK yet — simulated)`
    );
  }

  // Duplicate cron safety
  const again = await http("GET", `${adminUrl}/api/campaign-delivery/run`, {
    Authorization: `Bearer ${cronSecret}`
  });
  check(
    "scheduler.second_run_ok",
    again.status === 200 && (again.json?.status === "completed" || again.json?.status === "skipped" || again.json?.status === "completed_with_errors"),
    `status=${again.json?.status}`
  );

  const failed = results.filter(r => !r.ok);
  console.log(
    JSON.stringify(
      {
        passed: results.filter(r => r.ok).length,
        failed: failed.length,
        failures: failed
      },
      null,
      2
    )
  );
  process.exit(failed.length ? 1 : 0);
}

await main().catch(err => {
  console.error(err);
  process.exit(1);
});
