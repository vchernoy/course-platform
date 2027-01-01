# Course platform

Git-backed LMS: each **offering** is `content/offerings/<slug>/` with `offering.yaml` and lesson MDX. Student UI uses Next.js App Router and Clerk. Students, admins and paid enrollments are YAML files in Git; drafts are in Vercel Blob; per-student state (progress, self-test scores, last opened pages, Telegram link, live payment state, referral clicks) and checkout credit holds are in Upstash Redis, keyed by verified email and backed up daily to the customer's private users repository ([student state](docs/user-state.md)). Clerk is only the login.

## Architecture (summary)

- **Content:** YAML defines modules and lesson slugs; `.mdx` files hold lesson bodies ([content layout](docs/content-layout.md)).
- **Rendering:** Lessons compiled with [`next-mdx-remote/rsc`](https://github.com/hashicorp/next-mdx-remote); KaTeX for math ([MDX authoring](docs/mdx-authoring.md)).
- **Routes:** Public **`/p/[slug]`** when offering `visibility` allows; public **`/s/[siteSlug]`** for simple sites when `site.yaml` allows; private **`/dashboard`** requires sign-in; **`/offerings/*`** require Clerk + access ([`config/students.yaml`](config/students.yaml), a paid enrollment or a household place) ([auth and visibility](docs/auth-and-visibility.md)). Admin URLs (see Key URLs) require Clerk + [`config/admins.yaml`](config/admins.yaml) **offering scopes** and **optional site scopes** ([admin authoring](docs/admin-authoring.md)).
- **Assets:** `/api/offering-assets/...` streams files under `assets/` after the same auth checks as lessons ([architecture](docs/architecture.md)).

Portal chrome: [`PortalHeader`](components/portal/PortalHeader.tsx), [`PortalBreadcrumbs`](components/portal/PortalBreadcrumbs.tsx), [`app/offerings/[offeringSlug]/layout.tsx`](app/offerings/%5BofferingSlug%5D/layout.tsx).

## Key URLs

"Team" below means a row in the customer's [`admins.yaml`](config/admins.yaml) whose assignment covers the offering or site; roles are `owner`, `editor` and `viewer` ([auth and visibility](docs/auth-and-visibility.md)).

**Public**

| Path | Access |
|------|--------|
| `/` | Anyone; signed-in users go to `/dashboard` |
| `/privacy`, `/terms` | Anyone |
| `/sign-in`, `/sign-up` | Clerk |
| `/p/[offeringSlug]` | Anyone when the offering is `public` / `unlisted` and open; owners and editors also see the page of a draft or scheduled offering |
| `/p/[offeringSlug]/thanks` | Same as `/p/[offeringSlug]` (after checkout) |
| `/p/[offeringSlug]/checkout` (POST), `/p/.../checkout/return` | Signed in (sends anonymous visitors to sign-in); starts Stripe Checkout or enrolls with a credit ([selling a course](docs/selling-a-course.md)) |
| `/s/[siteSlug]`, `/s/.../[pageSlug]` | Anyone when the site is open and not `private`; a `private` site: people in its `sharedWith`; the site's team always ([content layout](docs/content-layout.md)) |

**Students** (signed in)

| Path | Access |
|------|--------|
| `/dashboard` | Signed in; lists the offerings the user may open |
| `/dashboard/referrals` | Signed in |
| `/dashboard/messages` | Signed in; the person's own site contact-form conversations ([help questions](docs/help-questions.md#site-contact-form-write-to-us)) |
| `/offerings/[offeringSlug]`, `/offerings/.../[lessonSlug]`, `/offerings/.../help`, `/offerings/.../search` | `requireOfferingAccess` → `canViewOffering` ([`lib/authz.ts`](lib/authz.ts)): enrolled ([`students.yaml`](config/students.yaml), a paid enrollment record, a household place, or the short post-payment grant) once the offering is open; owners and editors always |
| `/offerings/[offeringSlug]/calendar` | Same as the offering (`canViewOffering`); `.ics` of its live sessions |
| `/offerings/[offeringSlug]/telegram` | Enrolled, offering open, and the offering has a Telegram group; redirects to the bot ([telegram](docs/telegram.md)) |

**Admin** (signed in and listed in an `admins.yaml`; the [`app/admin/layout.tsx`](app/admin/layout.tsx) checks this for every admin page)

| Path | Access |
|------|--------|
| `/admin`, `/admin/guide` | Any admin role |
| `/admin/offerings`, `/admin/sites` | Any admin role; lists only the offerings / sites the row covers |
| `/admin/offerings/[slug]`, `/admin/offerings/…/lessons/…/preview` | Team of that offering (any role) |
| `/admin/offerings/…/lessons/…/edit` | Owners and editors of that offering; **Publish** is for owners |
| `/admin/offerings/[slug]/questions`, `/admin/offerings/[slug]/selftests` | Owners and editors of that offering |
| `/admin/offerings/[slug]/outline` | Owners of that offering: add, rename, hide and reorder lessons and pages |
| `/admin/offerings/[slug]/enrollments` (and `…/enrollments/csv`), `/students`, `/referrals`, `/telegram` | Owners of that offering |
| `/admin/sites/[siteSlug]` | Team of that site (any role); creating, opening, hiding and deleting pages is for owners |
| `/admin/sites/…/pages/…/edit` | Owners and editors of that site; **Publish** is for owners |
| `/admin/sites/[siteSlug]/messages` | Owners and editors of that site |
| `/admin/groups` | Customer-wide owners (`owner` with a `platform` scope) |

**Save draft** uses **`DRAFT_BACKEND`** (`local` → `.data/drafts`, `blob` → Vercel Blob). **Publish** commits to the content repository when the source has `publish.tokenEnv`; otherwise it writes under `content/`, which is not available on Vercel ([admin authoring](docs/admin-authoring.md)).

**API**

| Path | Access |
|------|--------|
| `/api/offering-assets/[offeringSlug]/…` | Same as the offering (`canViewOffering`) |
| `/api/site-assets/[siteSlug]/…` | Anyone when the site is open and not `private`; otherwise signed in and on the team or in `sharedWith` |
| `/api/calendar/[offeringSlug]/[token]` | Calendar feed for calendar apps: the signed token names the user; enrolled (offering open) or owner/editor |
| `/api/subscribe` (POST) | Anyone, same-site form; "notify me about the next class" ([email list](docs/email-list.md)) |
| `/s/[siteSlug]/feed.xml` | Anyone; RSS of a public site's dated articles |
| `/api/view-as` (POST) | Owners and editors of the offering, same-site form |
| `/api/contact` (POST) | Anyone, same-site form; "Write to us" on site pages ([help questions](docs/help-questions.md#site-contact-form-write-to-us)) |
| `/api/video-link` (POST) | Same-site; renews a signed recording link for someone who may see that lesson ([Bunny](docs/video-bunny.md)) |
| `/api/course-log` (POST) | Same-site; minutes of a recording played and the Zoom link opened, for the signed-in student's own course log ([course log](docs/course-log.md)) |
| `/api/recording-upload` (POST) | Owners of the offering, same-site ([uploading recordings](docs/video-bunny.md#uploading-from-the-admin)) |
| `/api/admin-active-preview` (POST) | The team of the offering or site, same-site; the editor's live calculator preview |
| `/api/inbound-email` (POST) | Resend, verified by the webhook signature; replies by email ([help questions](docs/help-questions.md#replies-by-email)) |
| `/api/stripe/webhook` (POST) | Stripe, verified by the webhook signature (`STRIPE_WEBHOOK_SECRET`) |
| `/api/telegram/webhook` (POST) | Telegram, verified by the webhook secret header |
| `/api/cron/session-reminders`, `…/telegram-cleanup`, `…/enrollments-live`, `…/user-state-backup` | Vercel Cron with `Authorization: Bearer $CRON_SECRET` ([`vercel.json`](vercel.json)) |

Legacy: `/courses/investing-basics/:lesson` → `/offerings/investing-basics-2026-05/:lesson` ([`next.config.ts`](next.config.ts)).

## Quick start

**Prerequisites:** Node.js 22 (`engines` in [`package.json`](package.json)); a [Clerk](https://clerk.com/) application.

```bash
npm install
cp .env.example .env.local   # add Clerk keys — see docs/auth-and-visibility.md
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Without the Clerk keys every page answers with an error, public pages too.

To see a course, add the email you sign in with to [`config/students.yaml`](config/students.yaml); to see the admin, add it to
[`config/admins.yaml`](config/admins.yaml). Don't commit real people's emails: this repository is public. In dev, offering
footers may note allowlist-driven access.

## Documentation

| Doc | Topics |
|-----|--------|
| [docs/architecture.md](docs/architecture.md) | Offerings, routes, MDX pipeline, assets, visibility, search, admin scaffolding |
| [docs/admin-authoring.md](docs/admin-authoring.md) | Admin roles, ContentRepository, preview/publish roadmap |
| [docs/auth-and-visibility.md](docs/auth-and-visibility.md) | Clerk, `students.yaml`, `admins.yaml` (offering + optional site scopes), middleware, `/p`, `/s`, `/offerings`, admin routes, security boundaries |
| [docs/content-layout.md](docs/content-layout.md) | `offering.yaml`, `site.yaml`, `videos.yaml`, `assets/`, slugs, copying offerings |
| [docs/mdx-authoring.md](docs/mdx-authoring.md) | Components, Quiz, VideoPlayer, callouts, details, LaTeX |
| [docs/selling-a-course.md](docs/selling-a-course.md) | Paid enrollment: platform Stripe checkout with automatic enrollment, or a payment link; public course page, access length, extending access |
| [docs/video-bunny.md](docs/video-bunny.md) | Lesson recordings on Bunny Stream: library setup, signed playback, checks, cost |
| [docs/content-sources.md](docs/content-sources.md) | `config/sources.yaml`: customers, and the public and private repos their users and content come from |
| [docs/go-live.md](docs/go-live.md) | Go-live checklist |
| [docs/discounts.md](docs/discounts.md) | Discounts and discount codes |
| [docs/household.md](docs/household.md) | Household members |
| [docs/student-emails.md](docs/student-emails.md) | Emails to students |
| [docs/email-list.md](docs/email-list.md) | Email list (Kit): "notify me about the next class" |
| [docs/telegram.md](docs/telegram.md) | Telegram group for a stream |
| [docs/help-questions.md](docs/help-questions.md) | Help page, students' questions and replies; the site contact form |
| [docs/alerts.md](docs/alerts.md) | Alerts: hear about problems before students do |
| [docs/students-table.md](docs/students-table.md) | The admin's Students table |
| [docs/course-log.md](docs/course-log.md) | The dated log of course use, the printable course record for payment disputes, deletion |
| [docs/user-state.md](docs/user-state.md) | Student state in Redis (keyed by email), migration from Clerk metadata, daily backup and restore |
| [docs/e2e-stripe.md](docs/e2e-stripe.md) | End-to-end checkout test (Stripe sandbox) |

## Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Development server |
| `npm run build` | Production build |
| `npm run start` | Serve production |
| `npm run lint` | ESLint |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | `tsx --test "tests/**/*.test.ts"` and Vitest ([`vitest.config.ts`](vitest.config.ts)) |
| `npm run test:browser` | Playwright browser tests ([`playwright.config.ts`](playwright.config.ts)) |
| `npm run test:routes` | Playwright tests of the last production build's routes, signed in through a stand-in for Clerk ([`playwright.routes.config.ts`](playwright.routes.config.ts)) |
| `npm run check:content` | Compile and check every lesson and site page |

## Current status / scope

- Users and content come from any number of public and private repos per customer, listed in [`config/sources.yaml`](config/sources.yaml) and combined at build time ([content sources](docs/content-sources.md)).
- Auth: Clerk + YAML (`students.yaml` for learners; `admins.yaml` for the admin UI with owner, editor and viewer roles — **offering scopes** per row and **optional site scopes**). Owners grant access, credits, discount codes and refunds; owners and editors save drafts; owners publish.
- Filesystem-backed marketing/simple **sites** at **`/s/...`** (`content/sites/`); admin listing under **`/admin/sites`**.
- Offering-scoped lesson search under `/offerings/.../search`.
- Payments: Stripe Checkout; the webhook writes the enrollment to the customer's users repository ([selling a course](docs/selling-a-course.md)). Telegram groups per stream ([telegram](docs/telegram.md)).
- Drafts: **Save draft** via **`DRAFT_BACKEND`** (`local` filesystem under `.data/drafts`, or **`blob`** with **Vercel Blob** on production). **Publish** commits to the content repository when its source has `publish.tokenEnv`; otherwise it writes under `content/`, which works only off Vercel ([admin authoring](docs/admin-authoring.md)).
- `published` in `offering.yaml` is metadata-only at runtime.
