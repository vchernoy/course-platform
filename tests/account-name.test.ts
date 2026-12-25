import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { accountName, cleanName, firstNameOf } from "../lib/account-name";
import { displayNameOf } from "../lib/inbound-email";

describe("names kept next to an email (#400)", () => {
  it("one line, trimmed, without control or direction characters, at most 100 characters", () => {
    assert.equal(cleanName("  Анна \n\t Петрова\u0000 "), "Анна Петрова");
    assert.equal(cleanName("Pat\u202eeeL\u200b"), "PateeL");
    assert.equal(cleanName("<b>Pat</b>"), "<b>Pat</b>"); // text: escaped where it is shown
    assert.equal(cleanName("x".repeat(100_000))!.length, 100);
    // Cut in the middle of an emoji: the half is dropped.
    assert.equal(cleanName(`${"x".repeat(99)}\u{1f600}`), "x".repeat(99));
    assert.equal(cleanName("Pat\ud83d Lee"), "Pat Lee");
    assert.equal(cleanName("Pat\u3164\u3164Lee"), "PatLee");
    // Joiners inside a word stay: Persian and Indic names need them.
    assert.equal(cleanName("\u0639\u0644\u06cc\u200c\u0631\u0636\u0627"), "\u0639\u0644\u06cc\u200c\u0631\u0636\u0627");
    // Only characters that show nothing, some of them letters by Unicode (Hangul fillers).
    for (const invisible of ["\u3164", "\uffa0", "\u115f\u1160", "\u200c\u200d", "\u2800", "\u{e0041}"]) assert.equal(cleanName(invisible), undefined, invisible.codePointAt(0)!.toString(16));
    for (const none of [undefined, null, 7, {}, "", "  ", "\u0000\u202e", "---", "pat@example.com", "Pat <pat@example.com>", "https://evil.example", "www.evil.example"]) assert.equal(cleanName(none), undefined, String(none));
  });

  it("an account's name: first and last, else the full name; never the email or the username", () => {
    assert.equal(accountName({ firstName: " Ann ", lastName: "Lee" }), "Ann Lee");
    assert.equal(accountName({ firstName: null, lastName: "Lee" }), "Lee");
    assert.equal(accountName({ firstName: "", lastName: null, fullName: "Ann Lee" }), "Ann Lee");
    assert.equal(accountName({ firstName: "ann@example.com", lastName: null }), undefined);
    const user = { firstName: null, lastName: null, fullName: null, username: "ann@example.com", emailAddresses: [{ emailAddress: "ann@example.com" }] };
    assert.equal(accountName(user), undefined);
    assert.equal(accountName(null), undefined);
  });

  it("a first name for emails: nothing that could read as a link, an address or a template tag", () => {
    assert.equal(firstNameOf("Ann-Marie O'Neil"), "Ann-Marie");
    assert.equal(firstNameOf("J. R. Smith"), "J.");
    for (const none of [undefined, "", "evil.example Pat", "{{name}} Pat", "a/b", "<Pat>", "\u115f Pat"]) assert.equal(firstNameOf(none), undefined, String(none));
  });

  it("the display name of an email's From line, decoded; nothing when there is none or it can't be read", () => {
    assert.equal(displayNameOf("Pat Lee <pat@example.com>"), "Pat Lee");
    assert.equal(displayNameOf('"Lee, \\"Pat\\"" <pat@example.com>'), 'Lee, "Pat"');
    assert.equal(displayNameOf(`=?UTF-8?B?${Buffer.from("Анна ").toString("base64")}?= =?utf-8?Q?=D0=9B=D0=B8_X?= <pat@example.com>`), "Анна Ли X");
    for (const none of ["pat@example.com", "<pat@example.com>", '"pat@example.com" <pat@example.com>', "=?x-unknown?B?AAAA?= <pat@example.com>", `${"x".repeat(600)} <pat@example.com>`, undefined, 7])
      assert.equal(displayNameOf(none), undefined, String(none).slice(0, 40));
    // An encoded line break can't start a second line.
    assert.equal(displayNameOf("=?utf-8?Q?Pat=0D=0ABcc:_x?= <pat@example.com>"), "Pat Bcc: x");
  });
});
