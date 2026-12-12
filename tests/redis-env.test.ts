import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { budgetStore } from "../lib/email-budget";
import { inboundStore } from "../lib/inbound-handle";
import { liveStore } from "../lib/live-store";
import { redisConfigured, redisCredentials, redisFromEnv, redisRefusal } from "../lib/redis-env";
import { paymentLock, statsStore } from "../lib/referral-stats";

const KV = { KV_REST_API_URL: "https://prod-db-1234.upstash.io", KV_REST_API_TOKEN: "t" };

describe("Redis outside Production", () => {
  it("outside Vercel and in Production: the configured Redis", () => {
    assert.deepEqual(redisCredentials(KV), { url: KV.KV_REST_API_URL, token: "t" });
    assert.deepEqual(redisCredentials({ ...KV, VERCEL_ENV: "production" }), { url: KV.KV_REST_API_URL, token: "t" });
    assert.deepEqual(redisCredentials({ UPSTASH_REDIS_REST_URL: "https://u.upstash.io", UPSTASH_REDIS_REST_TOKEN: "x" }), { url: "https://u.upstash.io", token: "x" });
    assert.equal(redisCredentials({}), null);
  });

  it("Preview and Development: none unless REDIS_NON_PRODUCTION_HOST names its host", () => {
    for (const VERCEL_ENV of ["preview", "development"]) {
      const env = { ...KV, VERCEL_ENV };
      assert.equal(redisCredentials(env), null);
      assert.equal(redisConfigured(env), false);
      assert.equal(redisFromEnv(env), null);
      assert.match(redisRefusal(env, KV.KV_REST_API_URL)!, /REDIS_NON_PRODUCTION_HOST/);
      // Another host than the one in the variables (say, Production's variables were copied): still none.
      assert.equal(redisCredentials({ ...env, REDIS_NON_PRODUCTION_HOST: "preview-db-99.upstash.io" }), null);
      assert.deepEqual(redisCredentials({ ...env, REDIS_NON_PRODUCTION_HOST: " Prod-DB-1234.upstash.io " }), { url: KV.KV_REST_API_URL, token: "t" });
    }
  });

  it("every Redis store of the platform follows it", () => {
    const preview = { ...KV, VERCEL_ENV: "preview" };
    for (const store of [budgetStore, inboundStore, liveStore, statsStore, paymentLock]) {
      assert.equal(store(preview), null, store.name);
      assert.notEqual(store(KV), null, store.name);
    }
  });
});
