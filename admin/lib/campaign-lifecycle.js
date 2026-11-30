"use strict";

/**
 * Unified advertiser campaign lifecycle helpers.
 * Authoritative table: public.campaigns (not admin_campaigns).
 *
 * Stored statuses used by the live workflow:
 *   Pending Approval → Scheduled | Rejected
 *   Scheduled → Active (when schedule is live and delivery started)
 *   Active | Scheduled → Completed (when schedule expired)
 *   Active → Paused (optional; reserved)
 *   * → Failed (allocation/delivery exhausted; optional)
 */

const STATUSES = Object.freeze({
  DRAFT: "Draft",
  PENDING_APPROVAL: "Pending Approval",
  APPROVED: "Approved",
  SCHEDULED: "Scheduled",
  ALLOCATING: "Allocating Devices",
  ACTIVE: "Active",
  PAUSED: "Paused",
  COMPLETED: "Completed",
  REJECTED: "Rejected",
  FAILED: "Failed"
});

/** Allowed direct status writes (backend-validated). */
const TRANSITIONS = Object.freeze({
  [STATUSES.DRAFT]: [STATUSES.PENDING_APPROVAL],
  [STATUSES.PENDING_APPROVAL]: [STATUSES.SCHEDULED, STATUSES.REJECTED],
  [STATUSES.APPROVED]: [STATUSES.SCHEDULED, STATUSES.ACTIVE, STATUSES.COMPLETED, STATUSES.FAILED],
  [STATUSES.SCHEDULED]: [STATUSES.ACTIVE, STATUSES.COMPLETED, STATUSES.PAUSED, STATUSES.FAILED, STATUSES.REJECTED],
  [STATUSES.ALLOCATING]: [STATUSES.SCHEDULED, STATUSES.ACTIVE, STATUSES.FAILED],
  [STATUSES.ACTIVE]: [STATUSES.PAUSED, STATUSES.COMPLETED, STATUSES.FAILED],
  [STATUSES.PAUSED]: [STATUSES.ACTIVE, STATUSES.COMPLETED, STATUSES.FAILED],
  [STATUSES.COMPLETED]: [],
  [STATUSES.REJECTED]: [STATUSES.PENDING_APPROVAL],
  [STATUSES.FAILED]: [STATUSES.SCHEDULED, STATUSES.PENDING_APPROVAL]
});

function canTransition(from, to) {
  const allowed = TRANSITIONS[from] || [];
  return allowed.includes(to);
}

function assertTransition(from, to) {
  if (!canTransition(from, to)) {
    const error = new Error(
      `Invalid campaign status transition: ${from || "(none)"} → ${to}`
    );
    error.code = 409;
    throw error;
  }
}

/**
 * Human-readable phase for Admin / Advertiser UIs.
 * Allocation progress is derived from assignments, not a separate stored status.
 */
function lifecyclePhase(campaign, assignments = []) {
  const status = campaign?.status || "";
  if (status === STATUSES.PENDING_APPROVAL) return "Pending Approval";
  if (status === STATUSES.REJECTED) return "Rejected";
  if (status === STATUSES.COMPLETED) return "Completed";
  if (status === STATUSES.FAILED) return "Failed";
  if (status === STATUSES.PAUSED) return "Paused";
  if (status === STATUSES.ACTIVE) return "Active";

  const items = assignments || [];
  if (status === STATUSES.SCHEDULED || status === STATUSES.APPROVED) {
    if (!items.length) return "Approved / Allocating";
    if (items.some(a => a.status === "pending" || a.status === "failed")) {
      return "Allocating Devices";
    }
    if (items.some(a => ["queued", "delivered", "completed"].includes(a.status))) {
      return "Scheduled";
    }
    return "Approved / Allocating";
  }
  return status || "Unknown";
}

function createLifecycleSync({ supabase, scheduleState }) {
  async function setStatus(campaignId, fromStatus, toStatus) {
    assertTransition(fromStatus, toStatus);
    const { data, error } = await supabase
      .from("campaigns")
      .update({ status: toStatus })
      .eq("id", campaignId)
      .eq("status", fromStatus)
      .select("id, status")
      .maybeSingle();
    if (error) throw new Error(`Campaign lifecycle update failed: ${error.message}`);
    return data;
  }

  /**
   * Advance Scheduled→Active and Active/Scheduled→Completed from delivery clock.
   * Never marks Active merely because Admin clicked Approve.
   */
  async function syncFromSchedule(campaigns, assignmentsByCampaign = new Map()) {
    let activated = 0;
    let completed = 0;

    for (const campaign of campaigns || []) {
      const state = scheduleState(campaign);
      const items = assignmentsByCampaign.get(String(campaign.id)) || [];
      const delivered = items.some(item =>
        ["queued", "delivered", "completed"].includes(item.status)
      );

      if (
        [STATUSES.SCHEDULED, STATUSES.APPROVED].includes(campaign.status) &&
        state === "active" &&
        delivered
      ) {
        const saved = await setStatus(
          campaign.id,
          campaign.status,
          STATUSES.ACTIVE
        );
        if (saved) {
          campaign.status = STATUSES.ACTIVE;
          activated += 1;
        }
      }

      if (
        [STATUSES.SCHEDULED, STATUSES.APPROVED, STATUSES.ACTIVE, STATUSES.PAUSED]
          .includes(campaign.status) &&
        state === "expired"
      ) {
        const saved = await setStatus(
          campaign.id,
          campaign.status,
          STATUSES.COMPLETED
        );
        if (saved) {
          campaign.status = STATUSES.COMPLETED;
          completed += 1;
        }
      }

      // Only mark Failed when every assignment is permanently exhausted
      // (retries used up / cancelled). Temporary CMS failures keep next_retry_at.
      const permanentlyExhausted =
        items.length > 0 &&
        items.every(item => {
          // completed = natural schedule end; cancelled = forced stop
          if (item.status === "cancelled" || item.status === "completed") return true;
          if (item.status !== "failed") return false;
          return Number(item.attempt_count || 0) >= 8 || !item.next_retry_at;
        }) &&
        items.some(item => item.status === "failed");
      if (
        [STATUSES.SCHEDULED, STATUSES.APPROVED].includes(campaign.status) &&
        permanentlyExhausted &&
        !delivered
      ) {
        const saved = await setStatus(
          campaign.id,
          campaign.status,
          STATUSES.FAILED
        );
        if (saved) {
          campaign.status = STATUSES.FAILED;
        }
      }
    }

    return { activated, completed };
  }

  return { setStatus, syncFromSchedule, assertTransition, canTransition };
}

module.exports = {
  STATUSES,
  TRANSITIONS,
  canTransition,
  assertTransition,
  lifecyclePhase,
  createLifecycleSync
};
