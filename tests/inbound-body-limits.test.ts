/**
 * The reply-by-email body helpers (lib/inbound-email.ts) stay fast on large or odd input: the body
 * is cut at MAX_BODY_CHARS before it is parsed, and the parsing is linear in its size.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fullBody, htmlToText, MAX_BODY_CHARS, replyBody, stripQuoted } from "../lib/inbound-email";

// Generous: each of these takes a few milliseconds; the limit only has to tell linear from quadratic.
const LIMIT_MS = 1000;

const bodies: Record<string, (n: number) => string> = {
  "unterminated comments": (n) => "<!--".repeat(n / 4),
  "unterminated style": (n) => "<style>".repeat(Math.floor(n / 7)),
  "unterminated script with attributes": (n) => "<script type=x ".repeat(Math.floor(n / 15)),
  "tags without a closing >": (n) => "<div ".repeat(Math.floor(n / 5)),
  "divs with ids, no >": (n) => '<div id="x" '.repeat(Math.floor(n / 12)),
  "opening divs": (n) => "<div>".repeat(Math.floor(n / 5)),
  "quote divs": (n) => '<div class="gmail_quote">'.repeat(Math.floor(n / 25)),
  "links": (n) => '<a href="https://example.com/a">'.repeat(Math.floor(n / 32)) + "</a>".repeat(Math.floor(n / 128)),
  "links, empty labels": (n) => "<a href=http://x.example/>".repeat(Math.floor(n / 26)) + "</a>".repeat(Math.floor(n / 52)),
  "lone <": (n) => "<".repeat(n),
  "entities": (n) => "&amp".repeat(n / 4),
  "short lines": (n) => "a\n".repeat(n / 2),
  "attribution-like lines": (n) => "1 <a@b.c>:\n\n".repeat(n / 12),
  "blank lines": (n) => "\n".repeat(n),
};

describe("body helpers on large crafted input", () => {
  for (const kib of [128, 450, 2048]) {
    for (const [name, make] of Object.entries(bodies)) {
      it(`${name}, ${kib} KiB`, () => {
        const input = make(kib * 1024);
        const started = process.hrtime.bigint();
        htmlToText(input);
        stripQuoted(input);
        replyBody({ text: input });
        replyBody({ html: input });
        fullBody({ html: input });
        const ms = Number(process.hrtime.bigint() - started) / 1e6;
        assert.ok(ms < LIMIT_MS, `${name} ${kib} KiB took ${ms.toFixed(0)} ms`);
      });
    }
  }
});

describe("the size cap", () => {
  it("reads at most MAX_BODY_CHARS of the text part and of the html part", () => {
    const text = "x".repeat(MAX_BODY_CHARS + 500);
    assert.equal(fullBody({ text }).length, MAX_BODY_CHARS);
    const html = `<p>${"y".repeat(MAX_BODY_CHARS)}</p><p>cut</p>`;
    const full = fullBody({ html });
    assert.ok(full.length <= MAX_BODY_CHARS);
    assert.ok(!full.includes("cut"));
  });

  it("does not split a surrogate pair at the cut", () => {
    const text = "a".repeat(MAX_BODY_CHARS - 1) + "😀";
    const full = fullBody({ text });
    assert.equal(full, "a".repeat(MAX_BODY_CHARS - 1));
  });

  it("leaves a normal email as it was", () => {
    const text = "Thanks!\n\nOn Tue, Mar 2, 2027 at 10:15 AM Acme <a@b.example> wrote:\n> The team replied.";
    assert.deepEqual(replyBody({ text }), { full: text, reply: "Thanks!" });
    assert.equal(htmlToText("<p>Hi <b>there</b></p><blockquote>old</blockquote>"), "Hi there");
  });

  it("keeps the new text of a reply that sits above a large quoted history", () => {
    const text = `My answer.\n\nOn Tue, Mar 2, 2027, Acme wrote:\n${"> old line\n".repeat(20_000)}`;
    assert.equal(replyBody({ text }).reply, "My answer.");
  });
});
