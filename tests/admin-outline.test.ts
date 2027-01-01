import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import yaml from "yaml";
import { loadOutline, planOutline, STARTER_LESSON_PAGE_MDX } from "../lib/admin-outline";
import { applyContentChanges, CONTENT_CHANGED_MSG, writeContentChanges } from "../lib/drafts/content-changes";
import { loadOffering, validateOfferingContent } from "../lib/offerings";
import { newLessonProblem, newPageProblem, outlineChanges, outlineProblem, parseOutline, type OutlineLesson } from "../lib/outline";
import { FakeGitRepo } from "./fake-git-repo";

/** An offering.yaml with comments, unusual spacing and fields the outline doesn't touch. */
const COURSE = `# Notes for the team
title: "The course" # shown everywhere
format: course
startDate: 2027-05-01
endDate: 2027-07-01
opensBeforeLive: 1h
enrollment: { status: open, amount: 480 }
householdSeats: 2
modules:
  # the start
  - slug: one
    title: "Lesson 1 · Basics"
    module: Part A
    live: { at: "2027-05-01T09:00:00-07:00", duration: 2h, zoom: { url: https://zoom.us/j/1 } }
    video: one-recording
    lessons:
      - { slug: one-intro, title: Intro }
      # the numbers
      - { slug: one-numbers, title: Numbers, opensAt: 2027-05-02 } # after class

  # the second week
  - slug: two
    title: Lesson 2
    draft: true # until June
    lessons:
      - slug: two-intro
        title: Overview
        draft: true
        opensAt: 2027-06-08

# the end
`;

