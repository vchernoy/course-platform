# Content sources: customers, repos, users and courses

Users and course content can come from **any number of repositories**, public or private, grouped by **customer**. The list lives in [`config/sources.yaml`](../config/sources.yaml) in this repository. Related: [Content layout](./content-layout.md), [Auth and visibility](./auth-and-visibility.md).

## Model

```text
customer "vchernoy"
  ├─ self                               (this repo: samples, public webinars)
  ├─ vchernoy/investing-users           (private: students.yaml for all classes)
  ├─ vchernoy/investing-basics-2027-01  (private: one paid course, maybe its own students.yaml)
  └─ vchernoy/investing-public-events   (public: free webinars, promo site)
customer "acme-academy"
  └─ acme/academy-content               (private: their users, admins and courses)
```

Every source has the same layout, and **each part is optional**. A repo can hold only users, only one course, or everything:

```text
config/students.yaml
config/admins.yaml
content/offerings/<slug>/...   # courses, webinars (see content-layout.md)
content/sites/<slug>/...       # public promo or blog sites
```

**Rules**

- **Union, never replace.** All of a customer's `students.yaml` files are combined. The same email in several files gets the union of its offerings. `admins.yaml` files are combined the same way.
- **Customers are isolated.** A customer's students and admins files only apply to that customer's offerings and sites:
  - A student listed in customer A's files never gets access to customer B's course, even if the slug is listed.
  - An admin's `platform` scope means "all of this customer's offerings and sites".
