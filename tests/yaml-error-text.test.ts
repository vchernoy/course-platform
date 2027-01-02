import assert from "node:assert/strict";
import { describe, it } from "node:test";
import yaml from "yaml";
import { fileErrorText, yamlErrorText } from "../lib/yaml-error-text";

/** What a file that isn't YAML makes the parser throw. */
function thrownBy(text: string): unknown {
  try {
    yaml.parse(text);
  } catch (e) {
    return e;
  }
  throw new Error(`this is YAML: ${text}`);
}

describe("yamlErrorText", () => {
  it("says what is wrong and where, and repeats nothing of the file", () => {
    for (const [value, text] of [
      ["*s3cret", "Unresolved alias (the anchor must be set before the alias)"],
      ["!s3cret! x", "The tag has no suffix at line 2, column 11:"],
      ['"\\Us3cret99"', "Invalid escape sequence at line 2, column 12:"],
      ['"\\Us3\n  cret99"', "Invalid escape sequence"], // The place is on the next line of the message, after the rest of the secret.
      ['"s3cret" x', "Unexpected scalar at node end at line 2, column 20:"],
      ["|s3cret\n  text", "Block scalar header includes extra characters at line 2, column 12:"],
      ['{ a: b, "c" "s3cret" }', "Missing , or : between flow map items at line 2, column 23:"],
    ] as const) {
      const e = thrownBy(`title: Course\npasscode: ${value}\n`);
      assert.match((e as Error).message, /s3/, "the parser's own message holds it");
      assert.equal(yamlErrorText(e), text);
      assert.equal(fileErrorText(e), text);
    }
  });

  it("leaves every other error to its caller", () => {
    for (const e of [new Error("offering.yaml: title: missing"), new ReferenceError("x is not defined: y"), "text", null]) assert.equal(yamlErrorText(e), null);
    assert.equal(fileErrorText(new Error("offering.yaml: title: missing")), "offering.yaml: title: missing");
    assert.equal(fileErrorText("text"), "text");
  });
});
