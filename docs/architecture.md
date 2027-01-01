# Architecture

Technical overview of the course platform: content model, routing, rendering, and trust boundaries. Related: [Auth and visibility](./auth-and-visibility.md), [MDX authoring](./mdx-authoring.md), [Content layout](./content-layout.md), [Admin authoring](./admin-authoring.md).

## Diagrams

### Public request flow

```mermaid
flowchart LR
  browser --> routeP["/p/slug"]
  routeP --> yamlRead["offering.yaml"]
  yamlRead --> landing["Landing page"]
```

### Private lesson flow

```mermaid
flowchart LR
  browser --> clerkAuth["Clerk auth"]
  clerkAuth --> mw["Middleware"]
  mw --> layout["Offering layout"]
  layout --> compile["MDX compile"]
  compile --> render["React render"]
```

### Asset flow

```mermaid
flowchart LR
  mdxImg["MDX image"]
  mdxImg --> api["Asset API"]
  api --> authz["Authz"]
  authz --> fs["Filesystem asset"]
```

### Content structure

```mermaid
flowchart TB
  subgraph offeringDir ["content/offerings/slug/"]
    yamlFile["offering.yaml"]
    videosFile["videos.yaml"]
    resourcesFile["resources.yaml"]
    assetsDir["assets/"]
    moduleDirs["moduleSlug/"]
  end
  moduleDirs --> lessonMdx["lessonSlug.mdx"]
```

## Offerings

An **offering** is a directory under `content/offerings/<offeringSlug>/` in one of the customer's content sources ([content sources](./content-sources.md); [`lib/content-roots.ts`](../lib/content-roots.ts) finds it), containing:

