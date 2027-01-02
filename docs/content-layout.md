# Content layout

Filesystem layout for **offerings** and **simple sites**: YAML registries, assets, lessons/pages, and slug rules. Related: [Architecture](./architecture.md), [MDX authoring](./mdx-authoring.md), [Auth and visibility](./auth-and-visibility.md).

## `offering.yaml`

Path: `content/offerings/<offeringSlug>/offering.yaml`

Validated by [`lib/offering-yaml.ts`](../lib/offering-yaml.ts), loaded by [`lib/offerings.ts`](../lib/offerings.ts). Required fields include **`title`**, **`format`**, **`modules`** (non-empty). Each module has **`slug`**, **`title`**, **`lessons`** (non-empty); each lesson **`slug`**, **`title`**.

A key that the platform doesn't know, at any level, is [an error](#unknown-keys).

Optional fields:

- **`description`**, **`startDate`**, **`endDate`** — strings
- **`visibility`** — `private` \| `public` \| `unlisted` (omitted → private for `/p` routing; see [Auth and visibility](./auth-and-visibility.md))
- **`draft`**, **`opensAt`** — the whole offering unfinished, or opening at a set time (a date, or a date-time with an offset, like lessons). Until it opens, only the offering's owners and editors see its landing `/p/<slug>` (with a "Draft" or "Opens …" banner) and its course pages. For everyone else the landing is 404, checkout is off, it isn't listed on the home page, and enrolled students don't see it on their dashboard or in the course. `draft` wins over `opensAt`.
- **`published`** — boolean; metadata only, no runtime gate today (use `draft`)
- **`coverImage`** — path string under the offering folder; validated, not rendered in UI yet
- **`enrollment`** — the call to action on the public page `/p/<slug>` (needs `visibility: public` or `unlisted`): `amount` for platform checkout, or `paymentUrl` for a payment link. **`access.course`** (e.g. `3 months`) sets how long paid access lasts. See [Selling a course](./selling-a-course.md).

  ```yaml
  enrollment:
    status: open            # open | closed | waitlist
    price: "$299"           # display text
    paymentUrl: https://buy.stripe.com/...   # required when open; https only
    waitlistUrl: https://forms.gle/...       # optional, for status: waitlist (without it: "opens soon" and the notify-me form)
    note: "Includes recordings for 3 months after the last lesson."
  ```
