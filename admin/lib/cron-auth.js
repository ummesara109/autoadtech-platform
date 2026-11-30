"use strict";

const crypto = require("crypto");

/**
 * Validate Authorization: Bearer <CRON_SECRET> for scheduler endpoints.
 * Returns { ok: true } or { ok: false, code, error }.
 */
function verifyCronSecret(req, env = process.env) {
  const expected = env.CRON_SECRET;
  const provided = String(req.headers?.authorization || "").replace(/^Bearer\s+/i, "");
  if (!expected) {
    return {
      ok: false,
      code: 503,
      error: "Campaign delivery scheduler authentication failed"
    };
  }
  if (!provided) {
    return {
      ok: false,
      code: 401,
      error: "Campaign delivery scheduler authentication failed"
    };
  }
  const providedBytes = Buffer.from(provided);
  const expectedBytes = Buffer.from(expected);
  if (
    providedBytes.length !== expectedBytes.length ||
    !crypto.timingSafeEqual(providedBytes, expectedBytes)
  ) {
    return {
      ok: false,
      code: 401,
      error: "Campaign delivery scheduler authentication failed"
    };
  }
  return { ok: true };
}

module.exports = { verifyCronSecret };
