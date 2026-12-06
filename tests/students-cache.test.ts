import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

/*
 * Access checks call loadStudentsForCustomer several times per page; React's `cache` makes one
 * server render read the students files once (lib/students.ts). Outside a render every call reads
 * again, so edits on disk and freshly written records count at once (see household.test.ts).
 */
describe("students loaders: one read per server render", () => {
  it("5 access checks in one render read students.yaml once; outside a render, every time", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "students-cache-"));
    const put = (p: string, s: string) => {
      fs.mkdirSync(path.dirname(path.join(tmp, p)), { recursive: true });
      fs.writeFileSync(path.join(tmp, p), s);
    };
    try {
      put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - dir: acme-content\n      - dir: acme-users\n");
      put("acme-users/config/students.yaml", "students:\n  - email: a@x.com\n    offerings: [c]\n");
      put("acme-content/content/offerings/c/offering.yaml", "title: C\nformat: course\nmodules: []\n");
      const root = process.cwd();
      const r = spawnSync(path.join(root, "node_modules", ".bin", "tsx"), ["--tsconfig", path.join(root, "tsconfig.json"), path.join(root, "tests/fixtures/students-render-cache.mts")], {
        cwd: tmp,
        encoding: "utf8",
        env: { ...process.env, NODE_OPTIONS: "--conditions=react-server", CP_LIB_STUDENTS: path.join(root, "lib/students.ts") },
      });
      assert.equal(r.status, 0, r.stderr);
      const out = JSON.parse(r.stdout.trim().split("\n").pop()!);
      assert.deepEqual(out, { inRender: 1, outside: 5, rendered: true, outsideAllowed: true });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
