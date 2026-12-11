import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseMessengerLink } from "../lib/messenger";
import { validateSiteContent } from "../lib/sites";

describe("Messenger link", () => {
  it("accepts m.me links, with or without https and ?ref", () => {
    assert.equal(parseMessengerLink("m.me/ExamplePage?ref=Support"), "https://m.me/ExamplePage?ref=Support");
    assert.equal(parseMessengerLink(" https://m.me/Example.Page "), "https://m.me/Example.Page");
    assert.equal(parseMessengerLink("http://m.me/ExamplePage/"), "https://m.me/ExamplePage");
  });

  it("refuses anything else", () => {
    for (const bad of [
      "https://evil.example/ExamplePage",
      "https://m.me.evil.example/x",
      "https://m.me/",
      "https://m.me/a/b",
      "https://m.me/Page?ref=<x>",
      "https://m.me/Page?other=1",
      "https://user@m.me/Page",
      "javascript:alert(1)",
      42,
    ]) assert.equal(parseMessengerLink(bad), null, String(bad));
  });

  it("is a site.yaml setting", () => {
    const base = { title: "T", navigation: [{ title: "Home", page: "index" }] };
    assert.equal(validateSiteContent({ ...base, messenger: "m.me/ExamplePage" }).messenger, "https://m.me/ExamplePage");
    assert.throws(() => validateSiteContent({ ...base, messenger: "https://evil.example" }), /messenger/);
  });
});
