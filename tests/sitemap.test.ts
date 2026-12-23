import assert from "node:assert/strict";
import { test } from "node:test";
import yaml from "yaml";
import { validateOfferingContent } from "../lib/offerings";
import { validateSiteContent } from "../lib/sites";
import { indexablePaths } from "../lib/sitemap";

const NOW = Date.parse("2027-01-05T12:00:00Z");
const site = (src: string) => validateSiteContent(yaml.parse(src));
const MODULES = [{ slug: "m1", title: "M", lessons: [{ slug: "lesson-1", title: "L" }] }];
const offering = (title: string, visibility: string) => validateOfferingContent({ title, format: "course", visibility, modules: MODULES });

test("the sitemap lists exactly the pages a visitor can read and that aren't noindex", () => {
  const blog = site(`
title: Blog
visibility: public
navigation: []
pages:
  index: { visibility: unlisted }
  draft-post: { draft: true }
  members: { access: members }
  review: { visibility: private }
`);
  const hidden = site(`title: Hidden\nvisibility: unlisted\nnavigation: []\n`);
  const paths = indexablePaths(
    {
      offerings: [
        { slug: "open", meta: offering("Open", "public") },
        { slug: "quiet", meta: offering("Quiet", "unlisted") },
      ],
      sites: [
        { slug: "blog", meta: blog, pages: ["index", "articles", "draft-post", "members", "review"] },
        { slug: "hidden", meta: hidden, pages: ["index", "calc"] },
      ],
    },
    NOW
  );
  assert.deepEqual(paths, ["/", "/p/open", "/s/blog/articles"]);
});

test("a page whose main copy is elsewhere leaves the sitemap; its own address written out doesn't", () => {
  const base = (process.env.SITE_URL || "https://activepress.app").replace(/\/+$/, "");
  const meta = site(`
title: Blog
visibility: public
navigation: []
pages:
  copied: { canonical: https://example.com/copied }
  moved: { canonical: "${base}/s/blog/copied" }
  own: { canonical: "${base}/s/blog/own", originals: [https://example.com/own] }
  slash: { canonical: "${base}/s/blog/slash/" }
  www: { canonical: "${base.replace("://", "://www.")}/s/blog/www" }
  query: { canonical: "${base}/s/blog/query?copy=1" }
`);
  assert.deepEqual(indexablePaths({ offerings: [], sites: [{ slug: "blog", meta, pages: ["copied", "moved", "own", "slash", "www", "query"] }] }, NOW), ["/", "/s/blog/own", "/s/blog/slash", "/s/blog/www"]);
});
