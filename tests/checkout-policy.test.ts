import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parse } from "yaml";
import { checkoutBlocker, validatePreview } from "./e2e/checkout-policy";

it("runs sandbox QA only on manual default-branch requests, with step-local secrets", () => {
  const workflow = parse(readFileSync(".github/workflows/e2e-stripe.yml", "utf8"));
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  const job = workflow.jobs.checkout;
  assert.equal(job.if, "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)");
  assert.equal(job.env, undefined);
  assert.doesNotMatch(JSON.stringify(job.steps.slice(0, -1)), /secrets\./);
  assert.equal(job.steps.at(-1).env.E2E_REQUIRE_CHECKOUT, "true");
});

it("fails a requested checkout if settings are missing while allowing optional local skips", () => {
  assert.equal(checkoutBlocker(true, []), undefined);
  assert.match(checkoutBlocker(false, ["email"])!, /No payment or refund verified/);
  assert.throws(() => checkoutBlocker(true, ["email"]), /Missing checkout settings/);
});

it("requires a preview origin before sending the protection bypass", () => {
  for (const origin of ["https://demo-123.vercel.app", "https://demo-123.vercel.app/"]) validatePreview(origin);
  for (const invalid of [undefined, "http://demo.vercel.app", "https://demo.vercel.app/path", "https://demo.vercel.app.example.org", "https://name@demo.vercel.app"]) {
    assert.throws(() => validatePreview(invalid), /HTTPS origin/);
  }
});
