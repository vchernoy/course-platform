/** Alert when a paid enrollment recorded on GitHub hasn't reached the deployment (lib/enrollment-live-check.ts). */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { checkEnrollmentsLive, liveCheckAlert, liveCheckMode, recentMonths, type CustomerLiveCheck } from "../lib/enrollment-live-check";

const NOW = Date.parse("2027-03-01T12:00:00.000Z");
const OLD = "cs_live_a1111111111111111111"; // paid 50 min ago
const NEW = "cs_live_b2222222222222222222"; // paid 10 min ago
const STALE = "cs_live_c3333333333333333333"; // paid 3 days ago (last month's folder)
const paidAt: Record<string, string> = {
  [OLD]: new Date(NOW - 50 * 60_000).toISOString(),
  [NEW]: new Date(NOW - 10 * 60_000).toISOString(),
  [STALE]: new Date(NOW - 3 * 86_400_000).toISOString(),
};
const BASE = "https://api.github.com/repos/acme/users/contents/data/config/enrollments";
const env = { GITHUB_TOKEN_ENROLLMENTS_ACME: "ghp_writer" };

function github(folders: Record<string, string[]>) {
  const calls: string[] = [];
  const f = (async (url: string) => {
    calls.push(url);
    const m = /\/enrollments\/(\d{4}-\d{2})(?:\/(cs_[^.]+)\.yaml)?\?ref=main$/.exec(url);
    if (!m) return new Response("", { status: 500 });
    const [, month, session] = m;
    if (session) return new Response(`email: buyer@example.com\noffering: spring-2027\npaidAt: ${paidAt[session]}\nstripeSession: ${session}\nsource: stripe\n`);
    const names = folders[month!];
    if (!names) return new Response("{}", { status: 404 });
    return Response.json([...names.map((n) => ({ name: `${n}.yaml`, type: "file" })), { name: "notes", type: "dir" }]);
  }) as unknown as typeof fetch;
  return { calls, f };
}