describe("saving a course's outline", () => {
  const cwd = process.cwd();
  const vercel = process.env.VERCEL;
  let dir: string;
  const file = (rel: string) => path.join(dir, "content/offerings/c", rel);
  const put = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  const course = (text = COURSE) => put("content/offerings/c/offering.yaml", text);
  const read = (rel = "offering.yaml") => fs.readFileSync(file(rel), "utf8");
  const outline = () => loadOutline("c").outline;
  const plan = (after: unknown, hash = loadOutline("c").hash) => planOutline("c", parseOutline(after)!, hash);
  const save = (change: (o: OutlineLesson[]) => OutlineLesson[] | void) => {
    const o = outline();
    const p = plan(change(o) ?? o);
    return p.ok ? writeContentChanges(file(""), p.changes) : p;
  };
  const refused = (change: (o: OutlineLesson[]) => OutlineLesson[] | void, why: RegExp) => {
    const before = read();
    const r = save(change);
    assert.equal(r.ok, false);
    assert.match(r.ok ? "" : r.error, why);
    assert.equal(read(), before);
  };

  beforeEach(() => {
    delete process.env.VERCEL;
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "outline-")));
    put("config/sources.yaml", "customers:\n  - id: demo\n    sources: [{self: true}]\n");
    course();
    for (const p of ["one/one-intro", "one/one-numbers", "two/two-intro"]) put(`content/offerings/c/${p}.mdx`, "Text.\n");
    process.chdir(dir);
  });
  afterEach(() => {
    process.chdir(cwd);
    if (vercel !== undefined) process.env.VERCEL = vercel;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("reads the outline with what is hidden", () => {
    assert.deepEqual(outline().map((l) => [l.slug, l.hidden, Boolean(l.live), l.pages.map((p) => [p.slug, p.title, p.hidden])]), [
      ["one", false, true, [["one-intro", "Intro", false], ["one-numbers", "Numbers", false]]],
      ["two", true, false, [["two-intro", "Overview", true]]],
    ]);
  });

  it("a new page and a new lesson: files and entries, always hidden, whatever the browser says", () => {
    assert.deepEqual(
      save((o) => {
        o[0]!.pages.splice(1, 0, { slug: "one-homework", title: " Homework:  part 1 ", hidden: false, isNew: true });
        o.push({ slug: "three", title: "Lesson 3", hidden: false, isNew: true, pages: [{ slug: "three-overview", title: "Overview", hidden: false, isNew: true }] });
      }),
      { ok: true }
    );
    assert.equal(
      read(),
      COURSE.replace("      # the numbers\n", '      - { slug: one-homework, title: "Homework: part 1", draft: true }\n      # the numbers\n').replace(
        "        opensAt: 2027-06-08\n",
        "        opensAt: 2027-06-08\n  - slug: three\n    title: Lesson 3\n    draft: true\n    lessons:\n      - slug: three-overview\n        title: Overview\n"
      )
    );
    assert.equal(read("one/one-homework.mdx"), STARTER_LESSON_PAGE_MDX);
    assert.equal(read("three/three-overview.mdx"), STARTER_LESSON_PAGE_MDX);
    const lessons = validateOfferingContent(yaml.parse(read())).modules;
    assert.deepEqual([lessons[0]!.lessons[1]!.draft, lessons[2]!.draft], [true, true]);
  });

  it("titles, hiding and opening change only their own words", () => {
    assert.deepEqual(
      save((o) => {
        o[0]!.title = "Lesson 1: Start";
        o[0]!.pages[1]!.hidden = true;
        o[1]!.hidden = false;
        o[1]!.pages[0]!.title = "First steps";
      }),
      { ok: true }
    );
    assert.equal(
      read(),
      COURSE.replace('"Lesson 1 · Basics"', '"Lesson 1: Start"')
        .replace("opensAt: 2027-05-02 }", "opensAt: 2027-05-02, draft: true }")
        .replace("    draft: true # until June\n", "")
        .replace("title: Overview", "title: First steps")
    );
  });

  it("a new order moves each entry with its fields and comments, and no file", () => {
    assert.deepEqual(save((o) => [o[1]!, { ...o[0]!, pages: [...o[0]!.pages].reverse() }]), { ok: true });
    const after = yaml.parse(read()) as { modules: { slug: string; lessons: { slug: string }[] }[] };
    const before = yaml.parse(COURSE) as typeof after;
    assert.deepEqual(after, { ...before, modules: [before.modules[1], { ...before.modules[0], lessons: [...before.modules[0]!.lessons].reverse() }] });
    for (const comment of ["# Notes for the team", "# shown everywhere", "# the start", "# the numbers", "# after class", "# the second week", "# until June", "# the end"]) assert.ok(read().includes(comment), comment);
    // And back again.
    assert.deepEqual(save((o) => [{ ...o[1]!, pages: [...o[1]!.pages].reverse() }, o[0]!]), { ok: true });
    assert.deepEqual(yaml.parse(read()), before);
  });

  it("everything at once, in the lessons/pages spelling and with Windows line endings", () => {
    const text = "title: T\r\nformat: course\r\nlessons:\r\n- slug: a\r\n  title: A\r\n  pages:\r\n  - slug: a1\r\n    title: A1\r\n- slug: b # second\r\n  title: B\r\n  pages:\r\n  - slug: b1\r\n    title: B1\r\n";
    course(text);
    put("content/offerings/c/a/a1.mdx", "x\n");
    put("content/offerings/c/b/b1.mdx", "x\n");
    assert.deepEqual(save((o) => [{ ...o[1]!, title: "Bee", pages: [...o[1]!.pages, { slug: "b2", title: "B2", hidden: true, isNew: true }] }, { ...o[0]!, hidden: true }]), { ok: true });
    assert.equal(
      read(),
      "title: T\r\nformat: course\r\nlessons:\r\n- slug: b # second\r\n  title: Bee\r\n  pages:\r\n  - slug: b1\r\n    title: B1\r\n  - slug: b2\r\n    title: B2\r\n    draft: true\r\n- slug: a\r\n  title: A\r\n  pages:\r\n  - slug: a1\r\n    title: A1\r\n  draft: true\r\n"
    );
  });

  it("a renamed page whose file repeats its title loses that heading, so the old title doesn't show", () => {
    put("content/offerings/c/one/one-intro.mdx", "# Intro\n\nText.\n\n# Intro\n");
    put("content/offerings/c/one/one-numbers.mdx", "# Something else\n\nText.\n");
    assert.deepEqual(save((o) => void ((o[0]!.pages[0]!.title = "Hello"), (o[0]!.pages[1]!.title = "Sums"))), { ok: true });
    assert.equal(read("one/one-intro.mdx"), "Text.\n\n# Intro\n");
    assert.equal(read("one/one-numbers.mdx"), "# Something else\n\nText.\n");
  });

  it("lists the files its change relies on: renamed and opened pages, not hidden or moved ones", () => {
    const paths = (change: (o: OutlineLesson[]) => OutlineLesson[] | void) => {
      const o = outline();
      const p = plan(change(o) ?? o);
      assert.ok(p.ok);
      return p.changes.map((c) => [c.path, c.before === null ? "new" : c.before === c.after ? "same" : "changed"]);
    };
    const yamlChange = ["offering.yaml", "changed"];
    assert.deepEqual(paths((o) => void (o[0]!.pages[0]!.title = "Hello")), [["one/one-intro.mdx", "same"], yamlChange]);
    assert.deepEqual(paths((o) => void ((o[1]!.hidden = false), (o[1]!.pages[0]!.hidden = false))), [["two/two-intro.mdx", "same"], yamlChange]);
    assert.deepEqual(paths((o) => void (o[0]!.hidden = true)), [yamlChange]);
    assert.deepEqual(paths((o) => [...o].reverse()), [yamlChange]);
    assert.deepEqual(paths((o) => void (o[0]!.title = "First")), [yamlChange]);
  });

  it("nothing can disappear, change its slug or go to another lesson", () => {
    const gone = /isn't the outline of this course any more/;
    refused((o) => [o[0]!], gone);
    refused((o) => void o[0]!.pages.pop(), gone);
    refused((o) => void (o[0]!.pages[0]!.slug = "renamed"), gone);
    refused((o) => void (o[0]!.slug = "renamed"), gone);
    refused((o) => void o[1]!.pages.push(o[0]!.pages.pop()!), gone);
    refused((o) => void o[1]!.pages.push(o[1]!.pages[0]!), gone);
    refused((o) => [...o, o[0]!], gone);
    refused((o) => void o.push({ slug: "three", title: "T", hidden: true, isNew: true, pages: [o[0]!.pages[0]!] }), gone);
  });

  it("refuses titles and addresses that can't work, and an address that is taken", () => {
    const page = (slug: string, title = "T") => (o: OutlineLesson[]) => void o[0]!.pages.push({ slug, title, hidden: true, isNew: true });
    const lesson = (slug: string, pages = [{ slug: "new-page", title: "T", hidden: true, isNew: true }]) => (o: OutlineLesson[]) => void o.push({ slug, title: "T", hidden: true, isNew: true, pages });
    for (const slug of ["../two/x", "A", "a/b", "", "a--b", "x".repeat(121), "one.mdx"]) {
      refused(page(slug), /can't be an address/);
      refused(lesson(slug), /can't be an address/);
    }
    for (const slug of ["help", "search", "calendar", "telegram", "live"]) refused(page(slug), /used by the course itself/);
    refused(lesson("assets"), /used by the course itself/);
    refused(page("two-intro"), /already used/);
    refused(lesson("two"), /already used/);
    refused(lesson("three", []), /at least one page/);
    refused(page("ok", "  "), /needs a title/);
    refused((o) => void (o[0]!.title = "x".repeat(241)), /longer than 240/);
    refused(() => undefined, /nothing to save/);
    // Files that offering.yaml doesn't list aren't overwritten.
    put("content/offerings/c/one/old.mdx", "Old text.\n");
    put("content/offerings/c/spare/readme.txt", "x");
    refused(page("old"), /already has a file one\/old\.mdx/);
    refused(lesson("spare"), /already has a folder "spare"/);
    assert.equal(newPageProblem(outline(), "fine"), null);
    assert.equal(newLessonProblem(outline(), "fine"), null);
  });

  it("a file that can't be edited faithfully is left alone", () => {
    for (const text of [
      // A title shared through an alias: changing it would change another page's title, or the description.
      "title: T\nformat: course\nmodules:\n  - slug: one\n    title: One\n    lessons: [{ slug: one-intro, title: &t Intro }, { slug: one-more, title: *t }]\n",
      "title: T\nformat: course\nmodules:\n  - slug: one\n    title: One\n    lessons: [{ slug: one-intro, title: &t Intro }]\ndescription: *t\n",
    ]) {
      course(text);
      refused((o) => void (o[0]!.pages[0]!.title = "New"), /by hand/);
    }
  });

  it("a file with an unknown key or a slug twice has no outline; a save says why and changes nothing", () => {
    const { outline: mine, hash } = loadOutline("c");
    mine[0]!.title = "New";
    for (const [text, why] of [
      [COURSE.replace("draft: true # until June", "drafts: true"), "offering.yaml: modules[1].drafts is not a module setting (did you mean draft?)"],
      [COURSE.replace("slug: two-intro", "slug: one-intro"), 'offering.yaml: modules[1].lessons[0].slug "one-intro" is already the slug of modules[0].lessons[0]; each page of a course needs its own, whichever lesson it is in'],
    ] as const) {
      course(text);
      assert.throws(() => loadOutline("c"), { message: why });
      assert.deepEqual(plan(mine, hash), { ok: false, error: why });
      assert.equal(read(), text);
    }
    // The editor in the browser asks the same of the outline it was given.
    const page = (slug: string) => ({ slug, title: slug, hidden: false });
    const twice = [{ ...page("one"), pages: [page("p")] }, { ...page("two"), pages: [page("p")] }];
    assert.match(outlineProblem(twice, twice)!, /same slug. Correct offering.yaml by hand/);
  });

  it("an outline made from another version of the file is refused, also when only one part changed", () => {
    const mine = loadOutline("c");
    assert.deepEqual(save((o) => void (o[0]!.title = "Theirs")), { ok: true });
    mine.outline[1]!.title = "Mine";
    const r = plan(mine.outline, mine.hash);
    assert.equal(r.ok, false);
    assert.match(r.ok ? "" : r.error, /Reload the page/);
    // Two saves planned from the same version at once: the second finds other files.
    const now = loadOutline("c");
    const plans = ["A", "B"].map((title) => plan([{ ...now.outline[0]!, title }, now.outline[1]!], now.hash));
    const results = plans.map((p) => (p.ok ? writeContentChanges(file(""), p.changes) : p));
    assert.deepEqual(results.map((x) => x.ok), [true, false]);
    assert.equal(outline()[0]!.title, "A");
  });

  it("on the live site: one commit with the page files and offering.yaml; a second click makes no second one", async () => {
    const env = { GITHUB_TOKEN_PUBLISH_ACME: "t0ken" };
    put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - repo: acme/course\n        publish: { tokenEnv: GITHUB_TOKEN_PUBLISH_ACME }\n");
    fs.mkdirSync(path.join(dir, "external-content/acme/acme-course"), { recursive: true });
    fs.renameSync(path.join(dir, "content"), path.join(dir, "external-content/acme/acme-course/content"));
    const at = "content/offerings/c";
    const repo = new FakeGitRepo({ [`${at}/offering.yaml`]: COURSE, [`${at}/one/one-intro.mdx`]: "Text.\n", "config/admins.yaml": "admins: []\n" });
    const o = outline();
    o[1]!.pages.push({ slug: "two-more", title: "More", hidden: true, isNew: true });
    const p = plan(o);
    assert.ok(p.ok);
    const apply = () => applyContentChanges("offerings", "c", p.changes, "m", { fetch: repo.fetch, env });
    assert.deepEqual(await Promise.all([apply(), apply()]), [{ ok: true, live: "next-deploy" }, { ok: true, live: "next-deploy" }]);
    assert.equal(repo.log.length, 1);
    assert.deepEqual(Object.keys(repo.files).sort(), ["config/admins.yaml", `${at}/offering.yaml`, `${at}/one/one-intro.mdx`, `${at}/two/two-more.mdx`]);
    assert.match(repo.files[`${at}/offering.yaml`]!, /slug: two-more/);

    // This server still has the old file, so any other change waits for the deploy.
    const waits = { ok: false, error: CONTENT_CHANGED_MSG };
    const next = (change: (o: OutlineLesson[]) => OutlineLesson[] | void, on = repo) => {
      const later = outline();
      const q = plan(change(later) ?? later);
      assert.ok(q.ok);
      return applyContentChanges("offerings", "c", q.changes, "m", { fetch: on.fetch, env });
    };
    for (const change of [
      (o: OutlineLesson[]) => void (o[0]!.title = "Later"),
      (o: OutlineLesson[]) => void (o[0]!.pages[0]!.title = "Later"),
      (o: OutlineLesson[]) => void (o[0]!.pages[0]!.hidden = true),
      (o: OutlineLesson[]) => void ((o[1]!.hidden = false), (o[1]!.pages[0]!.hidden = false)),
      (o: OutlineLesson[]) => void o[0]!.pages.push({ slug: "one-more", title: "More", hidden: true, isNew: true }),
      (o: OutlineLesson[]) => [...o].reverse(),
    ]) {
      assert.deepEqual(await next(change), waits);
    }
    // A page published since the last deploy can be hidden, but its new text wasn't checked for opening or renaming.
    const published = () => new FakeGitRepo({ [`${at}/offering.yaml`]: COURSE, [`${at}/one/one-intro.mdx`]: "New text.\n", [`${at}/two/two-intro.mdx`]: "New text.\n" });
    assert.equal((await next((o) => void (o[0]!.pages[0]!.hidden = true), published())).ok, true);
    assert.deepEqual(await next((o) => void (o[0]!.pages[0]!.title = "Later"), published()), waits);
    assert.deepEqual(await next((o) => void ((o[1]!.hidden = false), (o[1]!.pages[0]!.hidden = false)), published()), waits);

    // The course in the repository loads, with the one change that was saved.
    for (const [name, text] of Object.entries(repo.files)) put(`external-content/acme/acme-course/${name}`, text);
    assert.deepEqual(loadOffering("c").modules.map((m) => m.lessons.map((l) => l.slug)), [["one-intro", "one-numbers"], ["two-intro", "two-more"]]);
    // Another course's folder, and anything that isn't a page or the outline, is out of reach.
    for (const rel of ["../d/offering.yaml", "assets/data.csv", "videos.yaml", "one/a/b.mdx", "site.yaml"]) {
      assert.equal((await applyContentChanges("offerings", "c", [{ path: rel, before: null, after: "x" }], "m", { fetch: repo.fetch, env })).ok, false, rel);
    }
    assert.equal(repo.log.length, 1);
  });
});

describe("an outline from a browser", () => {
  const page = { slug: "p", title: "P", hidden: false };
  it("takes only outlines, and only known fields", () => {
    assert.deepEqual(parseOutline([{ slug: "l", title: " A  b ", hidden: true, live: true, draft: false, pages: [{ ...page, path: "x" }] }]), [{ slug: "l", title: "A b", hidden: true, pages: [page] }]);
    for (const bad of [null, {}, "x", [null], [[]], [{ ...page }], [{ ...page, pages: [null] }], [{ ...page, title: 1, pages: [] }], [{ ...page, hidden: "yes", pages: [] }], [{ ...page, pages: [{ ...page, slug: { toString: "x" } }] }], Array(201).fill({ ...page, pages: [] })]) {
      assert.equal(parseOutline(bad), null, JSON.stringify(bad)?.slice(0, 60));
    }
  });

  it("says what will change in words", () => {
    const before: OutlineLesson[] = [
      { slug: "a", title: "A", hidden: false, live: true, pages: [page, { slug: "q", title: "Q", hidden: true }] },
      { slug: "b", title: "B", hidden: true, pages: [{ slug: "r", title: "R", hidden: false }] },
    ];
    assert.deepEqual(outlineChanges(before, before), []);
    const after: OutlineLesson[] = [
      { ...before[1]!, hidden: false },
      { ...before[0]!, hidden: true, pages: [{ slug: "q", title: "Q2 ", hidden: false }, { slug: "n", title: "N", hidden: true, isNew: true }, page] },
      { slug: "c", title: "C", hidden: true, isNew: true, pages: [{ slug: "c1", title: "C1", hidden: false, isNew: true }] },
    ];
    assert.deepEqual(outlineChanges(before, after), [
      'Lesson "B" is no longer hidden.',
      'Lesson "A" is hidden from students, with all its pages and its live session (calendar, reminders).',
      'Page "Q" is renamed to "Q2".',
      'Page "Q2" is no longer hidden.',
      'Page "N" (n) is added to lesson "A", hidden.',
      'The pages of lesson "A" get a new order.',
      'Lesson "C" (c) is added, hidden.',
      'Page "C1" (c1) is added to lesson "C", hidden.',
      "The lessons get a new order.",
    ]);
  });
});
