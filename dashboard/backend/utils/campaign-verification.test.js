"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { campaignVerificationError } = require("./campaign-verification");

test("allows campaign submission only when verified", () => {
  assert.equal(
    campaignVerificationError({ verification: { status: "verified" } }),
    null
  );
});

test("blocks unverified, pending and rejected advertisers", () => {
  assert.match(
    campaignVerificationError({ verification: { status: "under_review" } }),
    /under review/i
  );
  assert.match(
    campaignVerificationError({ verification: { status: "rejected" } }),
    /rejected/i
  );
  assert.match(
    campaignVerificationError({ verification: { status: "not_submitted" } }),
    /Verify your business/i
  );
  assert.match(campaignVerificationError({}), /Verify your business/i);
});