- **Slugs are global.** Offering and site slugs appear in URLs, so they must be unique across all sources and customers. A duplicate is reported as an error that names both sources, and the customer who had the name first keeps it ([below](#when-two-sources-have-the-same-name)).
- **Visibility is per offering or site,** as before: `private` content needs sign-in plus enrollment; `public` and `unlisted` have public pages. A public repo can still contain private offerings, but anyone can read their source on GitHub, so put paid material in private repos.

## `config/sources.yaml`

```yaml
customers:
  - id: vchernoy                 # lowercase slug, unique
    title: Investing classes     # optional
    sources:
      - self: true               # this repository (at most one customer may list it)
      - repo: vchernoy/investing-users
        tokenEnv: GITHUB_TOKEN_VCHERNOY
      - repo: vchernoy/investing-basics-2027-01
        tokenEnv: GITHUB_TOKEN_VCHERNOY
        ref: main                # optional branch or tag
      - repo: vchernoy/investing-public-events   # public: no token needed
      - repo: vchernoy/monorepo
        path: classes/2027       # optional: use a subfolder as the source root
        id: classes-2027         # optional: short name (default derived from repo)
      - dir: ../local-course     # a folder on disk (local development, self-hosting)
```

A GitHub content source may also take `publish: { tokenEnv: NAME }`: owners then publish lesson and page drafts from the
admin as commits to it, with that separate write token ([admin-authoring.md](./admin-authoring.md#git-backed-publish)).

Optional per customer: `bunnyLibraries: ["123456"]`, the Bunny Stream libraries whose lesson recordings this customer may sign ([Bunny Stream](./video-bunny.md)).

Optional per customer: `telegramChats: ["-1001234567890"]`, the Telegram groups this customer owns. A listed group is paused while an offering of another customer names it; a group nobody lists works as before ([Telegram](./telegram.md#which-customer-a-group-belongs-to-116)).

`tokenEnv` is the **name** of an environment variable, never the token itself. The file is validated, and a value that looks like a token is rejected.

Without `config/sources.yaml`, this repository is the only source (customer `default`).

## How loading works

1. Before `next build`, the npm `prebuild` script runs [`scripts/sync-sources.ts`](../scripts/sync-sources.ts). It shallow-clones every `repo:` source into `external-content/<customer>/<source-id>/` (gitignored). The token is passed as a one-off HTTP header, so it's never stored in the clone, the git config or logs. The build log lists each source and what it provides:

   ```text
   [content-sources] vchernoy/self (self): students, admins, 2 offering(s), 1 site(s)
   [content-sources] vchernoy/vchernoy-investing-users (vchernoy/investing-users): students
   ```

   Right after cloning, everything except `config/` and `content/` (under the source's `path:`, if set) is deleted, along with `.git`. Other files in a source repository, such as a README, scripts or raw exports with personal data under `imports/`, never reach the build. They can't be bundled or served.

   Symbolic links are never followed. Among those other files a link is deleted like the rest, and the log names it. Inside `config/` or `content/`, or in place of one of these folders, it could lead to another customer's files: the source is refused and that customer is frozen, as for a source that can't be fetched (below).

2. `next.config.ts` bundles `content/`, `config/` and `external-content/` into the server functions.
3. At request time, [`lib/content-roots.ts`](../lib/content-roots.ts) combines all sources. [`lib/students.ts`](../lib/students.ts) and [`lib/admin-auth.ts`](../lib/admin-auth.ts) check access against the customer that owns the offering or site.

**When a source can't be fetched**

- **On Vercel** (or with `SOURCES_STRICT=1`), that customer is **frozen**: their sources are replaced with the last good copy from an earlier build, and every other customer deploys as usual (see "One customer's problem" below). Without a good copy, the build fails and names the source; the previous deployment keeps serving. Either way a deploy can't silently drop a customer's students or courses.
- **Locally**, the source is skipped with a warning, so you can work on public content without tokens.

**When a config file has a mistake**

After fetching, the same script loads each customer's `admins.yaml`, `students.yaml`, `discounts.yaml` (with its group files), `referrals.yaml` and `groups.yaml`, the way the site does, and checks that no offering's `salesPage` names a site of another customer ([`lib/config-check.ts`](../lib/config-check.ts)). The site reads them on every request, and one bad entry makes the whole file unusable: a bad `admins.yaml` would lock every admin out. So a mistake never goes live: that customer is frozen at their last good sources and everyone else deploys. The log names the file and the entry, with email addresses shortened:

```text
[content-sources] ERROR vchernoy admins.yaml: … admins[0].assignments[0].scope.slug is required when type is offering
[content-sources] ERROR vchernoy: 1 config file(s) have mistakes; this customer keeps the sources of 2027-01-01T10:00:00.000Z and everyone else deploys. Fix them in the customer's repo.
```

The next commit to the customer's repository (the fix) triggers a new deploy through the scheduled redeploy check.

A `salesPage` whose site is broken or deleted, or whose page is missing, is no such mistake: it freezes nobody and stops nothing, because the same build makes paid enrollments go live. It is logged, the owner gets an alert ([alerts.md](./alerts.md)), and `npm run check:content` reports it. Until it's fixed the course's 403 page and its referral links lead to `/p/<slug>`, if that is open to everyone ([`salesPage`](./content-layout.md#offeringyaml)):

```text
[content-sources] ERROR vchernoy offering.yaml: investing-basics-2026-05: salesPage: site shop has no page buy; the build continues
```

<a id="when-two-sources-have-the-same-name"></a>
**When two sources have the same course or site name**

A name leads to one customer's content, students and settings, so two sources with one name never deploy together. The build settles it from the last good copies (below), never by the order in `sources.yaml`:

- **The customer who had the name in the last good build keeps it** and deploys as usual. Any other customer who takes it is frozen at their last good sources until they rename the course or site.
- **A new customer**, whom no build has had yet, has nothing to go back to: they are left out of the site as a whole, and the owner gets an alert. A customer whose `id` in `sources.yaml` was renamed (same repository, `ref:` and `path:`), or that moved from a `dir:` source to GitHub, is not new: the build stops instead of leaving their students and courses out. A rename is recognised by a good copy under an `id` that is no longer listed, so a new customer who shares the exact repository, ref and path with a listed one is still new, but one who takes over a removed customer's source on the same ref and path and a taken name stops the build. An unspecified `ref:` uses the recorded `HEAD` key, not a named branch.
- **If it isn't clear who had it first, the build stops** and names both sources: it is new to both, or there are no good copies, or both copies have it. A name in this repository or a `dir:` source has no copy, but the build keeps a list of these names, so its owner keeps it too, and another customer who takes it is frozen or left out.
- **The same name twice in one customer's own sources** is that customer's mistake alone: they are frozen, like for a mistake in a config file.

```text
[content-sources] ERROR Duplicate sites slug "shop" in sources vchernoy/courses and acme/acme-content. Slugs are part of URLs and must be unique; rename one. vchernoy had it in the last good build and keeps it.
[content-sources] ERROR acme: a course or site name is another customer's; this customer keeps the sources of 2027-01-01T10:00:00.000Z and everyone else deploys. Fix them in the customer's repo.
```

If the first customer gives the name up while the other still asks for it, the next build gives it to the other. To rename instead, change the folder name.

**One customer's problem doesn't stop the others**

After a build's sources pass the config check, each customer's fetched sources (`external-content/<customer>/`) are kept in `.next/cache/content-sources-good/<customer>/`, which Vercel keeps between builds ([`lib/source-freeze.ts`](../lib/source-freeze.ts)). The copies are updated only by a build that goes on. When a customer's GitHub source can't be fetched, their config has a mistake or a name of theirs is taken, only that customer is put back to that copy; the build goes on, and the owner gets an alert ([alerts.md](./alerts.md)) because a frozen customer gets no new students, enrollments or lessons until it's fixed. The build still stops, as before, when there is no good copy (the first build, or a build without cache), when the good copy fails the check too (say, together with a change in this repository) or lacks a source as `sources.yaml` lays it out now, or when a `dir:` source is missing.

**When a lesson or page has a mistake**

Lesson and site pages are compiled when someone opens them, not by `next build`, so a broken lesson would deploy and fail only for the student who opens it. After the config check, `prebuild` runs the **content check** ([`lib/content-check.ts`](../lib/content-check.ts), `npm run check:content`). For every offering and site of every customer it:

- loads `offering.yaml`, `videos.yaml`, `resources.yaml`, `glossary.yaml`, `announcements.yaml` and `site.yaml` with the site's own loaders;
- compiles and renders every lesson (and `live.mdx` note) and every site page with the pages' own MDX pipeline;
- renders each ` ```active-md ` block and `<ActiveDocument>` file with the calculator renderer the page uses, and parses each ` ```selftest ` block;
- reports ActiveMD's own quiz directives in those blocks and files (`:::question`, `::quiz-submit`, ...) as errors: pages show them as source text, so use a ` ```selftest ` block ([mdx-authoring.md](./mdx-authoring.md));
- warns about directive names pages don't have, such as `:::warnning` or `:rru[…]`;
- reports every box a component shows instead of itself on an authoring mistake (an unknown `<VideoPlayer assetId>` or `<ResourceLink>`, a bad video id, an invalid `<Quiz>`, ...). Components mark these boxes with `data-content-error="<Component>"`; a new component with such a fallback should do the same. A `<Term>` missing from `glossary.yaml` is a warning.

Drafts and scheduled pages are checked too, and labelled `[draft]` or `[scheduled]`; their problems are warnings, so work in progress doesn't block a pull request (fix them before publishing). A part of a page that only works with a live request, such as the signed-in state of `<NotifyMe />`, is skipped with a warning. Each problem names the customer, the offering or site, and the file:

```text
[content-check] ERROR vchernoy/investing-basics-2026-05/module-1/lesson-3.mdx: active-md block at line 28: unknown name "rate" (page line 31)
[content-check] ERROR vchernoy/roth-ira-webinar-2026-04/offering.yaml: "format" must be one of: course | webinar | workshop | mini-course
[content-check] warning vchernoy/investing-basics-2026-05/module-1/extra.mdx: not listed under module module-1 in offering.yaml, so nobody can open it
[content-check] checked 2 offering(s), 4 lesson(s), 1 site(s), 2 page(s), 2 calculator block(s), 1 self-test(s): 2 error(s), 1 warning(s)
[content-check] 3 problem(s); the build continues. Only people who open those pages see them; fix them in the content repository.
```

**In the build, content problems never stop the deploy.** The same deploy makes paid enrollments go live (the Stripe webhook's records count once the next build has them), so a typo in a lesson must not hold up payments. The build only prints the list (`--report-only`, which exits 0 even if the check itself fails). To keep mistakes out of the live site, run the check where it can fail: `npm run check:content` locally (after `npm run sync:sources` for the repositories you have tokens for), this repository's CI (its own `content/`), and the pull requests of content repositories (below).

A mistake in `offering.yaml` or `site.yaml` itself ([an unknown key](./content-layout.md#unknown-keys), say) takes the whole course or site away, so the owner also gets an alert ([alerts.md](./alerts.md)), and the admin shows the message. This can happen without a commit to the content: when a new version of the platform is stricter, or a frozen customer's last good copy is older than the rule.

**The asset index.** Last, `prebuild` writes `generated/asset-index.json` ([`scripts/build-asset-index.ts`](../scripts/build-asset-index.ts), `npm run build:asset-index`): which lessons and pages use each file under `assets/` ([Per-file asset access](./auth-and-visibility.md#per-file-asset-access)). It is bundled with the server, and production on Vercel reads it instead of parsing every lesson when an asset is first requested; content from this repository and GitHub sources can't change within a deployment there. Folder (`dir:`) sources, `npm run dev` and self-hosted servers (`next start` off Vercel, where the admin can publish to disk) build the index on request instead and follow edits within a couple of seconds, symlinked files and folders included.

- An offering or site it can't index is logged as `[asset-index] ERROR …` and left out; the build goes on (a content problem never stops it). The server tries that index again on first use, and serves the files it covers to the team only if that fails too.
- After 5 minutes it starts no further index: the offerings and sites that are left are logged as an ERROR and left out the same way, and the build goes on. One that is being indexed isn't interrupted.
- If the file can't be written at all (the step crashes, or its modules don't load), the build **fails on Vercel** (or with `SOURCES_STRICT=1`), like a source that can't be fetched, so the previous deployment keeps serving. Elsewhere it logs an ERROR and goes on, and the server builds each index on first use.

**The self-test index.** The same script then writes `generated/self-test-index.json` ([`lib/self-test-index.ts`](../lib/self-test-index.ts)): the self-tests of every lesson, which the course page lists while they have no saved score. It is used under the same rule as the asset index, so production on Vercel doesn't read the lessons for that list. A lesson the file lacks, or whose size has changed since, is read as before, and so is every lesson when the file is missing or broken. It includes drafts and scheduled lessons but stays on the server; the page looks up only lessons the viewer may open. A failure to write it is logged as `[self-test-index] ERROR …` and never stops the build.

## Checking content on pull requests

A content repository can run the same check on its pull requests with this repository's reusable workflow [`.github/workflows/content-check.yml`](../.github/workflows/content-check.yml). Add one small file to the content repository, `.github/workflows/content-check.yml`:

```yaml
name: Content check
on:
  pull_request:
permissions:
  contents: read
jobs:
  content:
    uses: vchernoy/course-platform/.github/workflows/content-check.yml@main
    # with:
    #   path: classes/2027   # only if sources.yaml gives this repository a `path:`
```

It checks out this platform's `main` (public) and the pull request's code, writes a one-source `config/sources.yaml` (a `dir:` source pointing at that checkout), installs the platform and runs `npm run check:content`. Errors fail the pull request; warnings (including every problem in a draft or scheduled page) only show in the log. A check with nothing to check fails too: a wrong `path` (the folder isn't there), or no offering or site at all. Then, optionally, make the check required in the repository's branch protection. Publishing from the admin commits without a pull request, so it runs the same checks on the page first ([admin-authoring.md](./admin-authoring.md#publish-check)).

- **No secrets.** The repository's own checkout gives its files (also for a private repository), and the platform is public.
- **No users repository needed.** Only `content/` is checked; students, admins and groups are not read.
- **Only this repository is checked:** slugs that clash with another source's only show up in the build, and a site of another source counts as missing (in `salesPage`, `redirects` and `mount`).
- Optional inputs: `path` (the source's subfolder), `customer` (the id shown in messages; default the repository owner), `platform-ref` (default `main`).
- It takes about a minute or two (mostly `npm ci`).

## Adding a repository

1. **Create the repo** (private for paid content or user lists) with any of the folders above. To start a course, copy an existing offering folder into `content/offerings/<new-slug>/`.
2. **Private repos only: create a read-only token.** On GitHub go to Settings → Developer settings → Fine-grained tokens.
   - Resource owner: the repo's owner.
   - Repository access: the repos this token should read. One token can cover all of a customer's repos.
   - Permissions: **Contents: Read-only**.
   - Note the expiry date. When it expires, builds fail with a clear message, while the running site keeps working.
3. **Store the token in Vercel** (Project → Settings → Environment Variables, Production and Preview, marked *Sensitive*), under the name you'll use in `tokenEnv`, e.g. `GITHUB_TOKEN_VCHERNOY`.
4. **Add the source** to `config/sources.yaml` under the right customer, and commit (PR) to this repo. The deploy picks it up.
5. **Nothing to set up for redeploys.** This repository's workflow
   [`redeploy-on-source-change.yml`](../.github/workflows/redeploy-on-source-change.yml) checks every
   15 minutes whether any source has new commits since the live build (`/build-info.json`) and, if so,
   calls the Vercel deploy hook. Content repos need no workflow or secret of their own (the
   [pull request check](#checking-content-on-pull-requests) is optional and needs no secret either). If the new
   repo is private, make sure the `SOURCES_READ_TOKEN` Actions secret of this repository can read it
   (or update that token). To deploy at once, run **Actions → Redeploy when content sources change →
   Run workflow**.

   Granting a student access is then a one-line edit to a `students.yaml` in the private repo, live
   within about 15 minutes.

## Paid enrollments

With [platform checkout](./selling-a-course.md#platform-checkout), the Stripe webhook writes one file per payment, `config/enrollments/<yyyy-mm>/<checkout id>.yaml`, to **one** source of the course's customer:

```yaml
      - repo: vchernoy/investing-users          # PRIVATE: records hold buyers' emails and names
        tokenEnv: GITHUB_TOKEN_VCHERNOY          # read-only token, used to clone at build time
        enrollments:
          tokenEnv: GITHUB_TOKEN_ENROLLMENTS_VCHERNOY   # write token, used only by the webhook
```

- **The write token** is a fine-grained GitHub token with **Contents: Read and write** on that one repository, stored in Vercel as *Sensitive*. Keep it separate from the read-only clone token.
- **The repository must be private.** The platform asks GitHub before each write and records nothing in a repository that isn't: the write fails, and for a payment you get an alert and Stripe sends the event again.
- **One target per customer.** This repository (`self`) can't be the target. A `dir:` source takes `enrollments: true`, and the webhook writes files to that folder; that's for local development and tests.
- **How records count:** they are read together with `config/students.yaml`, and the most generous access wins. Records only ever apply to their own customer's offerings.

### Student access changes in the admin

Owners can change one student's access in **Admin → course → Enrollments → Student access**: give access
(add someone without payment, extend or shorten, with an optional last day), close it, or move it to another
email. Each change is one file in the same source as the payments,
`config/access-changes/<course>/access-<id>.yaml` ([`lib/access-changes.ts`](../lib/access-changes.ts)),
written once and never changed.

- **The latest change wins** for that email and course, over every way in that started before it: a payment,
  a household place, a credit enrollment, a `students.yaml` row (which has no date, so a change always wins
  over it). A payment or credit enrollment made after the change counts as usual.
- **Moving to another email** writes two changes: access for the new email (same last day and recordings
  window), then no access for the old one. The payment and its history stay under the old email.
- **Closing access refunds nothing:** refund in Stripe if needed. A refund closes access by itself. Closing
  cancels the person's personal Zoom registration (#68) at once, and marks the closure on their account so a
  lesson opened before the deploy doesn't register them again.
- **Extending or moving keeps the recordings window:** the change copies the grants that open their limited
  recordings (`joined`, `recordingsUntil`), so it never shortens it.
- User groups' `paidFor` still counts the payment (it's about who paid, not who has access now).
- To undo, make another change (for example, give access again). Deleting a change file in the private
  repository also works.

### Batched deploys (enrollments, students, content)

Vercel builds only on pushes to this repository. A change in a source repository (a new enrollment record, a `students.yaml` edit, a lesson) goes live with the next build. A buyer gets in straight away regardless, through the signed cookie set after payment, which lasts 6 hours.

One scheduled workflow in **this** repository covers every customer's sources: [`.github/workflows/redeploy-on-source-change.yml`](../.github/workflows/redeploy-on-source-change.yml). Every 15 minutes it:

1. reads the current commit of each GitHub source in `config/sources.yaml` (`git ls-remote`, no cloning) and hashes them into one fingerprint ([`scripts/sources-fingerprint.ts`](../scripts/sources-fingerprint.ts));
2. fetches `/build-info.json` from the live site, the same fingerprint written by [`scripts/sync-sources.ts`](../scripts/sync-sources.ts) for the commits that build actually used. It holds only a hash: no repository names or commits;
3. calls the Vercel deploy hook only when the two differ, at most once per 20 minutes for the same state.

A commit on any other branch of a source changes nothing here. The platform uses that for the daily copy of student state, on the branch `student-log` of the users repository ([user-state.md](user-state.md#daily-backup)); don't use that name as a source's `ref:`.

The live site is the source of truth. A failed deploy is retried on a later run, and a manual redeploy is noticed. Source repositories need no workflow or secrets of their own.

**Setup** (this repository, Settings → Secrets and variables → Actions):

| Name | Kind | What |
|------|------|------|
| `VERCEL_DEPLOY_HOOK` | secret | Vercel → project Settings → Git → Deploy Hooks, branch `main`. It can only start a build. |
| `SOURCES_READ_TOKEN` | secret | A fine-grained token with **Contents: Read-only** (and Metadata) on the private source repositories. It only reads commit ids. A source's own `tokenEnv` variable is used instead when the workflow has one. |
| `SITE_URL` | variable, optional | Defaults to `https://activepress.app` |
| `CRON_SECRET` | secret, optional | The same value as `CRON_SECRET` in Vercel. Each run then also checks that paid enrollments went live (alerts after 45 minutes; [selling-a-course.md](selling-a-course.md)). Without it only the daily check runs |

Run it by hand from the Actions tab: **dry run** reports without deploying, and **force** deploys right away (for example after merging content).

## Adding a customer

Add another entry under `customers:` with its own sources and its own token variable (e.g. `GITHUB_TOKEN_ACME`, a token the customer creates for their own repos). Their students and admins only ever apply to their own offerings and sites.

Today all customers share one domain and one URL space, and are told apart by offering and site slug. A per-customer domain or path prefix is future work (#23).

## Local development

```bash
npm run sync:sources    # clone what you have tokens for (set GITHUB_TOKEN_... in your shell)
npm run dev
```

Or point a `dir:` source at a checkout you already have (for example `dir: ../investing-users`). Sources whose folder is missing are skipped with a console warning.

## Admin editing

**Local publish** in `/admin` writes into whichever source holds the offering or site. For a cloned GitHub source that's the throw-away copy in `external-content/`, so use a `dir:` source pointing at a real checkout when editing locally. On Vercel, local publish is disabled; a source with `publish.tokenEnv` publishes as commits instead ([admin authoring](admin-authoring.md)).

### Moving public articles

After the platform supports redirects, move the page and its metadata in one content
commit. Keep old public assets available. In the original site's site.yaml add

```yaml
redirects:
  old-name: new-site/new-name
```

Use exact page names within the same customer. The destination must be a published
public page. The old file must be removed. Chains and reserved paths are rejected.
A redirect that breaks one of these rules is left out of the build (see
[below](#when-an-address-cant-be-published)).
Keep calculator block order, input IDs and types stable for saved settings. ArticleRow
can keep referring to the old name. Run npm run check:content and npm run prebuild
before testing the production build. Restart Next after regenerating the redirects.
The build emits temporary 307 redirects ahead of the authentication and CDN proxy.
Verify both links and their previews before promoting redirects. To roll back, revert
the content commit and rebuild. Inputs already migrated in the browser stay under
the new path.

### Publishing a language section

An existing site can publish its public pages under one section of another public
site of the same customer. Keep the site's folder, page IDs, asset URLs, team and
offering references unchanged. For example, in the Russian site's site.yaml:

```yaml
mount: investing/ru
mountPages:
  home: index
  index: course
  ru-fees: fees
mountTranslations: [ru-fees]
```

Here `home.mdx` opens at `/s/investing/ru`, `index.mdx` stays the sales page
at `/s/investing/ru/course` and `ru-fees.mdx` opens at `/s/investing/ru/fees`.
Other pages keep their basenames. Navigation, ArticleRow and salesPage continue
to use file IDs. Explicitly listed translations produce reciprocal language links
in metadata when the public parent page of the same basename exists in the
other language. The parent site must leave the section name free.

Run `npm run check:content` and `npm run prebuild`, then restart Next. The
generated manifest maps exact public pages in both directions. Legacy links
redirect temporarily, including the former home and its /index alias. Draft,
restricted, unlisted and scheduled pages stay on their original paths until
public at build time. Rebuild after publishing new pages or changing visibility.
A section can be rolled back by reverting the content change and rebuilding.

### When an address can't be published

An ordinary edit can take away what a redirect or a mounted section needs. It never
stops the build, like any other content problem, because the same build makes paid
enrollments go live. What doesn't fit is left out, the build log says why
(`[site-redirects] ERROR`), and `npm run check:content` reports an error:

- **A redirect** whose target page or site is a draft, scheduled, private, unlisted,
  members only, deleted, broken, mounted, of another customer, or redirects again, or
  whose old file still exists. The old address answers 404, or opens the old page.
- **A mounted section** whose parent site is any of these, or whose own home page isn't
  public, or whose settings don't fit: a section name taken by a page, a redirect or
  another site, a missing page in `mountPages`, two pages with one name. The section is
  left out as a whole. Its pages stay open at the site's own addresses (`/s/<site>/…`)
  under their own access rules.
- **A language pair** (`mountTranslations`) when either page isn't public any more. The
  section stays; only the language links of that pair are missing.

While a section is left out, its addresses redirect to the pages' own (307, never
permanent), so shared links keep working. Only pages that anyone may read are
redirected to, an address that something else answers at is never led away, and
neither are addresses under a parent that isn't the same customer's. A deleted parent
counts as the customer's while its folder is still there. The next build after the
mistake is fixed publishes everything again. If two sites claim one section, the first
one by name that fits gets it, and both are reported: a build can't tell which of them
readers know at that address.

In a draft or scheduled site these problems are warnings: nobody but its team opens it yet.

### Navigation on public articles

To show a breadcrumb and a Copy link button, list logical article page IDs and
the menu entry for their library in site.yaml. For example

```yaml
articleNavigation:
  index: articles
  pages: [fees, compound-interest]
```

The home page, library and article must all be public and indexable. The link
uses the current origin and published page path. It excludes the query string,
fragment and calculator values. If clipboard access fails, readers can select
and copy the address manually.

### Sharing a calculator scenario

Authors can opt individual public articles into a second, separate action.
List each logical page ID once, including its logical prefix on translated sites.

```yaml
articleNavigation:
  index: articles
  pages: [fees, compound-interest, other]
  shareInputs: [fees, compound-interest]
```

Only open, public, indexable articles can share scenarios. An omitted list
disables this feature. Lessons, previews and gated pages never receive this
capability. Only opt in articles where every sharing-enabled calculator is suitable for public
sharing. Avoid sensitive or identifying inputs.

A named calculator with literal `persist="false"` is excluded from sharing and browser persistence even on an opted-in article. With literal `persist="opt-in"` it still cannot share, and browser-local remembering is available only after the reader explicitly enables it. See [memory-only site calculators](mdx-authoring.md#optional-activemd-document-0180) for the syntax and limitations.

Give each calculator a durable ID, unique on its canonical page. Put it
on the opening fence, after the optional data or shared attribute and before any persistence option, or on `<ActiveDocument>` in any order.

`````md
````active-md shared="fees" scenario="index-vs-managed"
```calc
input years = 10 in 1..60
```
:edit[Years]{input=years}
````
`````

Use a lowercase ASCII letter followed by at most 63 lowercase letters, digits
or hyphens. Keep the ID when editing prose, moving a block or changing defaults
or formulas. Never recycle an ID. Change it if a field changes meaning or units
under the same name. For instance, changing the meaning of rate from percent
to decimal requires a new ID even if the old number still fits the domain.
Content checks reject duplicate IDs.

Open **Share this calculation** to review accepted inputs, including preset values.
Anyone with the link can read them. Choose copy with values, native sharing
where available, or a plain article link. The complete URL is limited to 2,048
characters. It omits queries, previous fragments and other calculators. The
platform stores no server copy. Fragments do not travel in HTTP requests, but
are readable by browsers, scripts and messaging tools.

Named blocks generate `#state=2.` links with Base64URL-encoded UTF-8 JSON.
The canonical page path and unique calculator ID identify the target. Inputs
map by exact name regardless of order. The full set of names must match and
the runtime must accept every value unchanged under its current controls,
types and limits. Invalid, ambiguous or incompatible links apply nothing.
Unidentified blocks still emit `#state=1.`. Old links require a unique exact
render revision, even after the author assigns an ID.

The v2 receiver compares two fingerprints. A changed rendered block, library,
dataset or runtime triggers a recalculation warning. A change to the article
source alone gets a quieter update note. These fingerprints indicate revisions
and cannot prove an answer changed or authenticate a sender. A later result
comparison would require stable output IDs, canonical unrounded values, explicit
coverage of charts and hidden branches, and a separate protocol version.
No answer values are stored in current links.

A received scenario starts a temporary session. Reload restores the link.
**Return to my values** restores this browser's saved inputs. **Save as my
values** requires confirmation before replacing the local snapshot for the
current block. Named blocks store local values by page path and scenario ID, even
after reordering. On site pages they ignore older positional snapshots because those cannot
identify the original calculator; lessons move them to a new ID when nothing is in doubt
([mdx-authoring.md](mdx-authoring.md)). Only unnamed blocks still use page order.

### My scenarios

An eligible public calculator with a unique `scenario` also offers **My scenarios**.
**Save a copy** records the current accepted inputs and a private label on this
device. Readers can rename a copy, delete it after confirmation, or open a
temporary preview. **Return to my values** restores the live calculator.
Preview edits and resets leave both the copy and ordinary browser settings
intact. To share, open the copy and review **Share this calculation** as usual.

Each canonical page and calculator ID has room for ten named copies in
localStorage. Each uses the same 2,048-character v2 link budget, strict
validation and revision notices as a shared link. Titles are plain text and
never appear in links. Opening a copy leaves the address and history alone.
Anyone using the same browser profile can see the saved values. Blocked,
malformed or full storage does not prevent the calculator from working.
Clear site data to remove all local copies and other browser progress.

### Several people on one browser

Remembered calculator values and named copies belong to one reader, and so do the
bookmarks, recent articles and "read" marks of [article lists](mdx-authoring.md). On a page
rendered for someone signed in (lessons, and site pages while signed in) the
storage key contains a short one-way hash of the account id
([`lib/reader-scope.ts`](../lib/reader-scope.ts)), never the id itself:

```text
active-inputs:v1:[u.<hash>:]<page path>:<position | scenario:<id>>
active-inputs:v1:[u.<hash>:]<page path>:ids
active-scenarios:v1:[u.<hash>:]<page path>:<scenario id>
activepress:bookmark:v1:[u.<hash>:]<article path>
activepress:recent:v1:[u.<hash>:]<path of the article list>
activepress:read:v1:[u.<hash>:]<article path, the English one of a pair>
```

The `ids` entry lists the calculator IDs a reader has opened in a lesson, so that old values are
looked at only once for each ([`lib/active-carry-over.ts`](../lib/active-carry-over.ts)).

- Signed-out readers share one set per browser, under keys without the hash. Their
  pages come from the shared CDN cache and know nothing about the reader.
- Signing in shows that account's own values, or the author's defaults, and its own
  bookmarks and marks, at first none. What was saved while signed out isn't carried over.
  It comes back on public pages after signing out.
- Signing out or switching accounts deletes nothing. An edit made just before the
  switch is saved for the person who made it, also without a page reload.
- Values and marks saved before accounts had their own keys (#334, #347) don't say whose
  they are, so a signed-in reader starts fresh. The old entries stay in the browser, unread in lessons.
- A page move, **Reset values**, **Save as my values**, **Reset progress** and the switch for
  recent articles touch only the current reader's keys. A shared link takes precedence over
  saved values for everyone, as before.

This keeps one reader's numbers and reading off another's page. It isn't encryption: the values
stay in the browser profile, and only clearing site data removes them.
