/** Whose access ended when (lib/course-log-expiry.ts loadAccessLookup), and scripts/delete-course-log.ts, on a small folder project. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { serializeAccessChange, type AccessChange } from "../lib/access-changes";
import { loadAccessLookup } from "../lib/course-log-expiry";
import { enrollmentRecordPath, refundRecordPath, serializeEnrollmentRecord, serializeRefundRecord } from "../lib/enrollment-records";

const root = process.cwd();
let tmp: string;
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(tmp, "users", file)), { recursive: true });
  fs.writeFileSync(path.join(tmp, "users", file), text);
};
const session = (n: number) => `cs_test_${String(n).padStart(12, "0")}`;
const pay = (n: number, email: string, until?: string) => {
  const r = { email, offering: "basics", paidAt: "2027-01-01T00:00:00.000Z", stripeSession: session(n), source: "stripe" as const, ...(until ? { until } : {}) };
  write(enrollmentRecordPath(r), serializeEnrollmentRecord(r));
};
const change = (id: string, email: string, over: Partial<AccessChange>) => {
  const c: AccessChange = { id: `access-${id.padEnd(12, "0")}`, offering: "basics", email, action: "end", at: "2027-03-01T00:00:00.000Z", by: "owner@example.com", source: "platform", ...over };
  write(`config/access-changes/basics/${c.id}.yaml`, serializeAccessChange(c));
};

before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "course-log-access-")));
  fs.mkdirSync(path.join(tmp, "config"));
  fs.writeFileSync(path.join(tmp, "config/sources.yaml"), "customers:\n  - id: acme\n    sources:\n      - dir: users\n        enrollments: true\n");
  write("config/students.yaml", "students:\n  - email: Hand@example.com\n    offerings: [basics]\n  - email: dated@example.com\n    offerings:\n      - { offering: basics, until: 2026-12-31 }\n");
  pay(1, "paid@example.com", "2099-06-30");
  pay(2, "refunded@example.com");
  const refund = { stripeSession: session(2), offering: "basics", refundedAt: "2027-02-01T00:00:00.000Z", source: "stripe" as const };
  write(refundRecordPath(refund), serializeRefundRecord(refund));
  // Closed, given back, and closed again: the last one counts.
  pay(3, "closed@example.com");
  change("a", "closed@example.com", {});
  change("b", "closed@example.com", { action: "grant", at: "2027-03-02T00:00:00.000Z" });
  change("c", "closed@example.com", { at: "2027-04-01T00:00:00.000Z" });
  // Refunded once, bought again.
  pay(4, "again@example.com");
  const old = { stripeSession: session(4), offering: "basics", refundedAt: "2027-02-01T00:00:00.000Z", source: "stripe" as const };
  write(refundRecordPath(old), serializeRefundRecord(old));
  pay(5, "again@example.com");
  process.chdir(tmp);
});
after(() => {
  process.chdir(root);
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("access for the log's expiry", () => {
  it("follows the enrollments, refunds and owners' changes", () => {
    const of = loadAccessLookup("acme");
    assert.deepEqual(of("hand@example.com", "basics"), { state: "no-end" });
    assert.deepEqual(of("dated@example.com", "basics"), { state: "until", day: "2026-12-31" });
    assert.deepEqual(of("PAID@example.com", "basics"), { state: "until", day: "2099-06-30" });
    assert.deepEqual(of("refunded@example.com", "basics"), { state: "ended", at: "2027-02-01T00:00:00.000Z" });
    assert.deepEqual(of("closed@example.com", "basics"), { state: "ended", at: "2027-04-01T00:00:00.000Z" });
    assert.deepEqual(of("again@example.com", "basics"), { state: "no-end" });
    assert.deepEqual(of("paid@example.com", "other"), { state: "unknown" });
    assert.deepEqual(of("nobody@example.com", "basics"), { state: "unknown" });
  });

  it("throws when the students can't be read, so nothing is deleted", () => {
    const file = path.join(tmp, "users/config/students.yaml");
    const text = fs.readFileSync(file, "utf8");
    fs.writeFileSync(file, "students: nonsense\n");
    try {
      assert.throws(() => loadAccessLookup("acme"), /students/);
    } finally {
      fs.writeFileSync(file, text);
    }
  });
});

describe("scripts/delete-course-log.ts", () => {
  it("checks what it is asked, and never prints the email", () => {
    const env: Record<string, string | undefined> = { ...process.env };
    for (const k of ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"]) delete env[k];
    const run = (...args: string[]) =>
      spawnSync(path.join(root, "node_modules/.bin/tsx"), ["--tsconfig", path.join(root, "tsconfig.json"), path.join(root, "scripts/delete-course-log.ts"), ...args], { cwd: tmp, encoding: "utf8", env: env as NodeJS.ProcessEnv });
    assert.match(run().stderr, /usage:/);
    assert.match(run("student@example.com", "--course", "../x").stderr, /usage:/);
    const r = run("student@example.com", "--dry-run");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Redis is not configured/);
    assert.ok(!`${r.stdout}${r.stderr}`.includes("student@example.com"));
  });
});
