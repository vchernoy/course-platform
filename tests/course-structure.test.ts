import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import yaml from "yaml";
import { describeOfferingSize, findLessonModule, validateOfferingContent } from "../lib/offerings";
import { validateVideosContent } from "../lib/offering-videos";
import { validateResourcesContent } from "../lib/offering-resources";

const base = (modules: unknown[]) => ({ title: "T", format: "course", modules });
const page = (slug: string) => ({ slug, title: slug });

describe("live-lesson module fields", () => {
  it("parses date (string or YAML date), description and video", () => {
    const o = validateOfferingContent(
      yaml.parse(`title: T\nformat: course\nmodules:\n  - slug: l1\n    title: Lesson 1\n    date: 2027-01-10\n    description: Accounts\n    video: lesson-01-recording\n    lessons:\n      - {slug: a, title: A}\n  - slug: l2\n    title: Lesson 2\n    date: "2027-01-17"\n    lessons:\n      - {slug: b, title: B}\n`)
    );
    assert.deepEqual(o.modules[0], { slug: "l1", title: "Lesson 1", lessons: [{ slug: "a", title: "A" }], date: "2027-01-10", description: "Accounts", video: "lesson-01-recording" });
    assert.equal(o.modules[1]!.date, "2027-01-17");
    assert.equal(o.modules[1]!.video, undefined);
  });

  it("rejects bad module fields", () => {
    const mod = (extra: object) => base([{ slug: "l1", title: "L", lessons: [page("a")], ...extra }]);
    assert.throws(() => validateOfferingContent(mod({ date: "Jan 10" })), /date must be a real date/);
    assert.throws(() => validateOfferingContent(mod({ date: "2027-02-30" })), /date must be a real date/);
    assert.throws(() => validateOfferingContent(mod({ video: "Bad Id!" })), /video must be an asset id/);
    assert.throws(() => validateOfferingContent(mod({ description: "" })), /description must be a non-empty string/);
  });

  it("finds a page's module and whether it is the module's first page", () => {
    const o = validateOfferingContent(base([{ slug: "l1", title: "L1", video: "r1", lessons: [page("a"), page("b")] }, { slug: "l2", title: "L2", lessons: [page("c")] }]));
    assert.deepEqual(findLessonModule(o, "a") && { i: findLessonModule(o, "a")!.index, first: findLessonModule(o, "a")!.isFirstPage }, { i: 0, first: true });
    assert.equal(findLessonModule(o, "b")!.isFirstPage, false);
    assert.equal(findLessonModule(o, "c")!.module.slug, "l2");
    assert.equal(findLessonModule(o, "zz"), null);
  });

  it("describes size as live lessons and pages", () => {
    assert.equal(describeOfferingSize(validateOfferingContent(base([{ slug: "l1", title: "L", lessons: [page("a")] }]))), "1 lesson");
    assert.equal(
      describeOfferingSize(validateOfferingContent(base([1, 2, 3].map((n) => ({ slug: `l${n}`, title: "L", lessons: n === 1 ? [page("a"), page("b"), page("c")] : [page(`p${n}a`), page(`p${n}b`)] }))))),
      "3 lessons · 7 pages"
    );
  });
});

describe("npm run new-offering", () => {
  const tsx = path.join(process.cwd(), "node_modules", ".bin", "tsx");
  const script = path.join(process.cwd(), "scripts", "new-offering.ts");
  const run = (args: string[]) => spawnSync(tsx, [script, ...args], { cwd: process.cwd(), encoding: "utf8" });

  it("creates a 9-lesson course with weekly session dates in another content repo", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "new-offering-"));
    try {
      const r = run(["spring-2027", "--title", 'Investing "foundations" $& $$', "--start", "2027-03-01", "--description", "Nine live lessons $1 $'", "--to", root]);
      assert.equal(r.status, 0, r.stderr);
      const dir = path.join(root, "content/offerings/spring-2027");
      const o = validateOfferingContent(yaml.parse(fs.readFileSync(path.join(dir, "offering.yaml"), "utf8")));
      assert.equal(o.title, 'Investing "foundations" $& $$');
      assert.equal(o.description, "Nine live lessons $1 $'");
      assert.equal(o.modules.length, 9);
      assert.equal(o.startDate, "2027-03-01");
      assert.equal(o.endDate, "2027-04-26");
      assert.deepEqual(o.modules.slice(0, 2).map((m) => m.date), ["2027-03-01", "2027-03-08"]);
      assert.equal(o.modules[8]!.video, "lesson-09-recording");
      for (const m of o.modules) for (const l of m.lessons) assert.ok(fs.existsSync(path.join(dir, m.slug, `${l.slug}.mdx`)), `${m.slug}/${l.slug}.mdx`);
      // The lesson page loads videos.yaml for every page; a fresh course must parse (Codex P1 on #33).
      assert.deepEqual(validateVideosContent(yaml.parse(fs.readFileSync(path.join(dir, "videos.yaml"), "utf8"))), {});
      assert.deepEqual(validateResourcesContent(yaml.parse(fs.readFileSync(path.join(dir, "resources.yaml"), "utf8"))), {});
      assert.ok(!fs.existsSync(path.join(dir, "README.md")));
      assert.equal(describeOfferingSize(o), "9 lessons");

      const again = run(["spring-2027", "--title", "X", "--to", root]);
      assert.notEqual(again.status, 0);
      assert.match(again.stderr, /already exists/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("works without dates and rejects bad input", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "new-offering-"));
    try {
      assert.equal(run(["undated", "--title", "Undated", "--to", root]).status, 0);
      const o = validateOfferingContent(yaml.parse(fs.readFileSync(path.join(root, "content/offerings/undated/offering.yaml"), "utf8")));
      assert.equal(o.startDate, undefined);
      assert.equal(o.modules[0]!.date, undefined);
      assert.notEqual(run(["Bad Slug", "--title", "x", "--to", root]).status, 0);
      assert.notEqual(run(["ok-slug", "--to", root]).status, 0);
      assert.notEqual(run(["ok-slug", "--title", "x", "--start", "March", "--to", root]).status, 0);
      // Impossible calendar dates are refused up front and leave nothing behind (Codex P2 on #33).
      for (const bad of ["2027-02-29", "2027-13-01", "2027-04-31"]) {
        const r = run(["ok-slug", "--title", "x", "--start", bad, "--to", root]);
        assert.notEqual(r.status, 0, bad);
        assert.match(r.stderr, /real date/);
      }
      assert.ok(!fs.existsSync(path.join(root, "content/offerings/ok-slug")));
      assert.equal(run(["ok-slug", "--title", "x", "--start", "2028-02-29", "--to", root]).status, 0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
