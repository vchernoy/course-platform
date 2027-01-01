# Admin authoring (preview, local drafts, Git-backed publishing)

This document describes the **admin authoring architecture**. The app ships: [`/admin`](../app/admin/layout.tsx), [`config/admins.yaml`](../config/admins.yaml), [`lib/content-repository/`](../lib/content-repository/), YAML-driven admin **assignments** (scopes on offerings and sites), shared lesson and site MDX compilation, **sites** admin UI, **lesson/site preview**, [creating, hiding and deleting site pages](#phase-4a-create--delete-published-site-pages), [editing a course's outline](#course-outline), **Save draft** via [`createDraftRepository()`](../lib/drafts/index.ts) (**`DRAFT_BACKEND`**: filesystem **`.data/drafts/`** or **Vercel Blob** — production-compatible drafts when **`blob`**), **Phase 3B Publish locally** (overwrites **only** one **`content/***.mdx`** after **`baseHash`** checks — local / self-hosted only), and **publishing as a commit** to a GitHub content source with `publish:` ([below](#git-backed-publish); works on Vercel). No Monaco/TipTap or collaborative editing yet.

Related: [Architecture](./architecture.md), [Auth and visibility](./auth-and-visibility.md), [Content layout](./content-layout.md).

## Admin access model

Admins are configured in **[`config/admins.yaml`](../config/admins.yaml)** (Git-tracked). Each admin row starts with **`email`** (matched case-insensitively, same normalization as [`students.yaml`](./auth-and-visibility.md)).

### Preferred: **`assignments`**

Each row uses an **`assignments`** array (**non-empty**). Do **not** mix **`assignments`** with legacy **`role`**, **`offerings`**, or **`sites`** keys on the same row.

Every assignment has:

- **`role`** — `owner` \| `editor` \| `viewer` (validated at load time). **`canAdminAccess*`** (read-only admin pages and preview) does not distinguish roles. Anything that writes — saving, discarding or publishing a lesson or site page draft, and creating, hiding or deleting a site page, and saving a course's outline — additionally requires **`canAdminMutateOffering`** / **`canAdminMutateSite`** (see below): a **`viewer`** assignment is read-only. Publishing and changing which pages there are further require **`owner`** (`canAdminPublish*`).
- **`scope`** — a mapping **`type`** and optional **`slug`**:
  - **`platform`** — no **`slug`**; **`slug` must not** be present. Grants access to **all offerings** **and** **all sites** (same breadth as legacy **`"*"`** on both **`offerings`** and **`sites`** together). Does **not** add separate capabilities such as manage-admins, billing, or global settings — only the same **`/admin/offerings/*`** / **`/admin/sites/*`** gates as elsewhere.
  - **`offering`** — **`slug`** required — a safe slug under **`content/offerings/<slug>/`** grants only that offering.
  - **`site`** — **`slug`** required — a safe slug under **`content/sites/<slug>/`** grants only that site.

Overlapping scopes for one email (**OR**) union: **any** assignment that grants access to an offering/site allows that route; **`listAdminAllowed*`** merges wildcards (**`platform`** or legacy **`"`*`"`**) with explicit **`offering` / `site`** slugs appropriately.

<a id="future-planned-scoped-role-assignments"></a>

### Future scopes (not implemented)

**Page** — **`page`** scopes and **`lesson`** scopes (`scope.type: page | lesson`) are **not** implemented in YAML or parsers. When added later, **`slug`** (or richer identifiers) will follow the corresponding content layout. Prefer **`platform`**, **`offering`**, or **`site`** until then.

### Legacy (backward compatible)

Rows **without** an **`assignments`** key remain supported:

- **`role`** — `owner` \| `editor` \| `viewer` (one role applies to everything that legacy row expands to).
- **`offerings`** — non-empty array; each entry **`"`*`"`** (all offerings) **or** a safe offering slug under **`content/offerings/`**. Mixing **`*`** with specific slugs is **not** allowed.
- **`sites`** (optional) — when omitted, this admin gets **no** site admin access unless another row matches the email. When present: non-empty array; each entry **`"`*`"`** (all sites) **or** a safe site slug. Mixing **`*`** with specific slugs **not** allowed.

At load time, **`lib/admins.ts`** normalizes each legacy row into internal **`assignments`** (wildcard axes from **`"`*`"`** expand to **`wildcard_offerings` / `wildcard_sites`** internally — those types are **not** valid YAML; use **`platform`** or explicit slugs in config).

A **reference copy** of an all-legacy admins file (same shape as an earlier `config/admins.yaml`, **not** read by the app) lives in **[`docs/examples/admins-legacy-format.yaml`](./examples/admins-legacy-format.yaml)**.

### Application helpers

[`lib/admin-auth.ts`](../lib/admin-auth.ts) (loads **`config/admins.yaml`** once per call site):

- `emailIsAdmin` / `canAccessAdmin` — any configured admin row.
- `getAdminAccess` — returned **`AdminAccess`** has **`role`** (max across assignments: viewer &lt; editor &lt; owner) plus **`assignments`** (normalized list).
- `canAdminAccessOffering(email, offeringSlug)` — gate **`/admin/offerings/[slug]`** and lesson preview.
- `canAdminPublishOffering(email, offeringSlug)` / `canAdminPublishSite(email, siteSlug)` — **Publish locally**: **`owner`** only, on an assignment that grants this offering or site (#7). Editors save and discard; the editor shows them "Only owners can publish". Owners see a **Drafts by other admins** panel on the same edit page (each draft's author, time and source) and publish one from there; a draft whose published file changed since it was started can't be published until its author saves it again.
- `canAdminMutateOffering(email, offeringSlug)` — lesson draft edit page and save/discard actions; requires **`owner`** or **`editor`** on an assignment that **grants this offering** (`platform` / **`wildcard_offerings`** / scoped **`offering`**). **viewer** never qualifies.
- `listAdminAllowedOfferingSlugs(email, allOfferingSlugs)` — drives **`/admin/offerings`**.
- `canAdminAccessSite(email, siteSlug)` — gate **`/admin/sites/[siteSlug]`**.
- `listAdminAllowedSiteSlugs(email, allSiteSlugs)` — drives **`/admin/sites`**.
- `canAdminMutateSite(email, siteSlug)` — site page draft edit page and save/discard actions (creating, hiding and deleting pages uses `canAdminPublishSite`, owners only); requires **`owner`** or **`editor`** on an assignment that **grants this site** (`platform` / **`wildcard_sites`** / scoped **`site`**). **Offering-only** editors do not qualify; **viewer** never qualifies.

[`lib/admins.ts`](../lib/admins.ts) holds pure parsers plus **`…FromConfig`** helpers — useful for tests and offline validation; route handlers and server actions should prefer **`admin-auth`** wrappers above.

**Students vs admins:** [`students.yaml`](../config/students.yaml) controls learner access to **`/offerings/*`**. Admin UI uses **`admins.yaml`** only. The same person may appear in both files with different scopes.

**Customers and sources:** Several customers can share the platform. Each lists its sources (this repo, GitHub repos, local folders) in [`config/sources.yaml`](../config/sources.yaml); [`lib/sources.ts`](../lib/sources.ts) loads that file and the build combines each customer's `config/` and `content/` ([content sources](./content-sources.md)). Each customer has its own `admins.yaml` and `students.yaml` (merged across its sources), and they apply only to that customer's offerings and sites.

### Create, open, hide and delete site pages

<a id="phase-4a-create--delete-published-site-pages"></a>

- **Where:** [`/admin/sites/[siteSlug]`](../app/admin/sites/[siteSlug]/page.tsx) — a form to create a page (title, slug, optional entry in the menu); per page **Hide** or **Open to visitors**, and **Delete page**. The home page has neither.
- **Create** adds `content/sites/<siteSlug>/pages/<slug>.mdx` with the title as its heading, and in **`site.yaml`** the page's settings with **`draft: true`** and, when asked, its entry in **`navigation`**. A new page is always **hidden**: only the site's team can open it or see it in the menu, until an owner opens it.
- **Hide / Open** sets or removes `pages.<slug>.draft`. Opening first runs the [content check](#publish-check) on the published text; with errors the page stays hidden. An `opensAt` date still holds the page back.
- **Delete** removes the MDX file and what names the page in **`site.yaml`**: its **`navigation`** entry, its settings under **`pages`** and its **`articleNavigation`** `pages` / `shareInputs` entries; then every admin's saved draft of it ([`orphan-drafts.ts`](../lib/drafts/orphan-drafts.ts)). **Assets are not deleted.** Hiding keeps the text and can be undone.
- **How `site.yaml` changes:** only those entries ([#330](https://github.com/vchernoy/course-platform/issues/330), [`lib/yaml-edit.ts`](../lib/yaml-edit.ts)). Every other field, the order, the comments and the line endings (Unix or Windows) stay; spacing may be tidied. A comment beside or above a deleted entry goes with it, except one above the first entry of a list, which stays. The new text is checked before anything is written: read again, it must differ from the old one only in those entries, fields the platform doesn't know included. A file that can't be changed safely (for example, a menu that is a YAML alias, or that another field repeats through one) is left alone, and the admin asks to edit it by hand.
- **When it refuses:** the admin says what to change first ([`lib/site-page-references.ts`](../lib/site-page-references.ts)).
  - **Delete and hide:** the home page; the `articleNavigation` library page; a page in `mountPages` or `mountTranslations`, or whose translation another site lists; the target of a redirect; a course's `salesPage`. Links written in page text are not checked.
  - **Create:** a slug that already redirects elsewhere or is another page's or site's public address (`mountPages`, `mount`), and `opengraph-image`, the address of link preview pictures.
- **Who:** [`canAdminPublishSite`](../lib/admin-auth.ts) plus signed-in user: **`owner`** on an assignment that grants this site (#118). These change published files with no draft step, so they need the same right as publishing; editors and viewers can't. Server actions: [`lib/admin-site-page-actions.ts`](../lib/admin-site-page-actions.ts); what each one changes: [`lib/admin-site-page-crud.ts`](../lib/admin-site-page-crud.ts).
- **Where it runs:** where [publishing](#git-backed-publish) does: [one commit](#structural-commit) to the content repository when the source has `publish:`; otherwise a direct write, off Vercel only ([`lib/drafts/content-changes.ts`](../lib/drafts/content-changes.ts)).
- **The slug never changes.** A new one would break links and orphan drafts, so it stays a manual job (site pages have `redirects` for it). The title is the page's heading, edited as text, and its menu entry in `site.yaml`.
- **Out of scope:** images, reordering the menu.

### The course outline: lessons and pages

<a id="course-outline"></a>

Owners of a course edit its outline at [`/admin/offerings/[offeringSlug]/outline`](../app/admin/offerings/[offeringSlug]/outline/page.tsx) (**Edit the outline** on the course's admin page), and save all changes at once:

- **Add** a page to a lesson, or a lesson with its first page (`<lesson>-overview`). Each gets a short starter file and an entry in **`offering.yaml`** with **`draft: true`**: new ones are always **hidden**, whatever the browser sends. (For a new lesson the flag is on the lesson, so opening it opens its pages.) An address already used in the course, or by the course itself (`help`, `search`, `calendar`, `telegram`, `live`, a folder such as `assets`), is refused.
- **Hide / open** a lesson or a page: sets or removes its `draft`. Students don't see it [anywhere](./content-layout.md#draft-and-scheduled-pages), and their "done" marks and saved values wait for it (when a person's marks outgrow [their space](./content-layout.md#student-progress), those of hidden pages are the first of the course to go). Hiding a lesson also takes its live session out of the calendar and the reminders. An `opensAt` date still holds a page back after it is opened. Pages that would open first go through the [content check](#publish-check); with errors nothing is saved.
- **Rename**: titles only. When a page's file starts with its old title as a heading, that heading goes, since the page shows the title above the text; a draft of that page then counts as [stale](#publish-and-conflict-detection).
- **Reorder** lessons, and pages within their lesson.

What it doesn't do: **slugs never change** (a new one drops "done" marks and saved calculator values and breaks links), pages don't move to another lesson (their file is in the lesson's folder), and **nothing is deleted**: hide it, or delete the file and its entry by hand.

- **How `offering.yaml` changes:** in place, as [`site.yaml`](#phase-4a-create--delete-published-site-pages) does: other fields, comments (they move with their entry) and line endings stay, and a file that can't be changed safely is left alone.
- **Two people at once:** the browser says which version of `offering.yaml` its outline was made from. If the file is another one by then, nothing is saved. Every save changes `offering.yaml`, so of two saves before a deploy the second waits. A renamed or opened page's own file must also be unchanged since the deploy; a page published a moment ago can still be hidden.
- **Who:** [`canAdminPublishOffering`](../lib/admin-auth.ts): owners of the course, as for publishing. **Where it runs:** as for site pages, [one commit](#structural-commit) or a direct write. The commit message lists the changes.
- **Code:** [`lib/outline.ts`](../lib/outline.ts) (rules shared with the browser), [`lib/admin-outline.ts`](../lib/admin-outline.ts) (files), [`lib/admin-outline-actions.ts`](../lib/admin-outline-actions.ts) (server action), [`OutlineEditor`](../components/admin/OutlineEditor.tsx).

## Draft vs published vs preview (today)

| Kind | Storage | Notes |
|------|---------|-------|
| **Published lessons** | Git / filesystem (`content/offerings/…/*.mdx`) | Source of truth for learners. **Publish** overwrites **only** that `.mdx` after hash checks: as a **commit** to the content repository when its source has `publish:` ([below](#git-backed-publish)); otherwise a filesystem write, **not available on Vercel** (`VERCEL=1`). |
| **Published site pages** | Git / filesystem (`content/sites/…/pages/*.mdx`) | Same publish semantics as lessons. |
| **Per-admin drafts** | **`DraftRepository`** backend ([`createDraftRepository()`](../lib/drafts/index.ts)) | **`DRAFT_BACKEND=local`** (default): **`.data/drafts/`**. **`DRAFT_BACKEND=blob`**: Vercel Blob pathnames `drafts/{offerings|sites}/…/*.mdx`. Same YAML frontmatter + **`baseHash`**. Blob drafts work on **Vercel**; filesystem drafts do **not**. |
| **Preview-only textarea** | In-memory | **`…/preview`** lesson route starts from **published** Git source each load; does not read `.data` drafts. |

### Draft layout (Phase 3A–3B)

Drafts are addressed by [`DraftRepository`](../lib/drafts/types.ts). **`createDraftRepository()`** selects the backend from **`DRAFT_BACKEND`**:

- **Disk (`local`, default):** `.data/drafts/offerings/<offeringSlug>/<lessonSlug>/<sanitized-email>.mdx` and `.data/drafts/sites/<siteSlug>/<pageSlug>/<sanitized-email>.mdx` (`pageSlug` **`index`** for home).
- **Blob (`blob`):** `drafts/offerings/<offeringSlug>/<lessonSlug>/<sanitized-email>.mdx` and `drafts/sites/<siteSlug>/<pageSlug>/<sanitized-email>.mdx` (requires **`BLOB_READ_WRITE_TOKEN`** — typically injected when Vercel Blob is linked).

Implementations: [`LocalFileDraftRepository`](../lib/drafts/local-file-draft-repository.ts), [`BlobDraftRepository`](../lib/drafts/blob-draft-repository.ts).

Frontmatter includes **`updatedAt`**, **`updatedBy`**, **`baseHash`** (hex SHA-256 of the **published** MDX file at **first** save). Later **Save draft** calls **keep** the original `baseHash` so you can detect if someone changed the published file on disk afterward.

**Legacy drafts** (saved before Phase 3B) may lack `baseHash` until re-saved; publish is blocked until metadata is refreshed.

**Admin routes:**

- **Edit draft (lesson):** `/admin/offerings/[offeringSlug]/lessons/[lessonSlug]/edit` — loads published source unless this admin has a draft; **Save draft** / **Discard draft** touch **only** draft storage; **Publish** (owners) replaces **`content/offerings/.../<lesson>.mdx`**: a commit to the content repository when its source has `publish:`, otherwise a filesystem write (not on Vercel serverless).
- **Edit draft (site page):** `/admin/sites/[siteSlug]/pages/[pageSlug]/edit` — same semantics for **`content/sites/.../pages/*.mdx`**.

<a id="unsaved-text"></a>

**Text you type while a save or a publish is on its way stays** ([#346](https://github.com/vchernoy/course-platform/issues/346)). Only the text as it was when you pressed the button is saved. The page then refreshes, and the editor keeps newer text and the cursor. The message says when the editor holds changes that aren't saved.

- **When there is something newer on the server**, saving asks before it replaces it: your draft was saved in another tab, or, without a draft, the published file changed. The browser sends what the text builds on (`seen`), and `unseenText` in [`lib/drafts/draft-status.ts`](../lib/drafts/draft-status.ts) compares. On plain http, except on localhost, the browser can't compute the hash and nothing is asked.
- **After a publish**, text typed since then can be saved as a new draft. When publishing makes a commit, a draft saved before the next deploy counts as stale after it, like a draft kept by a [publish](#publish-and-conflict-detection). Saved after the deploy, it doesn't.
- **Discard draft** drops unsaved text too, after a question.
- **Closing the tab**, reloading or following a link that leaves this page asks first while there is unsaved text (the link warning is shared with recording uploads). In-page anchors and links opened in a new tab do not ask. Save the draft before using the browser’s **Back** or **Forward** buttons: a client-side history traversal is not covered by this warning.
- **If you lose your rights here** while the page is open, **Preview**, **Save draft**, **Publish** and **Discard draft** say so and change nothing. So do saving the [outline](#course-outline) and creating, hiding, opening and deleting [site pages](#phase-4a-create--delete-published-site-pages). The refusal is an answer (`notAllowedMessage` in [`lib/drafts/publish-messages.ts`](../lib/drafts/publish-messages.ts)), not `forbidden()`, which would replace the page and lose unsaved changes. The pages themselves still answer 403.
- **Code:** [`AdminMdxDraftEditor`](../components/admin/AdminMdxDraftEditor.tsx) puts the parts of [`components/admin/draft-editor/`](../components/admin/draft-editor/) together: the text and what it builds on (`useDraftText`), the requests with their notices (`useDraftRequests`), and the sections of the screen. Which text stays after a refresh is decided in [`lib/drafts/editor-text.ts`](../lib/drafts/editor-text.ts).

**Insert starter** (above the text) puts a ready-made piece into the draft: a page with a calculator, a page with a self-test (lessons only) or bilingual text. It goes to the cursor's line when that is empty, otherwise after the line, or to the end of the text when the cursor was never in it. Existing text is never replaced, and the browser's undo takes the piece out again. The pieces are in [`lib/drafts/starters.ts`](../lib/drafts/starters.ts), written in the syntax of [mdx-authoring.md](./mdx-authoring.md); `tests/draft-starters.spec.ts` runs each through the content check.

<a id="live-calculator-preview"></a>

**Calculator at the cursor** ([#198](https://github.com/vchernoy/course-platform/issues/198)) appears under the text while the cursor is in an ` ```active-md ` block, and shows that one calculator as you type, about a third of a second after the last key. After a drawing that took longer than a tenth of a second, the next one waits three times as long as that took, five seconds at most, so that a very large calculator doesn’t hold up typing at every short pause. Nothing appears while the cursor is anywhere else.

- **A mistake** keeps the last version that worked, dimmed, and lists ActiveMD's messages, each with its line in the page. A line number inside a message counts within the calculator. A block without a closing line is reported too.
- **Its controls work, but nothing is saved**: what you enter there changes neither the text nor the draft, and any change to the block starts it again from the values in the text.
- **A block with `data="…"` or `shared="…"`** is drawn by the server, which has the dataset and the modules, 0.8 seconds after the last key plus the time the answer takes. You see the same calculator, or the same error, as with **Preview**. A dataset or a bundle that can't be loaded, or that isn't allowed here, is reported with the block's first line. If the server can't be reached, gives no answer within 30 seconds or refuses (you were signed out, for example), the pane says so, the last version stays, dimmed, and the editor keeps your text.
- **What it leaves to the Preview button:** `<ActiveDocument source="…">`, whose text is in another file. The rest of the page (components, self-tests, notes) is never shown here.
- **How, in the browser:** [`LiveActivePreview`](../components/admin/LiveActivePreview.tsx) finds the block ([`lib/active-block-at.ts`](../lib/active-block-at.ts)) and draws it in the browser with [`lib/active-render-client.ts`](../lib/active-render-client.ts), the same options, limits and sanitizing as the server's `renderActiveSource`. The renderer runs in a Worker, so typing never waits for it, and a calculator that takes longer than 3.5 seconds is given up with a message. The Worker is a separate download of about 286 KB (compressed), fetched when the cursor first enters a block; the build writes it and its licenses to `/active-md-render/<version>/`, and no page's own code carries the renderer (`tests/live-active-preview.spec.ts` checks this). This limit covers only the preview as you type: the **Preview** button and readers' pages render on the server, without a time limit. An unexpected error in the preview is shown in its place and leaves the editor and its text.
- **How, on the server:** [`previewActiveBlock`](../lib/admin-preview-active.ts), asked through `POST /api/admin-active-preview` (same-origin JSON only), gets the page, the block's text and the name in `data` or `shared`. It makes the checks of the full preview (`canAdminAccessOffering` / `canAdminAccessSite`, and that the lesson or page exists), then calls the functions that draw the block on the page ([`lib/site-dataset.ts`](../lib/site-dataset.ts)), so the bundle's allowlist and the limits (128 KiB of text, together with the data; 4 MiB of HTML) are the same. It writes nothing and stays out of the render cache that readers' pages use. A refusal is an answer, not `forbidden()`, which would replace the page and lose unsaved text. The browser gets the calculator's HTML (with the data inside it, as on the page) and ActiveMD's messages, never a file by itself.
- **One request at a time:** an editor never has two of these requests out ([`lib/one-at-a-time.ts`](../lib/one-at-a-time.ts)). While one is out only the newest text waits, and an answer for an older text is dropped. Next.js runs the server actions of a page one after another, so this is a route and not an action: a preview without an answer never holds up **Save draft**.

**Preview** compiles the **current textarea** via the same pipelines as learners (then HTML serialization for display — see below).

### Publish and conflict detection

**Trust boundary:** **`publishLessonDraftLocally`** / **`publishSitePageDraftLocally`** (server actions in [`lib/draft-lesson-actions.ts`](../lib/draft-lesson-actions.ts) / [`lib/draft-site-actions.ts`](../lib/draft-site-actions.ts)) are the **source of truth**. When the file's source has no usable `publish:` target, they reject on **Vercel** (filesystem publish unsupported); with one, they commit to the content repository ([below](#git-backed-publish)). Each request **re-loads** the draft from **`DraftRepository`** and **re-reads** the published MDX from disk, then **only** proceeds if:

1. Draft exists for this admin/target.  
2. Draft has a non-empty **`baseHash`**.  
3. **`sha256(current published body)`** equals **`draft.baseHash`**.

Otherwise the action returns an error and **does not write**. The UI may disable **Publish locally** when stale, but **never** rely on client state for safety.

Then it runs the [content check](#publish-check) on the draft. If that passes too, the action writes **draft body only** (plain MDX, **no** YAML frontmatter) to the single target path, then **deletes** the draft via **`DraftRepository`**, unless a newer version of it was saved while the publish ran: that version stays, and the success message says so. Once the published one is live, the kept draft counts as **stale** (below): its author copies its text, discards the draft, pastes the text back and saves it, and it can be published. It **does not** modify `offering.yaml`, `site.yaml`, `videos.yaml`, `resources.yaml` or assets. With a `publish:` source, the write is one commit of that file to the content repository; otherwise it is a filesystem write.

**Stale** means the published file on disk no longer matches the hash frozen on the draft — e.g. another process edited Git-tracked content. Message shown in UI and server:

`Published file changed since this draft was created. Discard or manually reconcile before publishing.`

Status helper for the edit UI: [`getDraftStatus`](../lib/drafts/draft-status.ts) (**async** — reads via **`DraftRepository`**); the edit pages use its `draftStatusOf` on the draft they already read.

### Summary before publishing

<a id="publish-summary"></a>

**Publish** opens a dialog ([`PublishDialog`](../components/admin/PublishDialog.tsx)) that first asks the server what the draft would change: `summarizeLessonDraftAction` / `summarizeSitePageDraftAction`, for the same people and under the same conditions as publishing. They write nothing. The owner sees:

- the file that is replaced (and the repository, when publishing makes a commit), and how many lines are added and removed;
- the calculators added, changed and removed, by their heading, scenario or file (both, when a file has a scenario). Moving one isn't a change. A changed calculator file isn't seen here, since publishing doesn't change it;
- what the [content check](#publish-check) finds. With errors there is no Publish button, since publishing would be refused.

Confirming sends back the hashes of the draft and of the published file the summary was made of. If either is another text by then, nothing is published, and the dialog says so and shows a new summary. The checks above still run after that. A change in the content repository that this build doesn't have yet is found only when publishing (see [below](#git-backed-publish)).

**Drafts by other admins** work the same way. If the author saved again after the owner opened the page, the summary comes with the new text to read.

If the summary can't be prepared, for example because the request failed, the dialog says so and offers to publish without it. Another admin's draft is then published only if it is still the text shown on the page.

### Content check before publishing

<a id="publish-check"></a>

After the hash checks and before anything is written, the draft goes through the same page checks as `npm run check:content` ([`lib/page-check.ts`](../lib/page-check.ts), called by [`lib/drafts/publish-check.ts`](../lib/drafts/publish-check.ts)): MDX that doesn't compile, unknown components, broken calculators and self-tests, unsupported ActiveMD quizzes, error boxes of videos and resource links. Saving a draft is never checked.

- **Errors stop the publish**, also on a lesson or page that isn't open yet. Nothing is written and the draft stays. The message names the page and its file and lists each mistake with its line, when known, and how to fix it.
- **Warnings don't.** They are shown together with the success message, for example a `<Term>` missing from `glossary.yaml`.
- **Files outside the page.** The server sees the content of its own build. When publishing makes a commit, the repository may already hold a newer (or smaller) calculator file, dataset, `videos.yaml` or `resources.yaml` that goes live with the page, so a mistake that may lie in one of them is only a warning. When publishing writes to this server's disk, it is an error.
- **The site's addresses.** A redirect or a mounted section that the next build would leave out ([content sources](./content-sources.md#when-an-address-cant-be-published)) is a warning here, on every page of that site: `npm run check:content` calls it an error, but it is in `site.yaml`, which the draft can't correct.
- **The live-session note** (`live.mdx`) is on the same page as the module's first lesson, so a calculator ID that both have is reported here too, as a mistake that may lie in another file.
- **What it can't check.** The server renders the page with the admin preview's placeholders, so a badly written `<Quiz>` or `<ContactForm>` is found only by `npm run check:content`. If the page can't be rendered there at all, or the check itself fails, the page is published and the message says that it wasn't (fully) checked.

### Publishing as a commit to the content repository

<a id="git-backed-publish"></a>

When the published file comes from a GitHub source with **`publish: { tokenEnv: NAME }`** in
[`config/sources.yaml`](../config/sources.yaml), **Publish** commits the draft to that repository through the GitHub
Contents API ([`lib/drafts/git-publish.ts`](../lib/drafts/git-publish.ts)) instead of writing the file. This works on
Vercel. The site serves the build's clone, so the change goes live with the next deploy: the scheduled redeploy
([content-sources.md](./content-sources.md#batched-deploys-enrollments-students-content)) starts one within about 15 minutes.

- Same checks as above (owner only, the draft's **`baseHash`**), and one more: the file in the repository must still be
  exactly what this build serves. If it changed there (another publish, a commit by hand), nothing is written and the
  draft stays: reload after the next deploy and publish again. GitHub's **`sha`** check covers a change between the read
  and the write. When GitHub refuses the commit for another reason (a missing branch, a rule of the repository), the message says
  that publishing failed, and the log has the HTTP status. After a 422 it also suggests checking the repository's settings, in
  case it keeps failing.
- Commit message: `Publish lesson <course>/<lesson> from the admin` (or `page <site>/<page>`), no email. The commit's
  author is the token's owner.
- **Setup:** a fine-grained GitHub token with **Contents: Read and write** on that one repository, in Vercel as
  *Sensitive* under the name given in `tokenEnv` (for this site: `GITHUB_TOKEN_PUBLISH_VCHERNOY` for
  `vchernoy/investing-courses`). Keep it separate from the read-only clone token. Until it's set, Publish stays off and
  says the token is missing.

### One commit for a page and its settings

<a id="structural-commit"></a>

[Creating, hiding and deleting pages](#phase-4a-create--delete-published-site-pages) and [saving an outline](#course-outline) change several files that only work
together: a build that finds a menu naming a missing page leaves the whole site out. So they go in **one commit**, through
GitHub's Git Data API ([`lib/drafts/git-commit.ts`](../lib/drafts/git-commit.ts)), with the same token. The branch moves
last and never by force, so a failure on the way leaves the repository as it was.

- **Every file must be exactly what this build serves**, and a new one must not exist. Otherwise nothing is written and the
  admin says to reload after the next deploy. So after one such change to a site, the next change to the same files waits for
  the deploy (about 15 minutes).
- **`site.yaml` and the page's own file are both checked every time**, also when only one of them changes: hiding a page changes
  only `site.yaml`, but its file must still be there. So of two such changes to the same page before a deploy, one always waits, and
  opening or deleting a page whose text was just published waits too.
- **Hiding a page works minutes after its text was published.** For hiding alone the page's file must be there, but may have a newer
  text than this build (`anyText`); the commit leaves it as it is. `site.yaml` must still be the same. A file that a commit writes,
  creates or deletes is always compared.
- **If the branch moved meanwhile**, the files are checked again on top of the new commit, once.
- **The same change twice** (a double click, or a second try after an answer that got lost) makes one commit.
- **Only that site's (or course's) own pages and settings** can be in it. The paths come from slugs the server has checked, never from
  a path the browser sends, and nothing under `config/` can be changed.
- Commit message: `Create page <site>/<page> (hidden) from the admin`, no email.

### Future draft backends (planned only)

| Implementation | Role |
|----------------|------|
| **`LocalFileDraftRepository`** | Filesystem drafts under `.data/drafts` (`DRAFT_BACKEND=local`). |
| **`BlobDraftRepository`** | Vercel Blob (`DRAFT_BACKEND=blob`) — durable drafts on serverless. |
| **`DatabaseDraftRepository`** | Planned — durable drafts / review workflows. |
| **`GitHubDraftRepository`** | Planned — branches or PRs. |

Published content remains **Git-tracked** / reproducible: publish commits to the content repository, or (filesystem publish) the team commits afterwards.

## Preview implementation: skeleton vs final architecture

**Lessons — current (temporary skeleton):** submitted MDX is compiled with the lesson pipeline, then turned into **static HTML** via **`react-dom/server`**’s **`renderToString`** (loaded **dynamically**) inside [`lib/mdx-lesson-preview-serialize.tsx`](../lib/mdx-lesson-preview-serialize.tsx). The server action is [`lib/admin-preview-lesson-action.ts`](../lib/admin-preview-lesson-action.ts). Auth uses **`canAdminAccessOffering`** from [`lib/admin-auth.ts`](../lib/admin-auth.ts).

**Sites — same pattern:** [`lib/mdx-site-preview-serialize.tsx`](../lib/mdx-site-preview-serialize.tsx) + [`lib/admin-preview-site-action.ts`](../lib/admin-preview-site-action.ts), gated by **`canAdminAccessSite`**.

**Important limitation:** **`renderToString` + static HTML injection does not run the normal Next.js / React Client Component hydration path** for interactive lesson blocks (`Quiz`, calculators, etc.). For lessons, preview replaces some blocks with placeholders so preview does not crash. Treat admin preview as **layout/content sanity checking**, not authoritative interactive QA.

**Final direction:** preview should render through the **normal App Router / RSC pipeline** (e.g. dedicated route or `iframe`) so client components hydrate — see architecture discussion in earlier revisions of this doc.

## Intended authoring workflow

```text
Published MDX on disk
↓
Edit + preview (optional)
↓
Save draft → draft backend (`DraftRepository`) + baseHash snapshot
↓
Publish (server re-checks draft + hash) → a commit to the content repository when its source has `publish:`
  (then live with the next deploy); otherwise, off Vercel only, overwrite the single content/**/*.mdx
↓
Delete the draft
```

## Why Git-native publishing

- **Published** content stays **reviewable and reproducible** (PRs, blame, rollback).
- **Filesystem writes on multi-instance hosts** are insufficient for published content: races, no audit trail.
- **Operational shape:** **Publish** produces a **commit** through the GitHub Contents API when the source has `publish:` ([`lib/drafts/git-publish.ts`](../lib/drafts/git-publish.ts)); the site then deploys from Git.

This matches the principle that **Git/files remain source of truth for published content** ([architecture](./architecture.md)).

## ContentRepository abstraction

[`lib/content-repository/types.ts`](../lib/content-repository/types.ts) defines **`ContentRepository`** for reading offerings and lesson sources. [`GitContentRepository`](../lib/content-repository/git-content-repository.ts) implements today’s behavior using [`loadOffering`](../lib/offerings.ts) / [`loadLessonSource`](../lib/offerings.ts).

**Drafts** use a separate **`DraftRepository`** ([`lib/drafts/`](../lib/drafts/)), not `ContentRepository`, so publish and draft storage can evolve independently.

Lesson routes **do not** use `ContentRepository` yet; they call `lib/offerings` directly.

### Future repository backends (published content — planned only)

| Implementation | Role |
|----------------|------|
| **GitContentRepository** | Current disk + YAML + MDX under `content/offerings/` of the build's sources (read; publish goes through the draft actions). |
| **DatabaseContentRepository** | Metadata / drafts / review; **published** snapshot promoted to Git. |
| **CustomerGitHubRepository** | A repository class per customer — not implemented (customers already have their own source repos via `config/sources.yaml`). |

Object storage would hold **large binaries** while **MDX** stays searchable.

## Explicit non-goals (current phase)

- Rich browser editor (Monaco, TipTap, etc.)
- Production DB schema for drafts
- Collaborative editing, autosave, AI authoring flows

These stay out of scope until local authoring UX and publish design are validated.

## See also

- [Architecture](./architecture.md) — routes, MDX, drafts and publish
- [Auth and visibility](./auth-and-visibility.md) — Clerk, middleware, `students.yaml`
- [`lib/drafts/draft-frontmatter.ts`](../lib/drafts/draft-frontmatter.ts) — YAML frontmatter parse/format used by draft files
- [`lib/drafts/publish-local.ts`](../lib/drafts/publish-local.ts) — publish precondition checks and safe path guard for `content/`
- [`lib/drafts/publish-messages.ts`](../lib/drafts/publish-messages.ts) — shared conflict message string for UI + server
