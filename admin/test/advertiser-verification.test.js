"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  createAdvertiserBridge,
  mapVerification
} = require("../config/advertiser-bridge");

class FakeQuery {
  constructor(database, table) {
    this.database = database;
    this.table = table;
    this.filters = [];
    this.operation = "select";
    this.values = null;
    this.columns = "*";
  }

  select(columns) {
    this.columns = columns || "*";
    return this;
  }

  eq(column, value) {
    this.filters.push(row => row[column] === value);
    return this;
  }

  in(column, values) {
    this.filters.push(row => values.includes(row[column]));
    return this;
  }

  order() {
    return this;
  }

  update(values) {
    this.operation = "update";
    this.values = values;
    return this;
  }

  insert(values) {
    this.operation = "insert";
    this.values = Array.isArray(values) ? values : [values];
    return this;
  }

  maybeSingle() {
    return Promise.resolve(this.execute(true));
  }

  single() {
    return Promise.resolve(this.execute(true));
  }

  then(resolve, reject) {
    return Promise.resolve(this.execute()).then(resolve, reject);
  }

  project(row) {
    if (this.columns === "*" || !this.columns) return { ...row };
    const picked = {};
    for (const key of String(this.columns).split(",").map(s => s.trim())) {
      picked[key] = row[key];
    }
    return picked;
  }

  execute(single = false) {
    const records = this.database[this.table] || (this.database[this.table] = []);
    let rows = records.filter(row => this.filters.every(filter => filter(row)));

    if (this.operation === "update") {
      rows.forEach(row => Object.assign(row, this.values));
    } else if (this.operation === "insert") {
      for (const value of this.values) {
        records.push({ ...value });
      }
      rows = this.values;
    }

    const data = rows.map(row => this.project(row));
    if (single) return { data: data[0] || null, error: null };
    return { data, error: null };
  }
}

function fakeSupabase(database) {
  return {
    from(table) {
      return new FakeQuery(database, table);
    }
  };
}

function sampleUsers() {
  return [
    {
      id: "adv-pending",
      name: "Priya Shah",
      email: "priya@brand.test",
      company: "Brand Co",
      role: "Advertiser",
      verification: {
        status: "under_review",
        legalName: "Brand Co Pvt Ltd",
        gstin: "29AAAAA0000A1Z5",
        pan: "AAAAA0000A",
        document: { id: "adv-pending/doc.pdf", name: "gst.pdf" },
        submittedAt: "2026-11-20",
        note: ""
      }
    },
    {
      id: "adv-verified",
      name: "Verified Ads",
      email: "ok@brand.test",
      company: "Verified Ads",
      role: "Advertiser",
      verification: {
        status: "verified",
        legalName: "Verified Ads",
        gstin: "",
        pan: "BBBBB0000B",
        document: { id: "adv-verified/doc.pdf", name: "pan.pdf" },
        submittedAt: "2026-11-10",
        decidedAt: "2026-11-11",
        note: ""
      }
    },
    {
      id: "adv-rejected",
      name: "Rejected Ads",
      email: "no@brand.test",
      company: "Rejected Ads",
      role: "Advertiser",
      verification: {
        status: "rejected",
        legalName: "Rejected Ads",
        gstin: "",
        pan: "CCCCC0000C",
        document: { id: "adv-rejected/doc.pdf", name: "gst.pdf" },
        submittedAt: "2026-11-12",
        decidedAt: "2026-11-13",
        note: "Unclear document"
      }
    },
    {
      id: "adv-fresh",
      name: "Fresh Ads",
      email: "fresh@brand.test",
      company: "Fresh",
      role: "Advertiser",
      verification: {
        status: "not_submitted",
        legalName: "",
        gstin: "",
        pan: "",
        document: null,
        submittedAt: null,
        note: ""
      }
    },
    {
      id: "admin-1",
      name: "Admin",
      email: "admin@niyo.test",
      company: "",
      role: "Admin",
      verification: null
    }
  ];
}

test("mapVerification exposes KYC fields without raw document paths", () => {
  const mapped = mapVerification({
    status: "under_review",
    legalName: "Acme",
    gstin: "29AAAAA0000A1Z5",
    pan: "AAAAA0000A",
    document: { id: "secret/path.pdf", name: "gst.pdf" },
    submittedAt: "2026-11-20",
    note: ""
  });

  assert.equal(mapped.documentName, "gst.pdf");
  assert.equal(mapped.legalName, "Acme");
  assert.equal(mapped.status, "under_review");
  assert.equal("id" in mapped, false);
});

test("listVerificationQueue returns Pending, Verified and Rejected advertisers", async () => {
  const bridge = createAdvertiserBridge(fakeSupabase({ users: sampleUsers() }));
  const rows = await bridge.listVerificationQueue();

  assert.equal(rows.length, 3);
  assert.deepEqual(
    rows.map(r => r.verification.status).sort(),
    ["rejected", "under_review", "verified"]
  );
  assert.equal(rows.find(r => r.id === "adv-pending").company, "Brand Co");
  assert.equal(
    rows.find(r => r.id === "adv-pending").verification.legalName,
    "Brand Co Pvt Ltd"
  );
});

test("listVerificationQueue can filter to pending only", async () => {
  const bridge = createAdvertiserBridge(fakeSupabase({ users: sampleUsers() }));
  const rows = await bridge.listVerificationQueue("under_review");

  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "adv-pending");
  assert.equal(rows[0].verification.documentName, "gst.pdf");
});

test("decideVerification approves pending KYC and stamps decidedAt", async () => {
  const db = { users: sampleUsers() };
  const bridge = createAdvertiserBridge(fakeSupabase(db));
  const saved = await bridge.decideVerification("adv-pending", "verified");

  assert.equal(saved.verification.status, "verified");
  assert.equal(saved.verification.note, "");
  assert.match(saved.verification.decidedAt, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(db.users.find(u => u.id === "adv-pending").verification.status, "verified");
});

test("decideVerification rejects with a note", async () => {
  const db = { users: sampleUsers() };
  const bridge = createAdvertiserBridge(fakeSupabase(db));
  const saved = await bridge.decideVerification(
    "adv-pending",
    "rejected",
    "PAN does not match legal name"
  );

  assert.equal(saved.verification.status, "rejected");
  assert.equal(saved.verification.note, "PAN does not match legal name");
  assert.match(saved.verification.decidedAt, /^\d{4}-\d{2}-\d{2}$/);
});

test("decideVerification requires a rejection note", async () => {
  const bridge = createAdvertiserBridge(fakeSupabase({ users: sampleUsers() }));
  await assert.rejects(
    () => bridge.decideVerification("adv-pending", "rejected", "  "),
    /rejection note/i
  );
});

test("decideVerification blocks non-pending or non-advertiser users", async () => {
  const bridge = createAdvertiserBridge(fakeSupabase({ users: sampleUsers() }));

  await assert.rejects(
    () => bridge.decideVerification("adv-verified", "verified"),
    /Only pending verification/i
  );
  await assert.rejects(
    () => bridge.decideVerification("admin-1", "verified"),
    /Advertiser not found/i
  );
  await assert.rejects(
    () => bridge.decideVerification("missing", "verified"),
    /Advertiser not found/i
  );
});