describe("enrollment live check", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "live-check-")));
    fs.mkdirSync(path.join(tmp, "config"));
    fs.writeFileSync(
      path.join(tmp, "config/sources.yaml"),
      "customers:\n  - id: acme\n    sources:\n      - repo: acme/users\n        ref: main\n        path: data\n        enrollments:\n          tokenEnv: GITHUB_TOKEN_ENROLLMENTS_ACME\n"
    );
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("lists this month and the previous one", () => {
    assert.deepEqual(recentMonths(NOW), ["2027-03", "2027-02"]);
    assert.deepEqual(recentMonths(Date.parse("2027-01-15T00:00:00Z")), ["2027-01", "2026-12"]);
  });

  it("alerts for a record missing here and older than 45 minutes; not for newer or present ones", async () => {
    const gh = github({ "2027-03": [OLD, NEW], "2027-02": [STALE] });
    const results = await checkEnrollmentsLive({ projectRoot: tmp, env, fetch: gh.f, now: NOW, localSessions: () => [STALE] });
    assert.deepEqual(results, [{ customer: "acme", listed: 3, pending: 1, overdue: [{ session: OLD, paidAt: paidAt[OLD], minutes: 50 }] }]);
    // One listing per folder, and a read only of the two files missing here (not of the present one).
    assert.equal(gh.calls.length, 4);
    assert.ok(gh.calls.includes(`${BASE}/2027-03?ref=main`) && gh.calls.includes(`${BASE}/2027-02?ref=main`));
    assert.ok(!gh.calls.some((u) => u.includes(STALE)));
    for (const mode of ["frequent", "daily"] as const) {
      const alert = liveCheckAlert(results, mode);
      assert.ok(alert, mode);
      assert.match(alert.details!.Checkouts!, new RegExp(`acme/${OLD} \\(paid 50 min ago\\)`));
      assert.ok(!JSON.stringify(alert).includes("@"), "no email in the alert");
    }
  });

  it("no alert when the newer record is the only one missing, or everything is live", async () => {
    let results = await checkEnrollmentsLive({ projectRoot: tmp, env, fetch: github({ "2027-03": [OLD, NEW] }).f, now: NOW, localSessions: () => [OLD] });
    assert.deepEqual(results, [{ customer: "acme", listed: 2, pending: 1, overdue: [] }]);
    assert.equal(liveCheckAlert(results, "frequent"), null);
    assert.equal(liveCheckAlert(results, "daily"), null);
    results = await checkEnrollmentsLive({ projectRoot: tmp, env, fetch: github({ "2027-03": [OLD, NEW] }).f, now: NOW, localSessions: () => [OLD, NEW] });
    assert.deepEqual(results, [{ customer: "acme", listed: 2, pending: 0, overdue: [] }]);
    assert.equal(liveCheckAlert(results, "frequent"), null);
    assert.equal(liveCheckAlert(results, "daily"), null);
  });

  it("frequent mode alerts while a payment is 45–75 minutes old; daily mode for any overdue in the last 48 h", () => {
    const at = (minutes: number): CustomerLiveCheck[] => [{ customer: "acme", listed: 1, pending: 0, overdue: [{ session: OLD, paidAt: "x", minutes }] }];
    assert.ok(liveCheckAlert(at(45), "frequent"));
    assert.ok(liveCheckAlert(at(74), "frequent"));
    assert.equal(liveCheckAlert(at(75), "frequent"), null);
    assert.equal(liveCheckAlert(at(600), "frequent"), null);
    assert.ok(liveCheckAlert(at(45), "daily"));
    assert.ok(liveCheckAlert(at(48 * 60 - 1), "daily"));
    assert.equal(liveCheckAlert(at(48 * 60), "daily"), null);
    // A fresh one alerts in frequent mode and lists the older stuck ones too (within 48 h).
    const both: CustomerLiveCheck[] = [{ customer: "acme", listed: 2, pending: 0, overdue: [{ session: OLD, paidAt: "x", minutes: 50 }, { session: STALE, paidAt: "x", minutes: 600 }] }];
    assert.equal(liveCheckAlert(both, "frequent")!.details!["Missing on the site"], "2");
    assert.equal(liveCheckMode("frequent"), "frequent");
    assert.equal(liveCheckMode(null), "daily");
    assert.equal(liveCheckMode("other"), "daily");
  });

  it("a payment stuck for days is listed by GitHub but no longer alerted", async () => {
    const results = await checkEnrollmentsLive({ projectRoot: tmp, env, fetch: github({ "2027-02": [STALE] }).f, now: NOW, localSessions: () => [] });
    assert.equal("overdue" in results[0]! && results[0].overdue.length, 1);
    assert.equal(liveCheckAlert(results, "frequent"), null);
    assert.equal(liveCheckAlert(results, "daily"), null);
  });

  it("is a no-op without the token or for a folder-backed source", async () => {
    const gh = github({ "2027-03": [OLD] });
    const results = await checkEnrollmentsLive({ projectRoot: tmp, env: {}, fetch: gh.f, now: NOW, localSessions: () => [] });
    assert.deepEqual(results, [{ customer: "acme", skipped: "enrollments token GITHUB_TOKEN_ENROLLMENTS_ACME is not set" }]);
    fs.writeFileSync(path.join(tmp, "config/sources.yaml"), "customers:\n  - id: acme\n    sources:\n      - dir: users\n        enrollments: true\n");
    assert.deepEqual(await checkEnrollmentsLive({ projectRoot: tmp, env, fetch: gh.f, now: NOW, localSessions: () => [] }), [
      { customer: "acme", skipped: "enrollments are not written to GitHub" },
    ]);
    assert.equal(gh.calls.length, 0);
    assert.equal(liveCheckAlert(results, "daily"), null);
  });

  it("a failed listing is reported, not alerted", async () => {
    const f = (async () => new Response("", { status: 401 })) as unknown as typeof fetch;
    const results = await checkEnrollmentsLive({ projectRoot: tmp, env, fetch: f, now: NOW, localSessions: () => [] });
    assert.deepEqual(results, [{ customer: "acme", listed: 0, pending: 0, overdue: [], error: "GitHub listing of 2027-03 failed (HTTP 401)" }]);
    assert.equal(liveCheckAlert(results, "daily"), null);
  });
});
