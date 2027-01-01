import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { alertChannels, alertLines, maskEmails, sendAlert } from "../lib/alerts";

type Call = { url: string; init: RequestInit };
function recorder(status = 200) {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response("{}", { status });
  }) as unknown as typeof fetch;
  return { calls, f };
}
const SLACK = "https://hooks.slack.com/services/T000/B000/xyz";

describe("alerts", () => {
  it("sends nothing (only logs) when no channel is configured", async () => {
    const r = recorder();
    assert.deepEqual(await sendAlert({ title: "x" }, { env: {}, fetch: r.f }), []);
    assert.equal(r.calls.length, 0);
    assert.deepEqual(alertChannels({}), []);
  });

  it("Slack: only hooks.slack.com over https", () => {
    assert.deepEqual(alertChannels({ ALERTS_SLACK_WEBHOOK_URL: SLACK }), ["slack"]);
    assert.deepEqual(alertChannels({ ALERTS_SLACK_WEBHOOK_URL: "https://evil.example/hook" }), []);
    assert.deepEqual(alertChannels({ ALERTS_SLACK_WEBHOOK_URL: "http://hooks.slack.com/x" }), []);
  });

  it("email needs the Resend key and a recipient", () => {
    assert.deepEqual(alertChannels({ RESEND_API_KEY: "re_x" }), []);
    assert.deepEqual(alertChannels({ RESEND_API_KEY: "re_x", ALERTS_EMAIL_TO: "owner@example.com" }), ["email"]);
  });

  it("sends to both, with emails masked and ids kept", async () => {
    const r = recorder();
    const env = { ALERTS_SLACK_WEBHOOK_URL: SLACK, RESEND_API_KEY: "re_x", ALERTS_EMAIL_TO: "owner@example.com, second@example.com" };
    const sent = await sendAlert({ title: "Payment not recorded", details: { "Stripe event": "evt_1", Error: "write failed for buyer@example.com", Empty: undefined } }, { env, fetch: r.f });
    assert.deepEqual(sent.sort(), ["email", "slack"]);
    const slack = r.calls.find((c) => c.url === SLACK)!;
    const text = JSON.parse(String(slack.init.body)).text as string;
    assert.match(text, /Payment not recorded/);
    assert.match(text, /evt_1/);
    assert.doesNotMatch(text, /buyer@example\.com/);
    assert.doesNotMatch(text, /Empty/);
    const mail = r.calls.find((c) => c.url === "https://api.resend.com/emails")!;
    const body = JSON.parse(String(mail.init.body));
    assert.deepEqual(body.to, ["owner@example.com", "second@example.com"]);
    assert.equal(body.from, "ActivePress alerts <alerts@activepress.app>");
    assert.equal((mail.init.headers as Record<string, string>).authorization, "Bearer re_x");
    assert.doesNotMatch(body.text, /buyer@/);
  });

  it("a failing channel doesn't throw", async () => {
    const r = recorder(500);
    assert.deepEqual(await sendAlert({ title: "x" }, { env: { ALERTS_SLACK_WEBHOOK_URL: SLACK }, fetch: r.f }), []);
    const boom = (async () => {
      throw new Error("network");
    }) as unknown as typeof fetch;
    assert.deepEqual(await sendAlert({ title: "x" }, { env: { ALERTS_SLACK_WEBHOOK_URL: SLACK }, fetch: boom }), []);
  });

  it("marks previews and masks emails", () => {
    assert.equal(alertLines({ title: "T" }, { VERCEL_ENV: "preview" })[0], "ActivePress (preview): T");
    assert.equal(alertLines({ title: "T" }, { VERCEL_ENV: "production" })[0], "ActivePress: T");
    assert.equal(maskEmails("a.b+c@mail.example.org and x"), "[email] and x");
    assert.equal(maskEmails("иван.петров@example.org, josé@example.org, a@пример.рф and x"), "[email], [email], [email] and x");
  });
});
