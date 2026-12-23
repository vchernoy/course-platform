/**
 * Every enrolled-only page checks access itself (requireOfferingAccess), and its metadata does too
 * (mayViewOffering). The layout's check alone is not enough: Next.js can render a page segment
 * without re-running its layout on client-side navigation.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

function pages(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? pages(p) : e.name === "page.tsx" ? [p] : [];
  });
}

describe("enrolled-only pages guard themselves", () => {
  const found = pages(path.join(process.cwd(), "app", "offerings"));
  it("finds the course pages", () => assert.ok(found.length >= 3, found.join(", ")));
  for (const file of found) {
    it(path.relative(process.cwd(), file), () => {
      const src = fs.readFileSync(file, "utf8");
      assert.match(src, /await requireOfferingAccess\(offeringSlug\)/, "page must call requireOfferingAccess");
      if (/export async function generateMetadata/.test(src)) {
        assert.match(src, /await mayViewOffering\(offeringSlug\)/, "generateMetadata must check mayViewOffering");
      }
    });
  }
});

it("authorizes the viewer and checks lesson visibility before compiling calculators", () => {
  const src = fs.readFileSync("app/offerings/[offeringSlug]/[lessonSlug]/page.tsx", "utf8");
  const access = src.indexOf("await requireOfferingAccess(");
  const visible = src.indexOf("await viewerLesson(");
  const compile = src.indexOf("await compileLessonMdxContent(");
  assert.ok(access >= 0 && access < visible && visible < compile);
  assert.match(src.slice(visible, compile), /if \(!viewer\) notFound\(\)/);
});

it("authorizes admin lesson previews before serialization", () => {
  const base = "app/admin/offerings/[offeringSlug]/lessons/[lessonSlug]";
  const page = /forbidden\(\)|notFound\(\)/;
  // An action refuses with an answer, right after the check: a 403 page would take unsaved text away.
  const action = /^!canAdminAccessOffering\(email, offeringSlug\)\) \{\s+return \{ ok: false, error: notAllowedMessage\("preview"\) \};/;
  for (const [file, guard, refusal] of [
    [base + "/edit/page.tsx", "canAdminMutateOffering", page],
    [base + "/preview/page.tsx", "canAdminAccessOffering", page],
    ["lib/admin-preview-lesson-action.ts", "canAdminAccessOffering", action],
  ] as const) {
    const src = fs.readFileSync(file, "utf8");
    const check = src.indexOf("!" + guard + "(email, offeringSlug)");
    const render = src.indexOf("serializeLessonMdxPreviewHtml({");
    assert.ok(check >= 0 && check < render, file);
    assert.match(src.slice(check, render), refusal, file);
  }
});
