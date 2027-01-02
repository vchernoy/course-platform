import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { inspect } from "node:util";
import yaml from "yaml";
import { parseYaml, parseYamlDocument, yamlError } from "../lib/parse-yaml";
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
      // The message goes on after the line break, with the rest of the secret and the place.
      ['"\\Us3\n  cret99"', "Invalid escape sequence at line 2, column 12:"],
      ['"\\Us3\r\n  cret99"', "Invalid escape sequence at line 2, column 12:"],
      ["*s3\u2028cret", "Unresolved alias (the anchor must be set before the alias)"],
      ["\n  ? [&s3\u2028cret a]\n  : 1", "Anchor must not contain whitespace or control characters"],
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

  it("the place is the parser's, not one that the file names", () => {
    assert.equal(yamlErrorText(thrownBy('!!omap\n- "k at line 998, column 877\\nz": 1\n- "k at line 998, column 877\\nz": 2\n')), "Ordered maps must not include duplicate keys at line 1, column 1:");
  });

  it("a directive that isn't one", () => {
    assert.equal(yamlErrorText(thrownBy("%YAML s3cret\n---\na: 1\n")), "Unsupported YAML version at line 1, column 7:");
  });

  it("leaves every other error to its caller", () => {
    for (const e of [new Error("offering.yaml: title: missing"), new ReferenceError("x is not defined: y"), new Error("Invalid escape sequence \\Us3cret"), "text", null]) assert.equal(yamlErrorText(e), null);
    assert.equal(fileErrorText(new Error("offering.yaml: title: missing")), "offering.yaml: title: missing");
    assert.equal(fileErrorText("text"), "text");
  });
});

describe("parseYaml", () => {
  it("throws an error that repeats nothing of the file, whoever logs or passes it on", () => {
    for (const text of ['passcode: "s3cret', "passcode: *s3cret", 'passcode: "\\Us3cret"']) {
      const thrown = [() => parseYaml(text), () => { throw yamlError(yaml.parseDocument(text).errors[0] ?? thrownBy(text)); }].map((run) => {
        try {
          run();
        } catch (e) {
          return e as Error;
        }
      });
      for (const e of thrown) {
        assert.equal(e!.name, "YAMLParseError");
        assert.equal(e!.message, yamlErrorText(thrownBy(text)));
        assert.equal(yamlErrorText(e), e!.message);
        assert.doesNotMatch(inspect(e), /s3cret/);
      }
    }
    const other = new TypeError("x");
    assert.equal(yamlError(other), other);
  });

  it("prints nothing about what it reads, in the values or in the tree", async () => {
    const printed: unknown[] = [];
    const listen = (w: unknown) => printed.push(w);
    process.on("warning", listen);
    const emit = process.emitWarning;
    process.emitWarning = ((w: unknown) => printed.push(w)) as typeof process.emitWarning;
    try {
      for (const value of ["!s3cret", "{{s3cret}}", "&s3: x"]) {
        parseYaml(`passcode: ${value}\n`);
        parseYamlDocument(`passcode: ${value}\n`).toJS();
      }
      assert.deepEqual(printed, []);
    } finally {
      process.emitWarning = emit;
      process.off("warning", listen);
    }
  });

  it("reads every file: nothing else calls the parser", () => {
    const sources = ["lib", "app", "scripts", "components"].flatMap((dir) => fs.readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => /\.[cm]?tsx?$/.test(f)).map((f) => `${dir}/${f}`));
    assert.ok(sources.length > 300);
    const direct = sources.filter((file) => file !== "lib/parse-yaml.ts" && /\byaml\.parse|^import [^;]*\bparse\w*[^;]* from "yaml"/im.test(fs.readFileSync(file, "utf8")));
    assert.deepEqual(direct, []);
  });
});
