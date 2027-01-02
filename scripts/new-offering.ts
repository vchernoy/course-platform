/**
 * Create a course from templates/live-course.
 *
 *   npm run new-offering -- <slug> --title "Title" [--start YYYY-MM-DD] [--weeks-apart 1]
 *                                  [--description "..."] [--to <content repo root>]
 *
 * Copies the template to <root>/content/offerings/<slug>/ (root = this repo unless --to), fills
 * the title, start/end dates and one session date per lesson (weekly from --start), then validates
 * offering.yaml with the platform's own parser. Never overwrites an existing folder.
 */
import fs from "node:fs";
import path from "node:path";
import { parseYaml } from "@/lib/parse-yaml";
import { validateOfferingContent } from "../lib/offerings";
import { isSafeSlug } from "../lib/slug";
import { isIsoCalendarDate } from "../lib/dates";

function fail(msg: string): never {
  console.error(`new-offering: ${msg}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const slug = args.find((a) => !a.startsWith("--") && !args[args.indexOf(a) - 1]?.startsWith("--"));
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
if (!slug || !isSafeSlug(slug)) fail('usage: npm run new-offering -- <slug> --title "Title" [--start YYYY-MM-DD] [--to <root>]');
const title = opt("title") ?? fail("--title is required");
const description = opt("description") ?? "";
const start = opt("start");
const weeksApart = Number(opt("weeks-apart") ?? "1");
if (start !== undefined && !isIsoCalendarDate(start)) fail("--start must be a real date, YYYY-MM-DD");
if (!Number.isInteger(weeksApart) || weeksApart < 1) fail("--weeks-apart must be a positive integer");

const repoRoot = path.resolve(__dirname, "..");
const template = path.join(repoRoot, "templates", "live-course");
const root = path.resolve(opt("to") ?? repoRoot);
const target = path.join(root, "content", "offerings", slug);
if (fs.existsSync(target)) fail(`${path.relative(process.cwd(), target) || target} already exists`);

const addDays = (iso: string, days: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

// From here on, any failure removes the partial folder so a corrected retry isn't blocked.
let lessonCount = 0;
try {
  fs.cpSync(template, target, { recursive: true });
  fs.rmSync(path.join(target, "README.md"), { force: true });

  const yamlPath = path.join(target, "offering.yaml");
  let text = fs.readFileSync(yamlPath, "utf8");
  const escape = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  // Callbacks, so "$&" or "$$" in user text is inserted literally.
  text = text.replace("__TITLE__", () => escape(title));
  text = description ? text.replace("__DESCRIPTION__", () => escape(description)) : text.replace(/^description: .*\n/m, "");
  lessonCount = (text.match(/__DATE_\d+__/g) ?? []).length;
  if (start) {
    for (let n = 1; n <= lessonCount; n++) text = text.replace(`__DATE_${n}__`, addDays(start, 7 * weeksApart * (n - 1)));
    text = text.replace("__START__", start).replace("__END__", addDays(start, 7 * weeksApart * (lessonCount - 1)));
  } else {
    text = text.replace(/^ *date: "__DATE_\d+__"\n/gm, "").replace(/^(startDate|endDate): .*\n/gm, "");
  }
  // Lesson titles start as "Lesson N · Topic"; fill in the real topic later.
  text = text.replace(/__LESSON_(\d+)_TITLE__/g, "Topic");
  fs.writeFileSync(yamlPath, text);

  validateOfferingContent(parseYaml(text));
} catch (e) {
  fs.rmSync(target, { recursive: true, force: true });
  fail(`could not create the course (${e instanceof Error ? e.message : String(e)}); nothing was created`);
}

console.log(`Created ${path.relative(process.cwd(), target) || target} (${lessonCount} lessons).`);
console.log("Next: edit lesson titles and pages, add recordings to videos.yaml, and enroll students in students.yaml.");
