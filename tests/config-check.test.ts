import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkCustomerConfig, maskEmails } from "../lib/config-check";

describe("build-time config check (lib/config-check.ts)", () => {
  let tmp: string;
  const origCwd = process.cwd();
  const put = (rel: string, body: string) => {
    const file = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body, "utf8");
  };
  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "config-check-")));
    process.chdir(tmp);
    put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - dir: acme-users\n");
    put("acme-users/config/admins.yaml", "admins:\n  - email: owner@example.com\n    assignments:\n      - role: owner\n        scope: { type: platform }\n");
    put("acme-users/config/students.yaml", "students:\n  - email: student@example.com\n    offerings: [c]\n");
    put("acme-users/config/discounts.yaml", "discounts:\n  - id: winter\n    label: Winter\n    code: WINTER10\n    percent: 10\n");
  });
  afterEach(() => {
    process.chdir(origCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("good files pass", () => {
    assert.deepEqual(checkCustomerConfig("acme"), []);
  });

  it("an offering scope without a slug fails, naming the file and the entry", () => {
    put("acme-users/config/admins.yaml", "admins:\n  - email: owner@example.com\n    assignments:\n      - role: owner\n        scope: { type: offering }\n");
    const problems = checkCustomerConfig("acme");
    assert.equal(problems.length, 1);
    assert.match(problems[0]!, /^acme admins\.yaml: .*scope\.slug is required when type is offering/);
    assert.ok(!problems[0]!.includes(tmp), "no absolute paths");
  });

  it("each file is checked on its own: bad students and discounts both reported", () => {
    put("acme-users/config/students.yaml", "students:\n  - offerings: [c]\n");
    put("acme-users/config/discounts.yaml", "discounts:\n  - id: winter\n    percent: 500\n");
    const problems = checkCustomerConfig("acme");
    assert.deepEqual(problems.map((p) => p.split(":")[0]), ["acme students.yaml", "acme discounts.yaml"]);
  });

  it("broken YAML fails too", () => {
    put("acme-users/config/admins.yaml", "admins:\n  - email: [unclosed\n");
    assert.equal(checkCustomerConfig("acme").length, 1);
  });

  it("masks email addresses in messages", () => {
    assert.equal(maskEmails("bad entry jane.doe@gmail.com here"), "bad entry j…@gmail.com here");
  });
});