- `offering.yaml` — metadata, module tree, lesson slugs/titles ([content layout](./content-layout.md))
- `<moduleSlug>/<lessonSlug>.mdx` — lesson sources; any module folder name listed in `offering.yaml` ([`getLessonFilePath`](../lib/offerings.ts))
- Optional `videos.yaml` — hosted video registry ([`lib/offering-videos.ts`](../lib/offering-videos.ts))
- Optional `resources.yaml` — downloadable files and links for `<ResourceLink>` ([`lib/offering-resources.ts`](../lib/offering-resources.ts); [content layout](./content-layout.md#resourcesyaml))
- Optional `glossary.yaml` — course glossary ([`lib/glossary.ts`](../lib/glossary.ts); [MDX authoring](./mdx-authoring.md))
- Optional `announcements.yaml` — course announcements ([`lib/announcements.ts`](../lib/announcements.ts))
- Optional `welcome.txt` — the owner's words at the top of the welcome email ([student emails](./student-emails.md))
- Optional `assets/` — filesystem binaries served via authenticated API

The **`format`** field (`course`, `webinar`, `workshop`, `mini-course`) is metadata for dashboards and grouping; runtime behavior is the same across formats.

## Public vs private routes

| Prefix | Auth | Content |
|--------|------|---------|
| `/p/[offeringSlug]` | None | YAML-derived landing only (syllabus titles); no lesson MDX |
| `/s/[siteSlug]`, `/s/[siteSlug]/[pageSlug]` | None | Simple site pages from `content/sites/` when `site.yaml` `visibility` is `public` or `unlisted`; **`private`** → **404** |
| `/s/[siteSlug]/feed.xml` | None | RSS feed of a public site's dated articles, cached like its pages ([Content layout](./content-layout.md#article-dates-canonical-links-and-the-rss-feed)) |
| `/dashboard` | Clerk (signed in) | Portal UI; lists the offerings the user may open |
| `/offerings/*` | Clerk + access ([`students.yaml`](../config/students.yaml), a paid enrollment record or a household place; owners and editors always) | Lesson MDX, sidebar |

See [Auth and visibility](./auth-and-visibility.md) for middleware, `visibility`, and failure modes (404/403).

## Sites (filesystem pages)

A **site** is a directory under **`content/sites/<siteSlug>/`** with **`site.yaml`**, **`pages/*.mdx`** (home **`pages/index.mdx`** → **`/s/<siteSlug>`**), and optional **`assets/`**. Validated by [`lib/site-yaml.ts`](../lib/site-yaml.ts), loaded by [`lib/sites.ts`](../lib/sites.ts). MDX compiles through [`lib/mdx-site-compile.tsx`](../lib/mdx-site-compile.tsx) (**`SiteImage`**, callouts, math — no lesson-only components). Static files use [`/api/site-assets/...`](../app/api/site-assets/%5BsiteSlug%5D/%5B...path%5D/route.ts) ([Auth and visibility](./auth-and-visibility.md#site-asset-api)). Admin UI: **`/admin/sites`**, **`/admin/sites/[siteSlug]`**, **`/admin/sites/[siteSlug]/pages/[pageSlug]/edit`**, gated by optional **`sites`** in [`config/admins.yaml`](../config/admins.yaml) and **`canAdminAccessSite`** in [`lib/admin-auth.ts`](../lib/admin-auth.ts).

## Search

### Offering-scoped search

- Path: **`/offerings/[offeringSlug]/search`** (`?q=` query). Implemented in [`app/offerings/[offeringSlug]/search/page.tsx`](../app/offerings/%5BofferingSlug%5D/search/page.tsx).
- **Auth:** Same as other `/offerings/*` routes (Clerk and offering access); the offering layout runs before the search page.
- **Index:** Built per request with [`MiniSearch`](https://github.com/lucaong/minisearch) from lesson MDX on disk ([`lib/offering-search.ts`](../lib/offering-search.ts)), cached for the lifetime of the React request cache ([`React.cache`](https://react.dev/reference/react/cache)). Fields include lesson title, module title, markdown headings (outside fenced blocks), stripped lesson text, and **text inside fenced code blocks** (fence lines removed; code remains searchable — see [`lib/offering-search-text.ts`](../lib/offering-search-text.ts)).
- **No global or cross-offering search** in this design; no separate search database.

The reserved URL segment **`search`** is documented with slug rules in [Content layout — Slug rules](./content-layout.md#slug-rules).

## Admin authoring (drafts and publish)

- **Routes:** **`/admin`**, **`/admin/offerings`**, **`/admin/offerings/[offeringSlug]`**, **`/admin/offerings/[offeringSlug]/lessons/[lessonSlug]/preview`**, **`/admin/offerings/[offeringSlug]/lessons/[lessonSlug]/edit`**, **`/admin/sites`**, **`/admin/sites/[siteSlug]`**, **`/admin/sites/[siteSlug]/pages/[pageSlug]/edit`** ([`app/admin/`](../app/admin/)).
- **Auth:** Clerk (middleware) plus **[`config/admins.yaml`](../config/admins.yaml)** — preferred **`assignments`** with **`scope.type`** **`platform`** \| **`offering`** \| **`site`**, plus legacy **`role`** / **`offerings`** / optional **`sites`**. Route handlers use **`canAdminAccess*`** in [`lib/admin-auth.ts`](../lib/admin-auth.ts) for read-only pages; draft edit/save/discard require **`canAdminMutateOffering`** / **`canAdminMutateSite`** (owner/editor only — **viewer** is read-only); publish requires **`canAdminPublishOffering`** / **`canAdminPublishSite`** (owners only). Creating, hiding and deleting site pages requires **`canAdminPublishSite`** (owner on a site-granting assignment only, #118 — see [site pages](./admin-authoring.md#phase-4a-create--delete-published-site-pages)). **Page** / **lesson** scopes remain [future](./admin-authoring.md#future-planned-scoped-role-assignments).
- **Content access:** [`ContentRepository`](../lib/content-repository/types.ts) + [`GitContentRepository`](../lib/content-repository/git-content-repository.ts) wrap [`lib/offerings.ts`](../lib/offerings.ts) for some admin reads; learner lesson routes still load sources via `offerings` directly.
- **Lesson MDX compile:** shared helper [`lib/mdx-lesson-compile.tsx`](../lib/mdx-lesson-compile.tsx) keeps learner and admin preview on the same remark/rehype + component map; admin-only HTML serialization lives in [`lib/mdx-lesson-preview-serialize.tsx`](../lib/mdx-lesson-preview-serialize.tsx) (temporary skeleton — [Admin authoring](./admin-authoring.md)).
- **Site MDX preview (admin):** [`lib/mdx-site-preview-serialize.tsx`](../lib/mdx-site-preview-serialize.tsx) mirrors the lesson preview pattern for **`compileSitePageMdx`** output.
- **Site pages:** owners create (hidden at first), open, hide and delete them from **`/admin/sites/[siteSlug]`**, gated by **`canAdminPublishSite`**. The page and **`site.yaml`** change together: one commit to the content repository when its source has `publish:` ([`git-commit.ts`](../lib/drafts/git-commit.ts)), otherwise a direct write, blocked on Vercel ([`content-changes.ts`](../lib/drafts/content-changes.ts)). See [site pages](./admin-authoring.md#phase-4a-create--delete-published-site-pages).
- **Course outline:** owners add (hidden at first), rename, hide, open and reorder lessons and pages at **`/admin/offerings/[offeringSlug]/outline`**, gated by **`canAdminPublishOffering`**; the page files and **`offering.yaml`** change together, the same way. See [the course outline](./admin-authoring.md#course-outline).

### Draft persistence and publish

- **Published** lessons and site pages live under **`content/`**. **Save draft** writes **only** the configured **`DraftRepository`** backend ([`createDraftRepository()`](../lib/drafts/index.ts)): either **`.data/drafts/`** on disk (**`DRAFT_BACKEND=local`**, default) or **[Vercel Blob](https://vercel.com/docs/storage/vercel-blob)** pathnames under **`drafts/…`** (**`DRAFT_BACKEND=blob`** + **`BLOB_READ_WRITE_TOKEN`** — suitable for production drafts on Vercel).
- **Publish** of a draft (server actions) writes **one** lesson or page file. When the file's content source has **`publish.tokenEnv`** in [`config/sources.yaml`](../config/sources.yaml) and that token is set, it is a **commit to the source's GitHub repository** through the Contents API ([`lib/drafts/git-publish.ts`](../lib/drafts/git-publish.ts)); the change goes live with the next build (the scheduled redeploy starts one within about 15 minutes — [content sources](./content-sources.md)). Otherwise it writes the file under the runtime filesystem, which is **blocked on Vercel** (`VERCEL=1`) and works in **local development / self-hosted** deploys. Authorization + **`baseHash`** conflict checks apply either way ([`lib/drafts/publish-local.ts`](../lib/drafts/publish-local.ts), [`lib/draft-lesson-actions.ts`](../lib/draft-lesson-actions.ts), [`lib/draft-site-actions.ts`](../lib/draft-site-actions.ts)).
- **Implementations:** [`LocalFileDraftRepository`](../lib/drafts/local-file-draft-repository.ts), [`BlobDraftRepository`](../lib/drafts/blob-draft-repository.ts) — both satisfy [`DraftRepository`](../lib/drafts/types.ts); same YAML frontmatter + MDX body ([`lib/drafts/draft-frontmatter.ts`](../lib/drafts/draft-frontmatter.ts)).
- **Operational caveat:** filesystem draft storage on typical serverless disks remains unusable unless **`DRAFT_BACKEND=blob`**. **`DatabaseDraftRepository`** remains a future option.

Details (preview pipeline, publishing, future DB backend): [Admin authoring](./admin-authoring.md).

## MDX rendering

- **Offerings:** Lessons are loaded from disk as strings and compiled through [`compileLessonMdxContent`](../lib/mdx-lesson-compile.tsx) ([`next-mdx-remote/rsc`](https://github.com/hashicorp/next-mdx-remote)) from [`app/offerings/[offeringSlug]/[lessonSlug]/page.tsx`](../app/offerings/%5BofferingSlug%5D/%5BlessonSlug%5D/page.tsx).
- **Sites:** Pages use [`compileSitePageMdx`](../lib/mdx-site-compile.tsx) from [`app/s/[siteSlug]/page.tsx`](../app/s/%5BsiteSlug%5D/page.tsx) (restricted component map: **`SiteImage`**, callouts, math — no lesson-only tags). **`](../assets/...`** rewrites go to [`/api/site-assets/...`](../app/api/site-assets/%5BsiteSlug%5D/%5B...path%5D/route.ts); auth follows site visibility ([Auth and visibility](./auth-and-visibility.md#site-asset-api)).
- `remark-directive`, custom callout/details handling, `remark-math`, and `rehype-katex` run in **both** lesson and site compile pipelines (sites use a smaller component map — see [`lib/mdx-site-compile.tsx`](../lib/mdx-site-compile.tsx)).
- **rehype-slug** assigns heading `id`s; **rehype-autolink-headings** adds hover permalinks on **`h2`** and **`h3`** only (`h1` keeps `id`, no permalink chip).
- **Lessons:** Markdown links use [`MdxAnchor`](../components/mdx/MdxAnchor.tsx) to resolve `lesson:` / `offering:` pseudo-URLs (including optional `#fragment`); see [MDX authoring](./mdx-authoring.md).
- **Sites:** Plain Markdown links on `/s/*` (no `lesson:` / `offering:` resolver). **`](../assets/`** rewrites target **`/api/site-assets/...`** ([`prepareSiteMdxSource`](../lib/mdx-site-compile.tsx)).
- KaTeX CSS is loaded from the root layout.

Author-facing detail: [MDX authoring](./mdx-authoring.md).

## Interactive components

Lesson MDX maps tag names to React components (calculator, `VideoPlayer`, `Quiz`, images, downloads). Client components hydrate for interactivity; lesson compilation stays server-side.

Constraints from `next-mdx-remote` (e.g. stripped JSX expression attributes) affect authoring — see [MDX authoring](./mdx-authoring.md).

## Clerk

Clerk provides authentication. The app uses publishable + secret keys in `.env.local`; middleware runs `auth.protect()` on private route prefixes.

Setup and env vars: [Auth and visibility](./auth-and-visibility.md).

## Students allowlist

[`config/students.yaml`](../config/students.yaml) maps normalized emails to allowed offering slugs. It is one of the ways in, next to paid enrollment records and household places ([Auth and visibility](./auth-and-visibility.md)). Authorization helpers live in [`lib/authz.ts`](../lib/authz.ts) and [`lib/students.ts`](../lib/students.ts). The files are read from the build's content sources, so on a deployed site a change applies with the next deploy.

## Asset flow

1. Lesson MDX may reference `../assets/...` or `<CourseImage />`; URLs are rewritten to `/api/offering-assets/[offeringSlug]/...`.
2. The API route validates the Clerk session and the person's access, resolves paths under the offering’s `assets/` directory, and streams files.
3. Per file, [`lib/asset-index.ts`](../lib/asset-index.ts) knows which lessons (and pages, for site assets) use it, and [`lib/asset-access.ts`](../lib/asset-access.ts) serves it only to someone who can see one of them now, with the page routes' own visibility checks ([Per-file asset access](./auth-and-visibility.md#per-file-asset-access)).

Unauthorized requests receive 401/403, and a file of a lesson or page the viewer can't see gets the same 404 as a missing file; lesson bodies never bypass this for filesystem assets.

## Visibility model

`offering.yaml` may set `visibility`: `private` \| `public` \| `unlisted`. Omitted implies `private`. This controls whether `/p/[slug]` renders (public/unlisted) or returns 404 (private). It does **not** relax `/offerings/*`; enrolled access is still checked for each signed-in person.

`published` is validated but has **no runtime effect** today.

Full semantics: [Auth and visibility](./auth-and-visibility.md).

## Isolation between courses

All customers, courses and sites run in **one Next.js app**: one build, one deployment, one set of environment variables. A course has no server, process or sign-in system of its own ([#5](https://github.com/vchernoy/course-platform/issues/5)). What keeps them apart:

- **By customer:** every offering and site belongs to exactly one customer ([`lib/content-roots.ts`](../lib/content-roots.ts)), and that customer's students and admins files apply to nothing else ([content sources](./content-sources.md)).
- **By access checks:** within a customer, each request is checked for the course, site, page or file it asks for ([Auth and visibility](./auth-and-visibility.md)), and every admin action checks the caller's role for that course or site ([`tests/rbac-matrix.test.ts`](../tests/rbac-matrix.test.ts)).

So what is shared is shared by all: a deploy, an outage or a used-up limit of a common service (Redis, the daily email budget) concerns every course. A course that needs infrastructure of its own needs a deployment of its own.

## Git-native architecture

- **Source of truth:** repository files (`content/`, `config/students.yaml`, enrollment records), not a database. Per-student state (progress, self-tests, last opened pages, Telegram, live payment state, referral clicks) is the exception: Upstash Redis keyed by verified email, backed up daily into each customer's users repository ([student state](./user-state.md)). Each customer lists its sources (this repo, GitHub repos, local folders) in [`config/sources.yaml`](../config/sources.yaml); [`lib/sources.ts`](../lib/sources.ts) and [`scripts/sync-sources.ts`](../scripts/sync-sources.ts) fetch and combine them at build time ([content sources](./content-sources.md)).
- **Deployment assumption:** content ships with the app build; changes in a source repository (a publish from the admin, a paid enrollment record, a commit by hand) go live with the next build, which the scheduled redeploy workflow starts when a source changed.
- **Operational tradeoff:** simple auditing and review via Git; scaling authoring concurrency is manual.

## Tooling

TOC extraction uses **`@mdx-js/mdx`**; tests avoid **tsx**/CommonJS resolution issues with **`estree-walker`** by running [`tests/mdx-lesson-toc.spec.ts`](../tests/mdx-lesson-toc.spec.ts) under **Vitest** ([`vitest.config.ts`](../vitest.config.ts)). All other tests use **`tsx --test`** on **`tests/**/*.test.ts`** only.

## See also

- [Auth and visibility](./auth-and-visibility.md)
- [Admin authoring](./admin-authoring.md)
- [Content layout](./content-layout.md)
- [MDX authoring](./mdx-authoring.md)

## Styles

Visitors can pick a **Style** without signing in on the home page, public sites, course landing pages, privacy policy and terms. The same browser-local choice applies in the portal header and course sidebar: Plain (default), Hand-drawn, Bold (neo-brutalism), Notebook, Chalkboard, Paper, Technical or High Contrast. The ids match ActiveMD's `ACTIVE_STYLES`, so the platform and ActiveMD documents share one vocabulary.

- The adjacent Appearance and density panel saves System, Light or Dark and Comfortable or Compact independently. Notebook and Chalkboard retain fixed surfaces. Hand-drawn accents use bundled Latin and Cyrillic [Caveat](../public/fonts/Caveat-OFL.txt). Documents use the runtime's optional `@vchernoy/active-runtime/styles.css` (ActiveMD 0.46.0) for the style profiles and control spacing.
- [`lib/styles.ts`](../lib/styles.ts) holds the list, `styleChoice()` (unknown values are plain) and the boot script. The root layout runs that script in `<head>`, so a saved style is applied to `<html data-active-style>` before the first paint and never flashes the plain look. Public `/p` and `/s` pages honour the saved choice too.
- [`components/theme/StylePicker.tsx`](../components/theme/StylePicker.tsx) is the client-side list. The choice is saved in this browser only (`course-platform.style.v1`); nothing is sent to the server.
- [`app/styles.css`](../app/styles.css) does the restyling, CSS only:
  - cards (bordered rounded boxes), buttons, button-like links and fields get outlines and shadows per style, and controls stay native;
  - Notebook and Chalkboard bring their own paper or board by remapping the Tailwind palette variables the utilities read (`--color-zinc-*` and the tinted families), plus explicit white surfaces, links and code;
  - tilts stop under `prefers-reduced-motion`.

### Public calculator data (#254)

Server code can pass one authorized, decoded public record to
`renderActiveWithDataset(markdown, "market", { prices: [17, 21] })` in
`lib/active-render.ts`. Calc can then read `market.prices[0]`. The entire
record travels to the browser, including unused fields. The host must
limit the raw bytes before decoding and verify the site's permission to
publish the data and the expected business schema before calling this helper.

Calc checks the record and serializes it into a local module. Markdown and
generated module text share the 128 KiB input budget. The render cache key
includes the exact generated blocks, so data-only changes invalidate the
rendered result. Invalid input fails closed. The existing 4 MiB HTML cap applies.

The [site authoring syntax](mdx-authoring.md#shared-public-datasets-on-site-pages)
selects one JSON record in the current site's public-data directory. The site
compiler, admin preview and content check use the same resolver. The build
already traces local and external content. Source updates use the usual
redeployment path. On self-hosted servers, after a disk update the anonymous
page cache may still serve the prior render until revalidation (600 seconds
plus a subsequent request). Ordinary documents still use `renderActiveSource`.

For [cross-site sharing](mdx-authoring.md#sharing-public-data-and-calc-functions-across-sites)
the MDX compiler and checker select a single manifest relative to the requesting
site's content root. The resolver validates the site allowlist before reading
module bodies and before every render cache lookup. JSON records and Calc module
bodies pass through the same bounded `prepareModules` pipeline. Only selected
blocks enter the browser. Sites with different slugs can share those blocks
while keeping independent Markdown, inputs and permissions. Site-local `data`
continues to resolve exclusively under that site's `public-data` directory.