- **`salesPage`** — the course's sales page when it is a page of a site rather than `/p/<slug>`: `salesPage: { site: investing-for-beginners, page: index }` (`page` defaults to `index`). The site must exist, belong to the same customer and have that page ([`lib/config-check.ts`](../lib/config-check.ts)). While the site is broken or deleted, or the page is missing, the build log and `npm run check:content` report an error, the build goes on, and the course does without its sales page, as described below. A site of another customer freezes this customer's sources ([Content sources](./content-sources.md#how-loading-works)). The course's 403 page (someone signed in who isn't enrolled) links to it (`/s/<site>`, or `/s/<site>/<page>`) only if that viewer may read the page right now, by the site page's own rules (draft, `opensAt`, `visibility`, `sharedWith`, `access`), and only while the offering itself is open (not `draft`, past `opensAt`). Otherwise it falls back to `/p/<slug>` when that is open to everyone. Referral links of the course point to the sales page (`?ref=…&c=<slug>`) when anyone may read it, and clicks there count for the course while the page stays its sales page ([discounts](./discounts.md#referral-links)). "This course is open for enrollment" follows the offering's `enrollment`, as on `/p/<slug>`: checkout needs the offering's own page to be public or unlisted. See [Auth and visibility](./auth-and-visibility.md#dashboard-offerings-legacy-courses).
- **`messenger`**: a Facebook Messenger link, e.g. `messenger: m.me/YourPage?ref=Support`. It shows as "Prefer Messenger? Message us on Facebook Messenger" under the Help form and under this course's contact forms (`<ContactForm offering=…>`), so people can pick that channel instead of email. Only `m.me/<page>` links, optionally with `?ref=<word>`, are accepted ([`lib/messenger.ts`](../lib/messenger.ts)). `site.yaml` takes the same `messenger:` for contact forms without a course.

### Lessons and pages

For a live course, **each lesson is one live session** (e.g. one 2–3 hour Zoom lesson) and its `pages` are that session's **topic pages**. The dashboard shows the size as "9 lessons" (or "3 lessons · 8 pages" when sessions have several pages).

The older spelling, `modules:` with `lessons:` inside, means exactly the same and still works; use one or the other in a file. Optional lesson fields:

| Field | Example | Effect |
|-------|---------|--------|
| `date` | `"2027-03-01"` | "Live session 2027-03-01" on the course overview |
| `description` | `"Roth IRA, 401(k), HSA"` | Short summary under the lesson on the course overview |
| `video` | `lesson-01-recording` | The session recording (an id in `videos.yaml`) is shown at the top of the lesson's **first page**, with the same signed, customer-scoped player as `<VideoPlayer>`; nothing is shown until the `videos.yaml` entry exists |
| `module` | `"Module 1 · Stocks and bonds"` | A heading above the lesson in the sidebar, the course overview and the public syllabus. Consecutive lessons with the same `module` share one heading. Leave it out for no headings |

```yaml
lessons:
  - slug: lesson-01
    title: "Lesson 1 · Retirement accounts"
    module: "Module 1 · Retirement"
    date: "2027-03-01"
    video: lesson-01-recording
    pages:
      - { slug: roth-ira, title: Roth IRA }
      - { slug: traditional-401k, title: "401(k)" }
```

### Live sessions

A lesson can describe its live session. Before and during the session, the lesson's **first page** starts with a **Live session** block:
- the date;
- the time in PT / MT / CT / ET, and in the viewer's own zone;
- the topics;
- **Join on Zoom**, the Meeting ID and the passcode.

When the session ends, the block disappears by itself: no draft switch, no deploy. The recording (`video:`) shows in the same place once it's in `videos.yaml`.

```yaml
opensBeforeLive: 1h          # optional: each lesson with a session opens 1h before it (an explicit opensAt wins)
lessons:
  - slug: lesson-08
    title: "Lesson 8 · Target date funds and robo-advisors"
    live:
      at: "2027-06-20T09:00:00-07:00"   # quoted, with an offset
      duration: 2h                      # default 2h; 90m, 1h30m…
      topics: [Robo-advisors, Tax Harvesting, Asset Location]
      zoom:
        url: https://zoom.us/j/…        # https only
        meetingId: "832 …"
        passcode: "…"
    pages: …
```

- **Extra text:** put it in `<lesson folder>/live.mdx` (MDX, Russian notes allowed): what to read before class, homework, where to ask questions. It's shown inside the block.
- **Where else it shows:**
  - the course overview shows each session's date and time, and a **Next live session** banner;
  - the dashboard shows the next session on the course card;
  - **Add all sessions to calendar** downloads `/offerings/<slug>/calendar`.
- **Calendars for students:**
  - **One session:** before it starts, the lesson's block has **Add to calendar: Google Calendar · Apple / Outlook (.ics)**. Google opens with the event filled in; the .ics is `/offerings/<slug>/calendar?lesson=<lesson folder>`.
  - **Subscribe to all of them:** under the **Next live session** banner each signed-in student gets a personal subscription link (Google Calendar, or `webcal://` for Apple and Outlook). Calendar apps fetch it every few hours, so a moved session moves in their calendar too. The link carries no email; each fetch checks that the person may still open the course, so it stops working after a refund. To revoke every link at once, set or change `CALENDAR_FEED_SECRET` in Vercel (without it the links are signed with the Clerk secret key).
  - **In emails:** link to the lesson page (`https://activepress.app/offerings/<slug>/<first page>`), where students sign in and see the buttons. Don't put the Zoom link in an email: emails get forwarded.
- Every calendar entry has the topics, the Zoom details and a link back to the lesson.
- **Reminder emails the day before:** add `liveReminders: true` to `offering.yaml` ([student-emails.md](student-emails.md#reminders-the-day-before-a-live-session)).
- **Who sees the Zoom details:** enrolled students and the offering's editors only. They're read on the server after the access check and never sent to the browser otherwise. The public page shows only the date, time and topics, without the link. Keep Zoom details in a **private** content repository.
- **A personal Zoom link per student (Zoom registration, #68):** instead of one shared link, write

  ```yaml
  zoom: { registration: true, meetingId: "832 1234 5678" }   # no url, no passcode
  ```

  Each enrolled student then sees **their own** Join on Zoom link on the lesson page. The first time
  they open it, the platform registers them in that meeting and approves them; a full refund cancels
  the registration, so the link stops working (unless another purchase, a `students.yaml` row or a place in another buyer's household
  still gives access). The refund cancels every registration made through that payment: under each
  verified address of the buyer's account, and of the [household members](household.md) who lose access
  with it. Each one is checked on their own, so a member who also bought the course, or has a place in
  another household, keeps their link. A partial refund cancels nobody. A card dispute of the payment cancels the same registrations, and after a
  win the platform registers and approves each person again by itself when they next open the lesson. The course team sees a note instead (start the
  meeting from your Zoom app). Calendar entries and emails carry the lesson link only.

  **The host's denial stands (#119).** Someone you **deny** in Zoom (Registrants) gets no link and is
  never registered or approved again by the platform: they see a note to write to the course team.
  Their access to the course doesn't change. To let them in, **approve** them in Zoom; the link is there
  the next time they open the lesson. When you deny someone who already has a link, the page may show the
  old one for up to 10 minutes. A denial is by email address and meeting. While Zoom can't be asked, a
  student whose link isn't known yet sees the note to try again, and nobody is approved.

  The platform never denies anyone; after a refund or closed access it **cancels** the registration. In
  case Zoom shows those among the denied too, it remembers what it cancelled: the ids of the
  registrations, per meeting, in the person's `zoomPayments` state under `cancelled`
  ([user-state.md](user-state.md)). When access comes back (say, they buy again), a denied
  registration with a remembered id is approved like a new one. So is the newest remembered one when Zoom
  refuses to register the person again but shows them neither as denied nor as pending. Then the record
  is removed, so if you deny them later, that stands. What this means in rare cases:
  - denied by you first, refunded later: the platform had nothing to cancel, so the denial stands even
    after they buy again;
  - denied by you while they have no access, on the same registration the platform had cancelled: it can't
    be told apart, so they are approved when access comes back. Deny them once more and it stands;
  - no record (cancelled before the platform kept one, or saving it failed): a denied entry counts as
    yours. They see the note, and you approve them in Zoom. If Zoom refuses to register them again without
    showing them as denied, they see the note to try again instead, until you let them in from Zoom.
    The platform has kept this record since December 2026: someone whose registration was cancelled
    before that may need your approval once when they come back.

  One-time setup in Zoom (owner):
  1. One **recurring meeting** for the cohort, **Registration: required**, "attendees register once
     and can attend any of the occurrences". Use the same `meetingId` for every session.
  2. Registration **approval: manual**, so people who register with the meeting ID on their own stay
     pending. Turn off "Allow attendees to join from multiple devices", and keep the waiting room on.
  3. In the Zoom App Marketplace, a **Server-to-Server OAuth** app with the scopes
     `meeting:read:list_registrants:admin`, `meeting:write:registrant:admin` and
     `meeting:update:registrant_status:admin` (names as of 2026; older apps: `meeting:read:admin`,
     `meeting:write:admin`). Put its credentials in **Vercel** (never in a repo or chat):
     `ZOOM_ACCOUNT_ID_<CUSTOMER>`, `ZOOM_CLIENT_ID_<CUSTOMER>`, `ZOOM_CLIENT_SECRET_<CUSTOMER>`
     (e.g. `ZOOM_ACCOUNT_ID_VCHERNOY`).
  4. Optionally turn off Zoom's own confirmation emails: the link is on the lesson page.

  Without the credentials students see "Your personal Zoom link isn't ready" (and the server logs
  why). A forwarded personal link still lets one person in under the student's name, but only one at
  a time, and it stops working after a refund.
- **Lesson 1 when you use `opensBeforeLive`:** give it `opensAt` with a past date so it's open from the start.

### Student progress

Every lesson page ends with **Mark as done**. Done pages get a ✓ in the course menu; the course page
shows "5 of 44 pages done" and a **Continue** button to the last page the student opened, with a link to
the first page not done yet when that is another one (nothing opened yet: the button leads to the first
page not done). Below it are the self-tests without a saved score. Only pages open to the student count:
drafts, scheduled and removed pages are never offered. Opening pages while **viewing as a student** or
visitor isn't remembered. The dashboard card shows the same count. Nothing to configure: progress is kept per person (server-side, never sent to
the browser as a whole) in Upstash Redis keyed by their email, or in their Clerk account without Redis
([student state](user-state.md)); the daily backup copies it to the customer's users repository.
Renaming a page's slug drops its ✓. The marks take at most 6,000 bytes per person, about 200 pages (fewer with long names).
Past that, a new ✓ makes room: the marks of this course's hidden and scheduled pages go first, unless
they still fit at the end, then the person's other courses lose theirs, oldest first, then this course's
latest pages.

### Announcements

Short notes at the top of the course page, newest first, for example "Lesson 3 moves to Sunday" or "Homework for Saturday". The dashboard card shows the two newest titles. Only enrolled students and editors see them; keep the file in a **private** content repository.

`content/offerings/<slug>/announcements.yaml`:

```yaml
announcements:
  - id: lesson-3-moved            # lowercase, unique
    date: 2027-01-12              # when it appears (or "2027-01-12T09:00:00-08:00")
    title: Lesson 3 moves to Sunday
    body: |                        # optional Markdown: links, lists, tables, callouts, :ru[…] (no MDX components)
      Same time, **9:00 PT**. The Zoom link is on the lesson page.
    until: 2027-01-18             # optional: hidden after that day ends (UTC)
  - id: draft-note
    date: 2027-01-20
    title: Not ready yet
    draft: true                   # editors only, marked Draft
```

Editors also see future (**Scheduled**) and **Draft** announcements, marked. After `until`, an announcement disappears for everyone. An invalid file is logged and shows nothing; it never breaks the course page.

### Draft and scheduled pages

Any lesson or page can be held back from students until it's ready. Owners can do it in the admin too, where new lessons and pages [start hidden](./admin-authoring.md#course-outline):

| Field | Example | Effect |
|-------|---------|--------|
| `draft` | `true` | Hidden from students until you remove it (or set `false`) |
| `opensAt` | `2027-03-01` or `"2027-03-01T09:00:00-08:00"` | Hidden until that moment, then opens on its own. A date alone means midnight UTC; add a time with an offset for an exact moment |

On a lesson, the setting applies to all its pages. A page with both its own and its lesson's `opensAt` opens at the later one. `draft` always wins.

- **Students** don't see a held-back page anywhere: it's left out of the sidebar, the overview, search, next/previous links and the dashboard page count, and its URL is "not found". A lesson with no open pages disappears (and a `module` heading with no open lessons).
- **Owners and editors** of the offering (`config/admins.yaml`, role `owner` or `editor` on a scope that grants the offering) see every page, marked **Draft** or **Opens …**, with a note at the top of the page. They can open the course without being enrolled.
- **The public page** (`/p/<slug>`) lists scheduled lessons and pages in the syllabus, but not drafts.
- **Unlisted offerings and sites** (`visibility: unlisted`) work like drafts for listings. Students and visitors never see them on the home page or dashboard, though anyone with the link can open them. Owners and editors see them on their dashboard under **Available**, marked **Unlisted**. Use it for test content and for courses before launch.
- **View as student / visitor:** owners and editors get a thin bar above the course and its public page.
  - **View as student** hides drafts, unopened lessons and editor notes, exactly as an enrolled student sees them, and keeps access to the course.
  - **View as visitor** shows the course as someone who hasn't paid: the course redirects to the public page, which shows the price and the **Pay & enroll** button. Payments are turned off in this mode. It only applies to offerings with a public page; others stay in the editor view.
  - **Back to editor view** ends it. The mode lasts up to 8 hours and applies to every offering you edit; for anyone else the setting has no effect.

```yaml
lessons:
  - slug: lesson-01
    title: "Lesson 1 · Stocks"
    pages:
      - { slug: lesson-01-overview, title: Overview }
      - { slug: lesson-01-extra, title: Extra reading, draft: true }
  - slug: lesson-02
    title: "Lesson 2 · Bonds"
    opensAt: "2027-03-08T09:00:00-08:00"   # an hour before the live session
    pages:
      - { slug: lesson-02-overview, title: Overview }
```

Because the pages are rendered per request, a scheduled page opens at its time without a deploy. Removing `draft: true` needs the usual content deploy.

## `videos.yaml`

Path: `content/offerings/<offeringSlug>/videos.yaml`

Optional registry for `<VideoPlayer assetId="..." />`. Keys are asset ids (slug-like). Owners can also [upload a recording from the admin](./video-bunny.md#uploading-from-the-admin), which adds the entry. Entries include `provider` (`bunny` \| `youtube` \| `vimeo` \| `cloudflare`), provider-specific ids, optional `title`. For paid recordings use `provider: bunny` with `libraryId` and `videoId` ([Bunny Stream](./video-bunny.md)). `youtube` takes the 11-character `videoId` and embeds through youtube-nocookie.com.

`limited: true | false` says whether a video plays only until the student's recordings date (`access.recordings` in `offering.yaml`; see [Selling a course](./selling-a-course.md#lessons-forever-recordings-for-a-while)). Default: Bunny videos are limited, others are not.

```yaml
videos:
  lesson-01-recording:
    provider: bunny
    libraryId: 123456
    videoId: c5bf84e8-…          # limited by default
  intro-to-roth:
    provider: youtube
    videoId: dQw4w9WgXcQ         # always open
  bonus-qa:
    provider: bunny
    libraryId: 123456
    videoId: 9f2e…
    limited: false               # a Bunny video that never expires
```

See [MDX authoring](./mdx-authoring.md) for embed patterns and env vars.

## `resources.yaml`

Path: `content/offerings/<offeringSlug>/resources.yaml`

Optional registry for `<ResourceLink assetId="..." />`. Keys are asset ids (same slug-like rules as `videos.yaml`). Each entry has **`type`**: `local` \| `external`.

- **`local`** — **`label`**, **`path`**: relative path under `assets/` using `/` separators. Each path segment must satisfy **[`isSafeAssetSegment`](../lib/slug.ts)** (letters, digits, `.`, `_`, `-`; not [`isSafeSlug`](../lib/slug.ts)). Typical filenames such as `worksheet-1.pdf`, `chart-v1.png`, and `roth_worksheet.pdf` are valid segments.
- **`external`** — **`label`**, **`url`** (`http:` or `https:` only), optional **`warning`** shown below the link.

Validated by [`lib/offering-resources.ts`](../lib/offering-resources.ts). Missing file on disk for a local entry surfaces an amber helper in the lesson (same spirit as unknown `assetId`).

## `assets/`

Path: `content/offerings/<offeringSlug>/assets/`

Binary files (images, PDFs, etc.) served through [`app/api/offering-assets/[offeringSlug]/[...path]/route.ts`](../app/api/offering-assets/%5BofferingSlug%5D/%5B...path%5D/route.ts). Same Clerk + allowlist checks as lessons, and per file: a file that lessons use (images, links, `ResourceLink`, `ActiveDocument` files...) is served only to people who can open one of those lessons now, so a draft or scheduled lesson's attachment stays hidden until it opens; other files (the cover, unused files) need course access only. See [Auth and visibility — Per-file asset access](./auth-and-visibility.md#per-file-asset-access).

## Sites (`site.yaml` + `pages/`)

Path: **`content/sites/<siteSlug>/`**

- **`site.yaml`** — validated by [`lib/site-yaml.ts`](../lib/site-yaml.ts), loaded by [`lib/sites.ts`](../lib/sites.ts). Required: **`title`** (non-empty string), **`navigation`** (array; may be empty). Each nav item has **`title`** and **`page`** (`index` for the home file, or any safe slug matching a page file). Optional **`visibility`**: `private` \| `public` \| `unlisted` (omitted → **`private`**), **`draft`**, **`opensAt`**, **`sharedWith`** and per-page **`pages:`** settings (see [Who sees a site and its pages](#who-sees-a-site-and-its-pages)). **`loadSite`** also requires **`pages/index.mdx`** and that every **`navigation[].page`** resolves to an existing **`pages/<page>.mdx`** (for `index`, **`pages/index.mdx`**).
- **`pages/index.mdx`** — rendered at **`/s/<siteSlug>`**.
- **`pages/<pageSlug>.mdx`** — rendered at **`/s/<siteSlug>/<pageSlug>`** (requests to **`/s/<siteSlug>/index`** redirect to **`/s/<siteSlug>`**).

### Who sees a site and its pages

Two separate questions ([#73](https://github.com/vchernoy/course-platform/issues/73)):

- **Is it finished?** `draft: true` or `opensAt` (same format as for lessons) on the whole site or one page. Until it opens, only the site's **team** (owners, editors and viewers with a `sites` scope in [`config/admins.yaml`](../config/admins.yaml)) can open it, whatever its visibility. A scheduled page opens on its own, no deploy needed.
- **Who sees it once it is?** `visibility`:
  - `public`: everyone; listed on the home page; indexed by search engines. The home page and the dashboard link to the site's home page, or, while that page is narrowed to `unlisted` (say, a course's sales page before launch), to the first menu page anyone may find; a public site with no such page is not listed ([`lib/site-access.ts`](../lib/site-access.ts) `siteEntryPage`);
  - `unlisted`: anyone with the link; not listed, not indexed (`noindex, nofollow`);

  Indexed pages are also listed in `/sitemap.xml` (with `/robots.txt` pointing to it), for search engines ([`lib/sitemap.ts`](../lib/sitemap.ts)): the home page, public course pages and every site page a signed-out visitor can read that isn't `noindex`, except pages whose main copy is [elsewhere](#article-dates-canonical-links-and-the-rss-feed).

  - `private` (the default): the team, plus the people in **`sharedWith`**, signed in with that email. Everyone else gets **404**.

```yaml
title: Investing for Beginners
visibility: public
navigation:
  - { title: The course, page: index }
  - { title: Compound interest, page: compound }
pages:
  compound: { visibility: unlisted }      # link only, not in the menu, not indexed
  new-post: { draft: true }               # team only, marked Draft
  spring-sale: { opensAt: "2027-03-01T09:00:00-08:00" }
  review-copy:
    visibility: private
    sharedWith:                            # emails: keep them in a private content repository
      - reviewer@example.com
```

| `draft` / not open yet | `visibility` | Who can open it | In the menu | Indexed |
|---|---|---|---|---|
| yes | any | the team | the team (marked) | no |
| no | private | the team + `sharedWith` | for them | no |
| no | unlisted | anyone with the link | only if the whole site is unlisted | no |
| no | public | everyone | yes | yes |

Rules:

- A page can only **narrow** its site (`public` › `unlisted` › `private`); a wider page is a validation error. `sharedWith` is allowed only where the result is private.
- A draft or not-yet-open site hides all its pages. A page opens at the later of its own and its site's `opensAt`; `draft` always wins.
- A site's `sharedWith` people see all its private pages; a page's `sharedWith` adds people for that page only.
- The menu (`navigation`) lists only pages the viewer may open. The team sees every page, with a label (Draft, Opens …, Private, Unlisted) and a note at the top of the page.
- The header also shows an account link after the menu: **Sign in** (Russian pages: **Войти**) for a signed-out visitor, back to the same page (query included) after signing in, where Clerk also offers **Sign up**; **My courses** (**Мои курсы**), the dashboard, once signed in.
- Keys under `pages:` must name existing page files. A setting this file doesn't have, here or anywhere else in `site.yaml`, is [an error](#unknown-keys).
- This is about visibility. The admin editor's **draft** (save / discard / publish) is about unpublished edits to a file.

### Article dates, canonical links and the RSS feed

Optional settings for articles, under `pages.<slug>` ([#47](https://github.com/vchernoy/course-platform/issues/47)). A page without them stays as it is.

```yaml
articleNavigation:
  index: articles
  pages: [fees, compound-interest]
pages:
  fees:
    date: 2026-05-01                       # published
    updated: 2026-06-02                    # last changed; not before date
    canonical: https://example.com/fees    # only when another copy is the main one
    originals:                             # where it was published before
      - https://example.com/fees
```

| Setting | Value | Effect |
|---|---|---|
| **`date`** | a real calendar date, `YYYY-MM-DD` | Shown above the article in the page's language, in the structured data (`datePublished`) and as `article:published_time`. Puts the article in the feed. |
| **`updated`** | the same, not before `date` | Shown next to `date` when it is another day; `dateModified` and `article:modified_time`. |
| **`canonical`** | a full `https://` address | Search engines are told that copy is the main one (`rel=canonical`), and the page leaves our sitemap and its language pair (`hreflang`). People can still open, share and find it here. The page's own address changes nothing, also with a slash at the end, with `www.`, or as `/s/<siteSlug>/…` of a [mounted site](./content-sources.md#publishing-a-language-section). |
| **`originals`** | a list of `https://` addresses, each once | A record of the old addresses. Nothing shows them. |

- Dates are calendar dates without a time zone: every reader sees the same day. They don't publish or hide anything; that is `opensAt` and `draft`.
- The date line and the structured data belong to the [article navigation](./content-sources.md#navigation-on-public-articles), so they show on public pages listed in `articleNavigation.pages`. The content check warns about a `date` on any other page.
- A wrong value is an error in the content check, with the setting's name.

**RSS feed:** `/s/<siteSlug>/feed.xml`, or `/s/<site>/<section>/feed.xml` for a [mounted site](./content-sources.md#publishing-a-language-section) (the old address redirects there). It has the pages in `articleNavigation.pages` that have a `date` and that a signed-out reader can find and read, newest first: title, description (the first prose paragraph) and link, not the full text. Draft, scheduled, private, unlisted, members-only and group pages are never in it. It is cached like the pages, so a change of a scheduled page shows within about ten minutes. While it has at least one article, the site's public pages link it in their head, so feed readers find it from any page address. A site that isn't public, or has no page anyone may find, answers 404 ([`lib/site-feed.ts`](../lib/site-feed.ts)).

### Link previews and branding

The platform is **ActivePress** ([`lib/brand.ts`](../lib/brand.ts)): its icons (`app/icon.svg`, `app/favicon.ico`, `app/apple-icon.png`, `public/icon-*.png`, sources in `brand/`) and its default link preview (`app/opengraph-image.png`) apply to the home page, sign-in, dashboard and course pages.

A site is the author's brand. A preview includes its name, the page title and a short description:
the home page uses the site title; other pages use their menu title, first heading or slug. The
description comes from the first prose paragraph.

For an already-published public page that anyone can read, set `pages.<slug>.image` to a JPEG or
PNG in the site's `assets/` directory (1200×630 recommended). At build time, ActivePress copies the
cover into a static, content-addressed URL; changing the image changes that URL. A PNG cover is
re-encoded as JPEG (transparent areas become white) when that makes the file smaller, because
link-preview crawlers fetch covers often; a JPEG cover is copied unchanged. The public page
uses the same cover for Open Graph and Twitter. A page without an eligible cover uses the generic
ActivePress preview. Private, draft, not-yet-open, unlisted, and members/group-only pages never
export a cover to the static directory. Local `dir:` sources opt out because permissions can change
outside a deployment. If a scheduled page opens after the build, its cover appears after the next
build. Old `/opengraph-image` links redirect to the matching static cover or the generic image, and
an earlier PNG URL of a cover that is now served as JPEG redirects to the JPEG while that cover is
still exported.

### `assets/` (sites)

Path: **`content/sites/<siteSlug>/assets/`**

Optional binaries (images, PDFs, text files, etc.). Served via [**`/api/site-assets/[siteSlug]/[...path]`**](../app/api/site-assets/%5BsiteSlug%5D/%5B...path%5D/route.ts):

- **Open public or unlisted** site: assets are served **without Clerk** (same as `/s/*` HTML).
- **Private, draft or not-yet-open** site: requires **Clerk** and the site's team (`sites` row in [`config/admins.yaml`](../config/admins.yaml)) or, once open, a `sharedWith` email of the site or any of its pages; see [Auth and visibility — Site asset API](./auth-and-visibility.md#site-asset-api).
- **Files that pages use** follow those pages: an image of a draft, scheduled, private (`sharedWith`) or group (`access`) page is served only to people who can read that page (or another page using it); everyone else gets 404, as for a missing file. Files no page uses follow the site. See [Per-file asset access](./auth-and-visibility.md#per-file-asset-access).

MDX under **`pages/`** rewrites **`](../assets/...`** to that API (see [`prepareSiteMdxSource`](../lib/mdx-site-compile.tsx)). Path segments must satisfy **[`isSafeAssetSegment`](../lib/slug.ts)** after URL decoding.

Site MDX uses [`lib/mdx-site-compile.tsx`](../lib/mdx-site-compile.tsx) — **`SiteImage`** / default **`img`**, callouts, math and ActiveMD calculators (`active-md` fences or `<ActiveDocument>` from the site's `assets/`) — not lesson-only components (`CourseImage`, `Quiz`, etc.).

## Unknown keys

`offering.yaml` and `site.yaml` are refused when they have a key that the platform doesn't know, on any level ([`lib/yaml-keys.ts`](../lib/yaml-keys.ts)). Ignored, a misspelled key would do harm in silence: with `drafts: true` a lesson that should be hidden is open to students. The message has the place, the key, and the known key it looks like, or all known keys. It leaves out a key that isn't a plain word, and any key under `zoom:`, because with a missing space or colon a value such as the passcode is a part of it:

```text
offering.yaml: lessons[2].pages[0].drafts is not a page setting (did you mean draft?)
site.yaml: navigation[1].icon is not a navigation setting (use title, page)
```

- Write notes to yourself as comments (`# …`), not as keys of your own.
- What stands directly under `pages:`, `redirects:` and `mountPages:` of a site are names, not settings; each has its own rules. `topics` of a page is [checked separately](./topic-taxonomy.md).
- Like any other mistake in the file, it takes the whole course or site away until it's corrected: its pages answer "not found", checkout is off and it's in no list. Nothing opens that was closed, and the students keep their enrollment. Its team sees the message in the admin, in the list and in place of its pages there. `npm run check:content` finds it before that, also [on pull requests](./content-sources.md#checking-content-on-pull-requests).
- For developers: the known keys stand next to each type, and the code doesn't compile when a field is added to the type only.

## Lesson structure

- Files: `content/offerings/<offeringSlug>/<moduleSlug>/<lessonSlug>.mdx`
- **`lessonSlug`** and **`moduleSlug`** must match entries in `offering.yaml`
- Lesson compilation: [`app/offerings/[offeringSlug]/[lessonSlug]/page.tsx`](../app/offerings/%5BofferingSlug%5D/%5BlessonSlug%5D/page.tsx)

Relative images from a lesson typically use `../assets/...`; the loader rewrites those URLs for the authenticated asset route.

## Creating a course from the template

`templates/live-course/` is a 9-lesson live course (one session per week, one topic page and one recording slot per lesson). Create a course from it:

```bash
# into this repository's content/offerings/
npm run new-offering -- spring-2027 --title "Investing foundations — Mar 2027" --start 2027-03-01
# or into a (private) content repository checked out next to this one
npm run new-offering -- spring-2027 --title "..." --start 2027-03-01 --to ../my-course-content
```

It fills the title, start/end dates and one session date per lesson (`--weeks-apart 2` for every other week; omit `--start` for no dates), validates `offering.yaml`, and never overwrites an existing folder. Then rename lessons, add topic pages, add each recording to `videos.yaml` after the session ([Bunny Stream](./video-bunny.md)), and enroll students.

## Copying an offering for a new run

1. Duplicate `content/offerings/<old-slug>/` to a **new folder name** (new slug).
2. Edit `offering.yaml`: title, dates, format, modules/lessons as needed.
3. Adjust or replace lesson `.mdx` under `module-*`.
4. Grant access: add the new slug to each enrolled email’s **`offerings`** in [`config/students.yaml`](../config/students.yaml).

If the offering should have a public brochure page, set **`visibility`** accordingly ([Auth and visibility](./auth-and-visibility.md)).

## Adding a lesson

1. Append `{ slug, title }` under the correct module **`lessons`** in `offering.yaml`.
2. Create `content/offerings/<offeringSlug>/<moduleSlug>/<lessonSlug>.mdx`.

## Slug rules

Slugs for offerings, modules, and lessons must satisfy [`isSafeSlug`](../lib/slug.ts) / `assertSafeSlug`: practical constraint is lowercase URL-safe segments (letters, digits, hyphens) consistent with route params and file paths. Invalid slugs yield validation errors at load time or `notFound()` in routes. **Site** page slugs (except the logical name **`index`**) follow the same rule.

**Reserved slugs:** a page can't be named **`help`**, **`search`**, **`calendar`** or **`telegram`**, because these are other addresses of the course (`/offerings/[offeringSlug]/search` is its [search page](./architecture.md#search)), nor **`live`**, because `live.mdx` is the lesson's live-session note. A lesson can't be named **`assets`** or **`config`**, which are other folders of the course. Any of them is an error that names the place ([`lib/reserved-slugs.ts`](../lib/reserved-slugs.ts)).

**One slug, one page:** each page of a course needs a slug of its own, whichever lesson it is in, because its address is `/offerings/<offeringSlug>/<lessonSlug>` without the lesson's folder. Each lesson needs its own too: it is the folder's name. A slug used twice is an error that names both places. A lesson and one of its pages may share a slug.

## See also

- [Architecture](./architecture.md)
- [Auth and visibility](./auth-and-visibility.md)
- [MDX authoring](./mdx-authoring.md)
