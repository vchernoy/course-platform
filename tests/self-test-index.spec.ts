import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { offeringForViewer } from "@/lib/offering-release";
import { unfinishedSelfTests } from "@/lib/offering-self-tests";
import { loadOffering } from "@/lib/offerings";
import { buildSelfTestIndex, clearSelfTestIndexCache, SELF_TEST_INDEX_FILE, type SelfTestIndexFile } from "@/lib/self-test-index";

/** The self-tests collected at build time (#332), as the course overview lists them. */
let project: string;
let cwd: { mockRestore: () => void };
const NOW = Date.parse("2026-12-01T00:00:00Z");

const put = (rel: string, body: string) => {
  const file = path.join(project, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, "utf8");
};
const lesson = (slug: string, body: string) => put(`content/offerings/course/m/${slug}.mdx`, body);
const quiz = (title: string) => `# L\n\n\`\`\`selftest\ntitle: ${title}\nquestions:\n  - question: Is ${title} 4?\n    answer: true\n\`\`\`\n`;

const OFFERING = `title: Course
format: course
modules:
  - slug: m
    title: M
    lessons:
      - { slug: open, title: Open }
      - { slug: plain, title: Plain }
      - { slug: draft, title: Draft, draft: true }
      - { slug: later, title: Later, opensAt: 2027-01-01 }
`;

/** Titles the overview lists: for a student, or for the team (who see unreleased pages, marked). */
function listed(team = false, nowMs = NOW): string[] {
  return unfinishedSelfTests("course", offeringForViewer(loadOffering("course"), { showUnreleased: team, nowMs }), {}).map((t) => `${t.page}:${t.title}`);
}
const writeIndex = (change: (file: SelfTestIndexFile) => void = () => {}) => {
  const file = buildSelfTestIndex(["course", "missing"]);
  change(file);
  put(SELF_TEST_INDEX_FILE, JSON.stringify(file));
  clearSelfTestIndexCache();
  return file;
};
/** Marks what comes from the index: the same self-tests under another title. */
const mark = (file: SelfTestIndexFile) => {
  for (const l of Object.values(file.offerings.course!)) for (const t of l.tests) t.title += " (index)";
};

beforeEach(() => {
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "self-test-index-")));
  cwd = vi.spyOn(process, "cwd").mockReturnValue(project);
  put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - self: true\n");
  put("content/offerings/course/offering.yaml", OFFERING);
  for (const s of ["open", "draft", "later"]) lesson(s, quiz(s));
  lesson("plain", "# Plain\n");
  // As deployed: production on Vercel, content fixed.
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("VERCEL", "1");
  clearSelfTestIndexCache();
});
afterEach(() => {
  vi.unstubAllEnvs();
  cwd.mockRestore();
  fs.rmSync(project, { recursive: true, force: true });
});

describe("self-tests collected at build time (#332)", () => {
  it("lists every lesson, also those without a self-test, and skips an offering that doesn't load", () => {
    const file = writeIndex();
    expect(Object.keys(file.offerings)).toEqual(["course"]);
    expect(Object.keys(file.offerings.course!)).toEqual(["m/open", "m/plain", "m/draft", "m/later"]);
    expect(file.offerings.course!["m/plain"]!.tests).toEqual([]);
    expect(file.offerings.course!["m/open"]!.tests).toMatchObject([{ title: "open", questions: 1 }]);
  });

  it("the overview uses it without reading a lesson, and lists the same as before", () => {
    expect(listed()).toEqual(["open:open"]);
    writeIndex();
    const read = vi.spyOn(fs, "readFileSync");
    expect(listed()).toEqual(["open:open"]);
    const files = read.mock.calls.map(([f]) => String(f));
    read.mockRestore();
    expect(files.some((f) => f.endsWith("self-test-index.json"))).toBe(true);
    expect(files.filter((f) => f.endsWith(".mdx"))).toEqual([]);
  });

  it("a draft, scheduled or removed page in the index is never listed", () => {
    writeIndex(mark);
    expect(listed()).toEqual(["open:open (index)"]);
    expect(listed(true)).toEqual(["open:open (index)"]);
    // It opens on its own, without a new build.
    expect(listed(false, Date.parse("2027-01-02T00:00:00Z"))).toEqual(["open:open (index)", "later:later (index)"]);
    put("content/offerings/course/offering.yaml", OFFERING.replace("      - { slug: open, title: Open }\n", ""));
    expect(listed()).toEqual([]);
  });

  it("reads the lessons when the file is missing, broken or lacks something", () => {
    for (const content of ["{not json", "null", '{"version":2,"offerings":{}}', '{"version":1,"offerings":{}}', '{"version":1,"offerings":{"course":null}}']) {
      put(SELF_TEST_INDEX_FILE, content);
      clearSelfTestIndexCache();
      expect(listed(), content).toEqual(["open:open"]);
    }
    writeIndex((file) => {
      mark(file);
      delete file.offerings.course!["m/open"];
    });
    expect(listed()).toEqual(["open:open"]);
    writeIndex((file) => {
      file.offerings.course!["m/open"]!.tests = [{ id: "bad", title: "x", questions: 1 }];
    });
    expect(listed()).toEqual(["open:open"]);
  });

  it("reads a lesson whose file is not the one that was indexed", () => {
    writeIndex(mark);
    lesson("open", quiz("changed"));
    expect(listed()).toEqual(["open:changed"]);
  });

  it("is not used where content can change under the server: development and self-hosted", () => {
    writeIndex(mark);
    vi.stubEnv("VERCEL", "");
    expect(listed()).toEqual(["open:open"]);
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("NODE_ENV", "development");
    expect(listed()).toEqual(["open:open"]);
    vi.stubEnv("NODE_ENV", "production");
    expect(listed()).toEqual(["open:open (index)"]);
  });

  it("is not used for a folder source", () => {
    fs.cpSync(path.join(project, "content"), path.join(project, "folder/content"), { recursive: true });
    put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - dir: folder\n");
    writeIndex(mark);
    expect(listed()).toEqual(["open:open"]);
  });
});
