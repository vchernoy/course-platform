import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { adminGuidesFor } from "../lib/admin-guide";

describe("team guide (lib/admin-guide.ts)", () => {
  let tmp: string;
  const origCwd = process.cwd();
  const put = (rel: string, body: string) => {
    const file = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body, "utf8");
  };
  const admin = (email: string, role: string) => `admins:\n  - email: ${email}\n    assignments:\n      - role: ${role}\n        scope: { type: platform }\n`;
  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "admin-guide-")));
    process.chdir(tmp);
    put(
      "config/sources.yaml",
      "customers:\n  - id: acme\n    sources:\n      - dir: acme-users\n      - dir: acme-courses\n  - id: other\n    sources:\n      - dir: other-users\n"
    );
    put("acme-users/config/admins.yaml", admin("editor@example.com", "editor") + "  - email: viewer@example.com\n    assignments:\n      - role: viewer\n        scope: { type: platform }\n");
    put("acme-courses/content/admin-guide.md", "# Acme status\n\nWorks.\n");
    put("other-users/config/admins.yaml", admin("boss@example.com", "owner"));
    put("other-users/content/admin-guide.md", "# Other status\n");
  });
  afterEach(() => {
    process.chdir(origCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("every admin role of the customer sees its guide, from any of its sources", () => {
    for (const email of ["editor@example.com", "Viewer@Example.com"]) {
      assert.deepEqual(adminGuidesFor(email), [{ customer: "acme", source: "# Acme status\n\nWorks." }]);
    }
  });

  it("never another customer's guide; nothing for non-admins or signed-out visitors", () => {
    assert.deepEqual(adminGuidesFor("boss@example.com").map((g) => g.customer), ["other"]);
    assert.deepEqual(adminGuidesFor("student@example.com"), []);
    assert.deepEqual(adminGuidesFor(undefined), []);
  });

  it("no file: no guide", () => {
    fs.rmSync(path.join(tmp, "acme-courses/content/admin-guide.md"));
    assert.deepEqual(adminGuidesFor("editor@example.com"), []);
  });
});
