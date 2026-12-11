/**
 * Replies by email (lib/inbound-email.ts): reply tokens, the webhook signature, addresses,
 * auto-reply filtering and taking the new text out of a reply.
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";
import {
  autoReplyReason,
  htmlToText,
  inboundConfig,
  isPlatformSender,
  platformSenderAddresses,
  normalizeHeaders,
  parseAddress,
  replyBody,
  signThreadToken,
  stripQuoted,
  threadAddress,
  threadReplyTo,
  tokenFromAddress,
  TOKEN_LENGTH,
  verifyThreadToken,
  verifyWebhookSignature,
  type ThreadRef,
} from "../lib/inbound-email";
import { questionId } from "../lib/questions";
import { validateReply } from "../lib/replies";

const SECRET = "course-platform inbound reply v1:own:test-secret";
const QID = questionId("pat@example.com", "2027-03-02T10:00:00.000Z", 10);
const ref: ThreadRef = { customer: "acme", kind: "question", scope: "spring-2027", id: QID, audience: "student" };
const scopes = [
  { scope: "spring-2027", customer: "acme" },
  { scope: "promo", customer: "acme" },
  { scope: "theirs", customer: "other" },
];
const lookup = () => scopes;

const ENV = {
  INBOUND_EMAIL_DOMAIN: "in.example.com",
  RESEND_WEBHOOK_SECRET: "whsec_" + Buffer.from("webhook-secret-bytes").toString("base64"),
  RESEND_API_KEY: "re_test",
  REFERRAL_SECRET: "test-secret",
};

describe("reply tokens", () => {
  it("round-trips every kind and audience, and fits an email local part", () => {
    for (const kind of ["question", "contact"] as const) {
      for (const audience of ["student", "team"] as const) {
        const r = { ...ref, kind, audience, scope: kind === "contact" ? "promo" : "spring-2027" };
        const token = signThreadToken(SECRET, r);
        assert.equal(token.length, TOKEN_LENGTH);
        assert.match(token, /^[a-z2-7]+$/);
        assert.ok(`reply+${token}`.length <= 64);
        assert.deepEqual(verifyThreadToken(SECRET, token, lookup), r);
        // Mail systems may change the case of the local part.
        assert.deepEqual(verifyThreadToken(SECRET, token.toUpperCase(), lookup), r);
      }
    }
  });

  it("holds no email or slug", () => {
    const token = signThreadToken(SECRET, ref);
    assert.ok(!token.includes("pat") && !token.includes("spring") && !token.includes("acme"));
  });

  it("refuses a changed token, another secret, another customer, and junk", () => {
    const token = signThreadToken(SECRET, ref);
    for (let i = 0; i < token.length; i++) {
      const c = token[i] === "a" ? "b" : "a";
      const changed = token.slice(0, i) + c + token.slice(i + 1);
      assert.equal(verifyThreadToken(SECRET, changed, lookup), null, `changed at ${i}`);
    }
    assert.equal(verifyThreadToken("another secret", token, lookup), null);
    // The same slug now belonging to another customer: refused.
    assert.equal(verifyThreadToken(SECRET, token, () => [{ scope: "spring-2027", customer: "other" }]), null);
    assert.equal(verifyThreadToken(SECRET, token, () => []), null);
    assert.equal(verifyThreadToken(SECRET, token.slice(1), lookup), null);
    assert.equal(verifyThreadToken(SECRET, token + "a", lookup), null);
    assert.equal(verifyThreadToken(SECRET, "0".repeat(TOKEN_LENGTH), lookup), null);
    assert.throws(() => signThreadToken(SECRET, { ...ref, id: "../x" }));
    assert.throws(() => signThreadToken(SECRET, { ...ref, scope: "Bad Slug" }));
  });

  it("the student's and the team's tokens differ, and don't stand for each other", () => {
    const student = signThreadToken(SECRET, ref);
    const team = signThreadToken(SECRET, { ...ref, audience: "team" });
    assert.notEqual(student, team);
    assert.equal(verifyThreadToken(SECRET, team, lookup)?.audience, "team");
  });

  it("addresses: reply+<token>@<domain>, read back case-insensitively, only on our domain", () => {
    const config = inboundConfig(ENV)!;
    const addr = threadAddress(config, ref);
    assert.match(addr, /^reply\+[a-z2-7]{36}@in\.example\.com$/);
    const token = addr.slice(6, 6 + TOKEN_LENGTH);
    assert.equal(tokenFromAddress(addr, config.domain), token);
    assert.equal(tokenFromAddress(`Course <${addr.toUpperCase()}>`, config.domain), token);
    assert.equal(tokenFromAddress(addr.replace("in.example.com", "example.com"), config.domain), null);
    assert.equal(tokenFromAddress(`other+${token}@in.example.com`, config.domain), null);
  });

  it("without the full setup, Reply-To stays what it was", () => {
    const fallback = "Support <support@example.com>";
    assert.equal(threadReplyTo(ref, fallback, {}), fallback);
    for (const missing of ["INBOUND_EMAIL_DOMAIN", "RESEND_WEBHOOK_SECRET", "RESEND_API_KEY", "REFERRAL_SECRET"]) {
      assert.equal(threadReplyTo(ref, fallback, { ...ENV, [missing]: "" }), fallback, missing);
    }
    assert.equal(threadReplyTo(ref, fallback, { ...ENV, INBOUND_EMAIL_DOMAIN: "not a domain" }), fallback);
    // The Clerk secret key stands in for REFERRAL_SECRET, as for the referral signatures.
    assert.match(threadReplyTo(ref, fallback, { ...ENV, REFERRAL_SECRET: "", CLERK_SECRET_KEY: "sk_test" }), /^reply\+/);
    assert.match(threadReplyTo(ref, fallback, ENV), /^reply\+[a-z2-7]+@in\.example\.com$/);
    assert.equal(threadReplyTo({ ...ref, id: "bad" }, fallback, ENV), fallback);
  });
});

describe("webhook signature (Svix)", () => {
  const key = Buffer.from("webhook-secret-bytes");
  const sign = (id: string, ts: string, body: string, k = key) => createHmac("sha256", k).update(`${id}.${ts}.${body}`).digest("base64");
  const body = '{"type":"email.received","data":{"email_id":"abc"}}';
  const now = 1_800_000_000;
  const ts = String(now);

  it("accepts the right signature, also among several", () => {
    const sig = sign("msg_1", ts, body);
    assert.ok(verifyWebhookSignature(ENV.RESEND_WEBHOOK_SECRET, { id: "msg_1", timestamp: ts, signature: `v1,${sig}` }, body, now));
    assert.ok(verifyWebhookSignature(ENV.RESEND_WEBHOOK_SECRET, { id: "msg_1", timestamp: ts, signature: `v1,${sign("msg_1", ts, body, Buffer.from("old"))} v1,${sig}` }, body, now));
  });

  it("refuses a changed body, id or time, another secret, missing headers and other versions", () => {
    const sig = sign("msg_1", ts, body);
    const check = (h: { id: string | null; timestamp: string | null; signature: string | null }, b = body) => verifyWebhookSignature(ENV.RESEND_WEBHOOK_SECRET, h, b, now);
    assert.equal(check({ id: "msg_1", timestamp: ts, signature: `v1,${sig}` }, body + " "), false);
    assert.equal(check({ id: "msg_2", timestamp: ts, signature: `v1,${sig}` }), false);
    assert.equal(check({ id: "msg_1", timestamp: String(now + 1), signature: `v1,${sig}` }), false);
    assert.equal(check({ id: "msg_1", timestamp: ts, signature: `v1,${sign("msg_1", ts, body, Buffer.from("other"))}` }), false);
    assert.equal(check({ id: null, timestamp: ts, signature: `v1,${sig}` }), false);
    assert.equal(check({ id: "msg_1", timestamp: null, signature: `v1,${sig}` }), false);
    assert.equal(check({ id: "msg_1", timestamp: ts, signature: null }), false);
    assert.equal(check({ id: "msg_1", timestamp: ts, signature: `v2,${sig}` }), false);
    assert.equal(check({ id: "msg_1", timestamp: ts, signature: sig }), false);
    assert.equal(check({ id: "msg_1", timestamp: "abc", signature: `v1,${sig}` }), false);
  });

  it("refuses a timestamp more than 5 minutes away (a replay)", () => {
    const old = String(now - 301);
    assert.equal(verifyWebhookSignature(ENV.RESEND_WEBHOOK_SECRET, { id: "m", timestamp: old, signature: `v1,${sign("m", old, body)}` }, body, now), false);
    const future = String(now + 301);
    assert.equal(verifyWebhookSignature(ENV.RESEND_WEBHOOK_SECRET, { id: "m", timestamp: future, signature: `v1,${sign("m", future, body)}` }, body, now), false);
    const recent = String(now - 299);
    assert.ok(verifyWebhookSignature(ENV.RESEND_WEBHOOK_SECRET, { id: "m", timestamp: recent, signature: `v1,${sign("m", recent, body)}` }, body, now));
  });
});

describe("senders", () => {
  it("parses one strict address, lowercased", () => {
    assert.equal(parseAddress("Pat@Example.com"), "pat@example.com");
    assert.equal(parseAddress('"Pat, Student" <Pat@Example.com>'), "pat@example.com");
    assert.equal(parseAddress("Pat <pat@example.com?bcc=x@example.com>"), null);
    assert.equal(parseAddress("a@example.com, b@example.com"), null);
    assert.equal(parseAddress("not an address"), null);
    assert.equal(parseAddress(undefined), null);
  });

  it("loop protection: the platform's own sending addresses and the inbound domain, not the whole sending domain", () => {
    const env = { EMAIL_FROM_ACME: "Acme Courses <hello@acme.example.com>", EMAIL_FROM_OTHER: "news@other.example.com", ALERTS_EMAIL_FROM: "Alerts <alerts@ops.example.com>" };
    assert.deepEqual(
      [...platformSenderAddresses(env)].sort(),
      ["alerts@activepress.app", "alerts@ops.example.com", "hello@acme.example.com", "hello@activepress.app", "news@other.example.com"]
    );
    for (const from of ["hello@acme.example.com", "Acme <HELLO@acme.example.com>", "news@other.example.com", "alerts@ops.example.com", "hello@activepress.app", "alerts@activepress.app"]) {
      assert.ok(isPlatformSender(from, "in.example.com", env), from);
    }
    assert.ok(isPlatformSender("reply+abc@in.example.com", "in.example.com", env));
    assert.ok(isPlatformSender("x@sub.in.example.com", "in.example.com", env));
    // The customer's team and students on the same domain are people, not loops.
    for (const from of ["teacher@acme.example.com", "pat@acme.example.com", "support@activepress.app", "pat@notin.example.com", "not an address"]) {
      assert.equal(isPlatformSender(from, "in.example.com", env), false, from);
    }
  });
});

describe("auto-replies", () => {
  const h = (o: Record<string, string | string[]>) => normalizeHeaders(o);
  it("drops machine-made emails", () => {
    assert.equal(autoReplyReason(h({ "Auto-Submitted": "auto-replied" }), "Re: hi", "pat@example.com"), "auto-submitted");
    assert.equal(autoReplyReason(h({ Precedence: "bulk" }), "Re: hi", "pat@example.com"), "precedence");
    assert.equal(autoReplyReason(h({ precedence: "auto_reply" }), "Re: hi", "pat@example.com"), "precedence");
    assert.equal(autoReplyReason(h({ "X-Autoreply": "yes" }), "Re: hi", "pat@example.com"), "x-autoreply");
    assert.equal(autoReplyReason(h({ "List-Id": "<list.example.com>" }), "Re: hi", "pat@example.com"), "list");
    assert.equal(autoReplyReason({}, "Out of Office: back Monday", "pat@example.com"), "subject");
    assert.equal(autoReplyReason({}, "Automatic reply: Re: question", "pat@example.com"), "subject");
    assert.equal(autoReplyReason({}, "Автоответ: Re: вопрос", "pat@example.com"), "subject");
    assert.equal(autoReplyReason({}, "Re: hi", "MAILER-DAEMON@example.com"), "sender");
    // A person's reply whose conversation subject mentions the phrase is not a robot.
    assert.equal(autoReplyReason({}, "Re: Will I keep access while I am out of office? (Course)", "pat@example.com"), null);
    assert.equal(autoReplyReason({}, "Re: [Course] Follow-up: я буду в отпуске", "pat@example.com"), null);
    assert.equal(autoReplyReason({}, "[Course] Undeliverable: Re: hi", "pat@example.com"), "subject");
    assert.equal(autoReplyReason(h({ "Auto-Submitted": "no" }), "Out of office: my question", "pat@example.com"), null);
    assert.equal(autoReplyReason({}, "Re: hi", "no-reply@example.com"), "sender");
  });
  it("keeps a person's reply", () => {
    assert.equal(autoReplyReason(h({ "Auto-Submitted": "no", Precedence: "normal" }), "Re: Reply to your question about Investing", "pat@example.com"), null);
    assert.equal(autoReplyReason({}, "Re: what about the office hours?", "pat@example.com"), null);
  });
  it("headers: any case, repeated or as a list", () => {
    assert.deepEqual(normalizeHeaders({ "X-A": "1", "x-b": ["2", "3"] }), { "x-a": ["1"], "x-b": ["2", "3"] });
    assert.deepEqual(normalizeHeaders([{ name: "Auto-Submitted", value: "auto-generated" }]), { "auto-submitted": ["auto-generated"] });
    assert.deepEqual(normalizeHeaders(null), {});
  });
});

describe("quoted history and signatures", () => {
  it("Gmail", () => {
    const text = "Thanks, that helps!\r\nOne more thing: step 3?\r\n\r\nOn Tue, Mar 2, 2027 at 10:15 AM Course Team <reply+abc@in.example.com> wrote:\r\n\r\n> The course team replied to your question.\r\n> Open it here\r\n";
    assert.equal(stripQuoted(text), "Thanks, that helps!\nOne more thing: step 3?");
  });

  it("Gmail, with the attribution wrapped over two lines", () => {
    const text = "Sounds good.\n\nOn Tue, Mar 2, 2027 at 10:15 AM Course Team <\nreply+abc@in.example.com> wrote:\n> old";
    assert.equal(stripQuoted(text), "Sounds good.");
  });

  it("Apple Mail", () => {
    const text = "Got it, thank you.\n\nSent from my iPhone\n\n> On 2 Mar 2027, at 10:15, Course Team <reply+abc@in.example.com> wrote:\n> \n> The course team replied.";
    assert.equal(stripQuoted(text), "Got it, thank you.");
    const desktop = "Yes, Thursday works.\n\nOn Mar 2, 2027, at 10:15 AM, Course Team <reply+abc@in.example.com> wrote:\n\nThe course team replied.";
    assert.equal(stripQuoted(desktop), "Yes, Thursday works.");
  });

  it("Outlook", () => {
    const text =
      "Please see my answer below.\n\n________________________________\nFrom: Pat <pat@example.com>\nSent: Tuesday, March 2, 2027 10:15 AM\nTo: Course Team <reply+abc@in.example.com>\nSubject: Question\n\nWhy is it negative?";
    assert.equal(stripQuoted(text), "Please see my answer below.");
    const noLine = "Answer here.\n\nFrom: Pat <pat@example.com>\nSent: Tuesday, March 2, 2027 10:15 AM\nTo: Team\nSubject: Q\n\nold";
    assert.equal(stripQuoted(noLine), "Answer here.");
    const original = "Answer.\n\n-----Original Message-----\nFrom: Pat\nold";
    assert.equal(stripQuoted(original), "Answer.");
    // A line that merely starts with "From:" isn't a header block.
    assert.equal(stripQuoted("From: the second lesson, the chart.\nIs it right?"), "From: the second lesson, the chart.\nIs it right?");
  });

  it("signature delimiter, > lines, Russian attribution", () => {
    assert.equal(stripQuoted("Thanks!\n-- \nPat Student\nhttps://example.com/me"), "Thanks!");
    assert.equal(stripQuoted("> quoted\nmy answer\n> more quoted\nand more"), "my answer\nand more");
    // Gmail in Russian: no "wrote", just the date, the sender and a colon before the quote.
    assert.equal(stripQuoted("Спасибо!\n\nвт, 2 мар. 2027 г. в 10:15, Course Team <reply+abc@in.example.com>:\n\n> old"), "Спасибо!");
    // Not followed by a quote: kept.
    assert.equal(stripQuoted("Note 1, from <pat@example.com>:\nmy text"), "Note 1, from <pat@example.com>:\nmy text");
    assert.equal(stripQuoted("Спасибо!\n\n2 марта 2027 г., в 10:15, Course Team <reply+abc@in.example.com> написал(а):\n> old"), "Спасибо!");
  });

  it("HTML only: blocks to lines, quotes dropped, entities decoded", () => {
    const html =
      '<html><head><style>p{}</style></head><body><div dir="ltr">Thanks &amp; see you<br>on Monday&nbsp;&lt;3</div><br>' +
      '<div class="gmail_quote"><div dir="ltr">On Tue, Mar 2, 2027 Course Team wrote:<br></div><blockquote class="gmail_quote">The course team replied.<div>inner</div></blockquote></div></body></html>';
    assert.equal(htmlToText(html), "Thanks & see you\non Monday <3");
    const outlook = '<div>My answer</div><div id="divRplyFwdMsg"><b>From:</b> Pat</div><div>old text</div>';
    assert.equal(htmlToText(outlook), "My answer");
  });

  it("HTML only: links keep their destination", () => {
    assert.equal(
      htmlToText('<div>Please use <a href="https://example.com/materials?a=1&amp;b=2">the course materials</a>.</div>'),
      "Please use the course materials (https://example.com/materials?a=1&b=2).",
    );
    assert.equal(htmlToText('<a href="https://example.com/x">https://example.com/x</a>'), "https://example.com/x");
    assert.equal(htmlToText("<a href='mailto:team@example.com'>team@example.com</a>"), "team@example.com");
    assert.equal(htmlToText('<a href="https://example.com/y"></a>'), "https://example.com/y");
    assert.equal(htmlToText('<a href="javascript:alert(1)">click</a>'), "click");
    assert.equal(htmlToText('<a href="#top">top</a>'), "top");
  });

  it("prefers the text part", () => {
    assert.deepEqual(replyBody({ text: "Plain\n\nOn Mon, Mar 1, 2027 X wrote:\n> q", html: "<p>Html</p>" }), { full: "Plain\n\nOn Mon, Mar 1, 2027 X wrote:\n> q", reply: "Plain" });
    assert.equal(replyBody({ text: null, html: "<p>Html</p>" }).reply, "Html");
    assert.equal(replyBody({}).reply, "");
  });
});

describe("the reply record", () => {
  it("an optional via: email, read back; anything else refused", () => {
    const r = { id: "20270303T091500123Z-1", parent: QID, scope: "spring-2027", from: "student", message: "Thanks", at: "2027-03-03T09:15:00.123Z" };
    assert.deepEqual(validateReply(r), r);
    assert.deepEqual(validateReply({ ...r, via: "email" }), { ...r, via: "email" });
    assert.throws(() => validateReply({ ...r, via: "sms" }), /via/);
  });
});
