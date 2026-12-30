# Auth and visibility

Clerk authentication, `students.yaml` allowlists, route-level protection, and `visibility` on offerings and sites. Related: [Architecture](./architecture.md), [Content layout](./content-layout.md), [MDX authoring](./mdx-authoring.md).

## Clerk

1. Create an application in the [Clerk Dashboard](https://dashboard.clerk.com/).
2. Under **Configure → API keys**, copy the publishable and secret keys.
3. Copy [`.env.example`](../.env.example) to `.env.local` and set:

   | Variable | Required | Notes |
   |----------|----------|--------|
   | `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Yes | Browser-safe |
   | `CLERK_SECRET_KEY` | Yes | Server-only |

4. **Configure → Paths:** align redirect URLs with your deployment (local dev typically `http://localhost:3000`). Sign-in/sign-up routes in this repo: `/sign-in`, `/sign-up`.

5. **Authentication strategies:** OAuth and/or passwordless email fit this codebase; if passwords are disabled in Clerk, the UI stays aligned.

Restart `npm run dev` after changing `.env.local`.

### Optional environment variables

| Variable | Purpose |
|----------|---------|
| `NEXT_PUBLIC_CLERK_SIGN_IN_URL` | Defaults to `/sign-in` |
| `NEXT_PUBLIC_CLERK_SIGN_UP_URL` | Defaults to `/sign-up` |
| `NEXT_PUBLIC_SHOW_SIGN_UP_LINK` | Set `false` to hide home **Sign up** link |
| `NEXT_PUBLIC_CLOUDFLARE_STREAM_CUSTOMER` | Optional Stream iframe host (see [MDX authoring](./mdx-authoring.md)) |

## Students allowlist (`config/students.yaml`)

> Every source of a customer may have its own `config/students.yaml` (and `config/admins.yaml`); they are combined, and only grant access to that customer's offerings and sites. See [Content sources](./content-sources.md).

- Each row: **`email`** and **`offerings`** — array of folder slugs under `content/offerings/`.
- An item can also be `{ offering: <slug>, until: YYYY-MM-DD }`: access ends after that day (UTC, inclusive). Extend by changing the date. The dashboard shows "Access until …". When several files list the same enrollment, the most generous wins (no date beats a date; otherwise the later date).

  ```yaml
  students:
    - email: ann@example.com
      offerings:
        - roth-ira-webinar-2026-04            # no end date
        - offering: spring-2027
          until: 2027-07-31                   # recordings until end of July
  ```
- Legacy **`courses`** array is accepted and normalized to **`offerings`**.
- Emails are trimmed and compared case-insensitively.
- [`getCurrentUserEmail`](../lib/authz.ts) uses the Clerk primary email when it is verified, else the first verified email; an unverified address never grants access ([`lib/verified-email.ts`](../lib/verified-email.ts), also used by the calendar feed).
- [`canAccessOffering`](../lib/authz.ts) answers "is this email enrolled" (a `students.yaml` row, a paid enrollment record or a household place). Course pages, their layout and the asset API use [`canViewOffering`](../lib/authz.ts), which builds on it ([Owners and editors on course pages](#owners-and-editors-on-course-pages)).

No database sync. In development, edit the YAML and reload; the live site reads it at the next deploy ([when changes go live](./content-sources.md#batched-deploys-enrollments-students-content)).

## Route behavior

### `/s/[siteSlug]`, `/s/[siteSlug]/[pageSlug]`

- No sign-in required — anonymous requests reach the page. Clerk middleware runs on `/s/*` (its matcher covers every page path), but `/s/*` is not in its protected routes, so it never calls `auth.protect()` there ([Middleware](#middleware)).
- Each page and its metadata check the viewer with [`sitePageView`](../lib/site-access.ts) (#73): `draft` / `opensAt` (site or page) admit only the site's team (`canAdminAccessSite`: owners, editors, viewers); `private` admits the team plus `sharedWith` emails (signed in with Clerk); `public` and `unlisted` admit everyone. Anyone else → **404**. Omitted visibility is private. Rules and examples: [Content layout — Who sees a site and its pages](./content-layout.md#who-sees-a-site-and-its-pages).
- Not public or not open: page metadata sets **`robots: noindex, nofollow`** (same pattern as `/p`).
- Anonymous visitors cost no Clerk user lookup ([`currentSiteViewer`](../lib/site-viewer.ts) reads the session first).
- **`../assets/`** references in site MDX rewrite to **`/api/site-assets/...`** ([`lib/mdx-site-compile.tsx`](../lib/mdx-site-compile.tsx)). Whether those URLs require Clerk depends on **`site.yaml`** visibility, and a file a page uses follows that page — see [Site asset API](#site-asset-api).

### `/p/[offeringSlug]`

- No sign-in required: Clerk middleware runs, but `/p/*` is not a protected route, so there is no `auth.protect()` ([`proxy.ts`](../proxy.ts)).
- Renders only if [`isPublicOfferingLanding`](../lib/offerings.ts) is true (`visibility` is `public` or `unlisted`).
- Response body uses **`offering.yaml` metadata only** — module and lesson **titles**, not `.mdx` bodies.

### `/dashboard`, `/offerings/*`, legacy `/courses/*`

- Middleware requires signed-in user.
- `/dashboard` needs only a signed-in user; it lists the offerings that user may open.
- The offering layout ([`app/offerings/[offeringSlug]/layout.tsx`](../app/offerings/%5BofferingSlug%5D/layout.tsx)) calls [`requireOfferingAccess`](../lib/authz.ts), which uses `canViewOffering`: enrolled (`canAccessOffering`, or the short post-payment grant) once the offering is open, or an owner/editor of it. Otherwise **403** ([`app/forbidden.tsx`](../app/forbidden.tsx)); an editor in "view as visitor" mode goes to `/p/<slug>`. The 403 page shows which email the viewer is signed in as, with "Bought this course with a different email? Sign out and sign in with that email." and a Sign out button. On a course page it also offers the course's sales page: the site page named by `salesPage` in `offering.yaml` when this viewer may read it now (the site page route's own check, `loadSitePageForViewer`, and not locked by `access`; the offering itself must be open), else `/p/<slug>` when everyone may open it (`isPublicOfferingLanding`: public or unlisted, not a draft, open; never for private, draft or scheduled courses). See [`salesPage`](./content-layout.md#offeringyaml). "This course is open for enrollment · Go to the course page" when buying is possible now (the sales page's own rule: platform checkout with payments set up, or a payment link), otherwise "See the course page". The contact line names the course's support address (`EMAIL_REPLY_TO_<CUSTOMER>`, default `support@activepress.app`) when its sales page is open, else the platform's ([`lib/no-access.ts`](../lib/no-access.ts), [`lib/no-access-actions.ts`](../lib/no-access-actions.ts)). Each page under it (lesson, help, search) calls `requireOfferingAccess` too, because Next.js can render a page without re-running its layout.

### Dashboard

[`app/dashboard/page.tsx`](../app/dashboard/page.tsx) lists offerings the email may access, grouped by format. Cards link to `/offerings/[slug]` overview. With none, it says so, shows the signed-in email with "Bought a course with a different email? Sign out and sign in with that email.", and, when some courses or sites are listed for everyone (public and open; not unlisted, draft or private ones an editor sees marked), a **Browse courses** link to the list below.

### Admin routes

Require a signed-in Clerk user; authorization uses **[`config/admins.yaml`](../config/admins.yaml)** — **`assignments`** scopes (preferred) **or legacy** **`role`** / **`offerings`** / optional **`sites`** (`sites` omitted → no site admin access). Typical paths:

- **`/admin`**
- **`/admin/offerings`**
- **`/admin/offerings/[slug]`**
- **`/admin/sites`**
- **`/admin/sites/[siteSlug]`**

The [README](../README.md#key-urls) lists all of them. See [Admin authoring](./admin-authoring.md) for validation rules and helpers.

### Authorization matrix (#7)

Every check runs on the server, in the page or server action itself, and is scoped to the exact offering or site. A role on one assignment never applies to another: an owner of course B who edits course A can't publish A. The default is deny.

| Action | Offering: owner | Offering: editor | Offering: viewer | Check |
|---|:-:|:-:|:-:|---|
| `content.read`: admin pages, preview | ✓ | ✓ | ✓ | `canAdminAccessOffering` |
| `content.edit`: save and discard drafts | ✓ | ✓ | — | `canAdminMutateOffering` |
| `content.publish`: publish a draft, save the course outline, upload recordings | ✓ | — | — | `canAdminPublishOffering` |
| `enrollment.read`: enrollments, payments, household, Telegram setup | ✓ | — | — | `canAdminSeeEnrollments` |
| Help questions inbox and replies, self-test results | ✓ | ✓ | — | `canAdminMutateOffering` |
| Site contact-form messages (`/admin/sites/<site>/messages`) | ✓ | ✓ | — | `canAdminMutateSite` (a course's team also sees, marks and answers the messages about its course) |

Sites work the same way with `canAdminAccessSite`, `canAdminMutateSite` and `canAdminPublishSite`; creating, hiding, opening and deleting site pages needs `canAdminPublishSite`. A `platform` assignment grants every offering and site of that customer, with its role.

The table is tested in [`tests/rbac-matrix.test.ts`](../tests/rbac-matrix.test.ts), together with forged slugs, mixed assignments and signed-out callers. The same file reads every server action in `lib/`, `app/` and `components/` (exports of a `"use server"` file, and functions that start with `"use server"`) and fails if one makes no policy check, or calls one and ignores its answer ([`tests/server-action-audit.ts`](../tests/server-action-audit.ts)).

## Owners and editors on course pages

Owners and editors of an offering (`config/admins.yaml`) can open `/offerings/<slug>/…` without a `students.yaml` row, and they also see draft and scheduled pages ([Draft and scheduled pages](./content-layout.md#draft-and-scheduled-pages)). Viewers and students see only released pages. Checks: `canViewOffering` and `loadOfferingForViewer` in [`lib/authz.ts`](../lib/authz.ts).

## Visibility semantics (`offering.yaml`)

**`visibility`** controls **`/p/[offeringSlug]` only.** `/offerings/...` remains allowlist-gated regardless.

| Value | Omitted | Effect |
|-------|---------|--------|
| *(missing)* | treated as `private` | `/p/slug` → **404** |
| `private` | — | `/p/slug` → **404** |
| `public` | — | `/p/slug` renders landing; indexable unless overridden elsewhere |
| `unlisted` | — | Same landing as `public`; page metadata sets **`robots: noindex, nofollow`** |

Private slugs are not confirmed via `/p` (404 avoids enumeration signal).

**`published`:** optional boolean, validated; **no runtime effect** today (does not gate `/p`).

## Visibility semantics (`site.yaml`)

**`visibility`**, **`draft`**, **`opensAt`**, **`sharedWith`** and per-page **`pages:`** settings gate **`/s/*`** ([`lib/site-access.ts`](../lib/site-access.ts)): omitted visibility → **`private`** (team and `sharedWith` only, others **404**); **`public`** / **`unlisted`** render for everyone once open; anything not public or not open adds **`robots: noindex, nofollow`** (see Route behavior above).

### Who may read a page: `access` (#47)

`visibility` decides whether a page is listed and indexed; **`access`** decides who may **read** it once it's open. Set it on the site (`access:` in `site.yaml`) or per page (`pages.<slug>.access`, which overrides the site's):

```yaml
access: public                                  # default: anyone
access: members                                 # anyone signed in (free account)
access: group:investing-alumni                  # a user group (below)
access: [group:investing-alumni, group:friends] # any of these
```

Anyone else sees the page's title and first paragraph, then **Sign in to read** (signed out) or **This page is for <group title>** (signed in, not in a group). The content is never sent to them. Pages with `access` other than `public` are `noindex`. The team (admins.yaml) always reads them. Files under the site's `assets/` that the page uses follow the page: only people who can read it fetch them ([Per-file asset access](#per-file-asset-access)).

### User groups

Groups live in the customer's **private** users source, `config/groups.yaml`, so no personal email is ever written in a content repository:

```yaml
investing-alumni:
  title: Investing course alumni        # shown to readers who aren't in it
  paidFor: [investing-basics-2026-05, investing-basics-next]
friends:
  title: Friends and guests
  emails: [someone@example.com, { email: guest@example.com, until: 2027-12-31 }]
  until: 2027-12-31                     # optional, the whole group
```

- **`paidFor`:** anyone with a paid, **non-refunded** enrollment in one of these offerings, **for life** (the course's own access end date doesn't matter; a refund removes them, an open card dispute while it lasts). Hand-added `students.yaml` rows count only with `alumni: true` on the row, so a free guest seat doesn't become lifetime access by accident. Approved household members of a payment ([household](./household.md)) count like the payer, and drop out with a refund or when removed.
- **`emails`:** listed people, each with an optional `until`.
- **Admin → Groups** lists every group's members and why each is in, to the customer's **platform-wide owners** (`role: owner`, `scope: { type: platform }` in its admins.yaml): a group can show who paid for any course.
- A page naming a group that doesn't exist stays locked for everyone but the team (the server logs it).

## Middleware

[`proxy.ts`](../proxy.ts) (Next.js 16 renamed middleware to proxy; it runs on the Node.js runtime) is Clerk's `clerkMiddleware`. Its `config.matcher` runs it on every path except `_next` internals and paths with a dot (static files), plus `/` and all `/api` routes, so `auth()` works in pages and route handlers everywhere. Inside it, `isProtectedRoute` (`createRouteMatcher` for `/offerings(.*)`, `/dashboard(.*)`, `/courses(.*)`, `/admin(.*)`) decides where it runs `auth.protect()`, which sends anonymous visitors to sign-in. Other paths (`/`, `/p/*`, `/s/*`, `/api/*`) are not protected there; each page or route handler checks access itself. The middleware also records referral clicks on `/p/<slug>?ref=…` and on a course's sales page, `/s/<site>[/<page>]?ref=…&c=<course>`, which count only for that course while the page is still its `salesPage` ([discounts](./discounts.md#referral-links)).

## Security boundaries

| Asset | Anonymous | Signed in, not allowlisted | Allowlisted, or the offering's owner/editor |
|-------|-----------|----------------------------|-------------|
| `/p/*` HTML | If `public`/`unlisted` | Same | Same |
| `/offerings/*` lesson MDX | N/A (middleware) | 403 on layout | Served |
| `/api/offering-assets/...` | 401 | 403 | Stream after path validation, if a lesson using the file is open to them ([below](#per-file-asset-access)); else 404 |

#### Site asset API

[`/api/site-assets/[siteSlug]/[...path]`](../app/api/site-assets/%5BsiteSlug%5D/%5B...path%5D/route.ts) serves files under **`content/sites/<siteSlug>/assets/`**. First the site's own rule ([`siteAssetAccess`](../lib/site-access.ts)):

- **Open public or unlisted site**: no sign-in needed.
- **Private, draft or not-yet-open site**: requires signed-in Clerk and **`canAdminAccessSite`** (same **`sites`** scope as `/admin/sites/[siteSlug]`) or, once the site is open, a **`sharedWith`** email of the site or any of its pages. No session → **401**; otherwise not allowed → **403**. Invalid path or missing file → **404**.

Then the file's own rule ([Per-file asset access](#per-file-asset-access)): a file that pages use is served only to someone who can read one of them.

#### Per-file asset access

Each offering and each site has one shared `assets/` folder, so both asset routes look up which lessons or pages use the requested file ([`lib/asset-index.ts`](../lib/asset-index.ts)) and decide with the same functions the lesson and site page routes use ([`lib/asset-access.ts`](../lib/asset-access.ts)).

- **What counts as using a file:** Markdown images and links (`../assets/…`, a bare `chart.png` in an image, reference-style links), `<CourseImage src>`, HTML `<img src>` / `<a href>` in MDX, `<ResourceLink assetId>` (a `local` row of `resources.yaml`, or an `external` row whose URL is the offering's own `/api/offering-assets/<slug>/…`, on any host), `<ActiveDocument source>` (the calculator file and the images and links inside it, even when the file is too large to show), images and links inside ```` ```active-md ```` blocks, MDX expressions and ESM (`src={…}`, `{cond && <CourseImage … />}`, `export const …`: every string in them that names an existing file in any of these ways counts, since they can't be followed exactly; if they build a string at run time, such as `"q3-" + name`, a template with `${…}` or `.join()`, the page may show any file: it counts as a use of every file that no lesson or page names explicitly, and of no other. So a draft page that builds names restricts the unreferenced files to its viewers, while an open page that builds names never widens a file some draft names; when open and restricted pages both build names, the open one lets in everyone the course or site rule does. The offering-wide or site-wide files below stay exempt), and any `/api/offering-assets/<slug>/…` or `/api/site-assets/<slug>/…` URL written in the source (a self-test, a full URL). Lessons, live-session notes (`<module>/live.mdx`) and announcements of an offering, and every page of a site, are parsed with their own MDX parser and remark plugins. A file is identified by its real path under `assets/`, so a symlink to it is the same file.
- **A file some lessons or pages use** is served only if the viewer can see at least one of them **now**: an open lesson of their course (not a draft, not before its `opensAt`); a live note while its session is on; an announcement they are shown; a site page that is open, visible to them (`visibility`, `sharedWith`) and not locked by `access` (members, groups). Owners and editors of the offering (not while viewing as a student) and the site's team are always served. A file shared by an open and a draft lesson is served.
- **A file no lesson or page uses** keeps the route's own rule: course access for offering assets, the site's rule above for site assets. So does a file also named in offering-wide or site-wide settings (`coverImage` in `offering.yaml`, or an asset URL in `offering.yaml`, `glossary.yaml`, `videos.yaml` or `site.yaml`), since it shows outside any one page.
- **Refused files answer 404**, exactly like a missing file (same body and headers), so a URL never tells whether a hidden file exists. The course and site checks before it (401 / 403) don't depend on the file.
- **If the index can't be built** (for example a broken `resources.yaml`, `announcements.yaml` or `site.yaml`), only the team is served; everyone else gets 404, and the server logs `index_failed` (no email or path).
- **Where the index comes from:** in production on Vercel, from `generated/asset-index.json`, written by the build ([Content sources](./content-sources.md)) and read once per server instance; content from this repository and GitHub sources is fixed for a deployment there, since the admin can't publish to disk. If that file is missing or broken, or lacks an offering or site, the server builds that index on first use and keeps it for the instance (logging `prebuilt_missing_building_on_demand` once); only if that fails too is the item fail-closed. Folder (`dir:`) sources, development and self-hosted production (where the admin publishes drafts and creates, hides or deletes site pages on disk) build it on request, cached per offering or site and rebuilt when a file in its folder changes (checked at most every two seconds; a symlinked file or folder counts with its target). Publishing a draft and creating, hiding or deleting a site page also drop that item's cached index, so the next request uses the new content.
- **Caching:** Offering assets are always `Cache-Control: private`. Site assets are `public` (cacheable by the CDN) only when anyone may fetch them: an open public or unlisted site, and a file no page uses or one on a page anyone can read; every other served file is `private`, and 404s are `private, no-store`.
- A lesson that doesn't parse (its page shows an error) is scanned as text for the same forms, so its files still count as used by it.

- **404:** [`app/not-found.tsx`](../app/not-found.tsx); loaders call `notFound()` for bad slugs or missing files.
- **403:** offering layout when email lacks slug ([`app/forbidden.tsx`](../app/forbidden.tsx); see above for what it offers).
- **Headers:** [`next.config.ts`](../next.config.ts) sets baseline security headers. Enforced: no framing by other sites (`frame-ancestors`, `X-Frame-Options`). The full Content-Security-Policy ([`lib/content-security-policy.ts`](../lib/content-security-policy.ts)) is sent as **report-only**: browsers write to the console what it would block, block nothing, and report nothing to us. When the site starts to load something from a new host (a video player, a script), add the host there. The asset routes keep their own policy.
- **Logging:** [`lib/logger.ts`](../lib/logger.ts); offering-assets avoids PII, coarse codes in production.

## Testing access

**Authorized:** Email listed under `offerings` for a slug → sign in → `/dashboard` or `/offerings/<slug>/...`.

**Unauthorized:** Sign in with email not in YAML → open `/offerings/<slug>/lesson` → expect 403.

**Public landing:** Sign out → `/p/<slug>` for a `public` or `unlisted` offering should render without Clerk.

Legacy redirect: `/courses/investing-basics/:lesson` → `/offerings/investing-basics-2026-05/:lesson` ([`next.config.ts`](../next.config.ts)).

## See also

- [Architecture](./architecture.md)
- [Content layout](./content-layout.md)
- [MDX authoring](./mdx-authoring.md)
