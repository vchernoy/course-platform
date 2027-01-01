# MDX authoring

Lesson MDX syntax, components, and compile pipeline. Related: [Content layout](./content-layout.md), [Architecture](./architecture.md).

## Lessons

- Files live under `content/offerings/<offeringSlug>/<moduleSlug>/<lessonSlug>.mdx` and must align with `offering.yaml`.
- Rendered only under `/offerings/.../[lessonSlug]` for authenticated, allowlisted users — not on `/p/*`.

## Site pages (`/s/*`)

- Files live under **`content/sites/<siteSlug>/pages/`** (`index.mdx` + optional `<slug>.mdx`). **`site.yaml`** metadata and visibility rules: [Content layout — Sites](./content-layout.md#sites-siteyaml--pages).
- Rendered at **`/s/<siteSlug>`** and **`/s/<siteSlug>/<pageSlug>`** only when visibility is **public** or **unlisted** (private → **404** on those routes).
- **Assets:** put files in **`content/sites/<siteSlug>/assets/`**. In MDX, reference **`![alt](../assets/file.png)`** or **`[label](../assets/file.pdf)`** — the compiler rewrites the actual inline Markdown link/image destination **`../assets/`** to **`/api/site-assets/<siteSlug>/...`** ([`prepareSiteMdxSource`](../lib/mdx-site-compile.tsx)). Literal code spans and fences are not rewritten. The same narrow spelling applies in lesson MDX and announcements; rendered ActiveMD fences resolve their own actual Markdown asset links, but keep their nested literal code. Reference definitions, angle-bracket or whitespace-prefixed destinations, and raw JSX attributes retain their existing behavior.
- **`SiteImage`** / markdown **`img`** resolve relative paths through [`SiteImage`](../components/mdx/SiteImage.tsx) (same spirit as **`CourseImage`** for offerings). **`http(s)`** and absolute **`/`** URLs pass through unchanged.
- **ActiveMD calculators** work on site pages too (promo pages, blog posts): fenced ```` ```active-md ```` blocks, or `<ActiveDocument source="../assets/<file>.md" />`, which reads from **this site's** `assets/` folder. Same rules as in lessons; see [ActiveMD](#optional-activemd-document-0131).
- **Forms:** `<NotifyMe />` (email me about new classes, see [email-list.md](./email-list.md)) and `<ContactForm />` (a visitor writes to the course team, see [Contact form](#contact-form-site-pages)).
- **No** `lesson:` / `offering:` link resolver, **`Quiz`**, **`VideoPlayer`**, **`ResourceLink`**, or **`CourseImage`** on site pages.

### Site asset URLs vs visibility

If someone obtains a **direct** `/api/site-assets/...` URL: for **public/unlisted** sites the handler serves **without Clerk**; for **private** sites it requires **Clerk** and the site's team or a `sharedWith` email. On top of that, a file that pages use is served only to people who can read one of those pages, so the image of a draft or group page stays with the page (404 for everyone else). The same holds for lesson files under `/api/offering-assets/...`: a draft or scheduled lesson's files open with the lesson. See [Auth and visibility](./auth-and-visibility.md#per-file-asset-access).

## Compile pipeline

Configured in [`app/offerings/[offeringSlug]/[lessonSlug]/page.tsx`](../app/offerings/%5BofferingSlug%5D/%5BlessonSlug%5D/page.tsx):

- **`next-mdx-remote/rsc`** — `compileMDX`, default **`blockJS: true`** (removes `{…}` expressions only; it does not remove HTML tags)
- **HTML allowlist** ([`lib/mdx-html-allowlist.ts`](../lib/mdx-html-allowlist.ts), first rehype step, lessons and sites, #88) — HTML tags typed into MDX are limited to safe formatting tags (`kbd`, `mark`, `sub`, `sup`, `details`/`summary`, `span`, tables, …). Others (`script`, `iframe`, `form`, `input`, `button`, `style`, `svg`, `meta`, `object`, `embed`, …) are removed with their contents. Allowed tags keep only plain-text `title`/`lang`/`dir` and a few per-tag attributes (`href`, `src`, `alt`, `colSpan`…); no `className`, `id`, `style` or event handlers. Links and images take only same-site, `http(s)` and (links) `mailto` URLs. Components (`<Quiz>`, `<VideoPlayer>`…) are unaffected.
- **remark-gfm** — tables, strikethrough (`~~x~~`; a single `~` stays text, e.g. `~5%`), autolinked URLs, footnotes. Tables are wrapped in a focusable scroll region ([`lib/mdx-tables.ts`](../lib/mdx-tables.ts)), see [Tables](#tables)
- **remark-directive** + custom remark step for callouts/details ([`lib/mdx-callouts.ts`](../lib/mdx-callouts.ts))
- **remark-math** / **rehype-katex** for LaTeX
- **rehype-slug** — assigns heading ids (see [Heading anchors](#heading-anchors))
- **rehype-autolink-headings** — hover permalink on h2/h3 only (see [Heading anchors](#heading-anchors))
- **Lesson TOC** — [`extractLessonTocItems`](../lib/mdx-lesson-toc.ts) runs a separate **`@mdx-js/mdx`** compile using the same public remark/rehype plugins as above (no next-mdx-remote sanitizers), captures **`h2`** / **`h3`** ids after **rehype-slug**, and renders a sticky right nav on **`lg+`** ([lesson page](../app/offerings/%5BofferingSlug%5D/%5BlessonSlug%5D/page.tsx)). On smaller breakpoints the TOC is hidden.
- **`Anchor`** / **`AnchorBlock`** — see [Manual anchors](#manual-anchors)

## Table of contents (lesson layout)

On **`lg`** breakpoints and up, lessons show **On this page** in a sticky column to the right. Entries come from Markdown **`##`** and **`###`** headings only (same ids **rehype-slug** assigns; duplicate titles get **`…`**, **`…-1`**, … like GitHub-style slugs). Links use **`#heading-id`**. Top-level **`#`** headings in MDX are **not** listed (they are optional in-lesson titles; the page **`h1`** is still the lesson title from **`offering.yaml`**).

Extraction uses the same **`remarkDirective`**, **`remarkCalloutDirectives`**, **`remarkMath`**, **`rehypeKatex`**, and **`rehype-slug`** pipeline as the rendered lesson. Content that relies on next-mdx-remote’s JS-expression stripping might theoretically diverge; normal prose headings stay aligned.

## Heading anchors

Slug ids come from **rehype-slug**; permalink glyphs come from **rehype-autolink-headings** on **`h2`** and **`h3`** only. Styling: `.lesson-mdx .heading-permalink` in [`app/globals.css`](../app/globals.css).

| Heading | id from slug | Permalink icon |
|---------|--------------|----------------|
| MDX `# ...` → h1 | Yes | No |
| MDX `##` / `###` → h2, h3 | Yes | Yes (shown on hover) |

### Manual anchors

**Invalid `id`:** Values that fail [`isSafeManualAnchorId`](../lib/mdx-internal-links.ts) are not written to the DOM. In **development** (`NODE_ENV=development`), [`Anchor`](../components/mdx/Anchor.tsx) and [`AnchorBlock`](../components/mdx/AnchorBlock.tsx) also emit a **`console.warn`**. There is no build-time or runtime **duplicate-`id`** detection yet; authors must avoid clashes manually.

**Uniqueness:** Manual **`Anchor`** / **`AnchorBlock`** **`id`**s must be **unique within the rendered lesson** (one HTML document, including layout-provided heading **`id`**s from **rehype-slug**). Do **not** reuse an **`id`** that a heading on that page already has (infer the slug from heading text or inspect the DOM). Duplicate **`id`**s produce invalid HTML and unreliable fragment scrolling.

Sources: [`Anchor.tsx`](../components/mdx/Anchor.tsx), [`AnchorBlock.tsx`](../components/mdx/AnchorBlock.tsx).

#### Inline (`Anchor`)

Inline wrapper — does not break text flow:

```mdx
The <Anchor id="five-year-rule">five-year rule</Anchor> is …
```

Props: **`id`** (string literal). Same validation as URL hash fragments.

#### Block (`AnchorBlock`)

Block wrapper with hover **`#`** permalink:

```mdx
<AnchorBlock id="roth-clock">
The five-year clock starts …
</AnchorBlock>
```

Props: **`id`** (string literal).

#### Cross-lesson links to manual anchors

Use **`offering:`** / **`lesson:`** pseudo-links with a **`#fragment`** that matches the manual **`id`**:

```markdown
[See five-year rule](offering:investing-basics-2026-05/lesson-1#five-year-rule)
```

## Internal pseudo-links (`lesson:`, `offering:`)

Markdown links render through [`components/mdx/MdxAnchor.tsx`](../components/mdx/MdxAnchor.tsx). Normal `http(s):`, `mailto:`, and plain `#fragment` URLs are unchanged.

Special href schemes (resolved at render time; no `next/link` required):

| Pattern | Resolves to |
|---------|-------------|
| `lesson:<lessonSlug>` | `/offerings/{currentOffering}/{lessonSlug}` |
| `lesson:<lessonSlug>#<frag>` | same path + hash when fragment is safe |
| `offering:<offeringSlug>` | `/offerings/{offeringSlug}` |
| `offering:<offeringSlug>#<frag>` | overview URL + hash when fragment is safe |
| `offering:<offeringSlug>/<lessonSlug>` | `/offerings/{offeringSlug}/{lessonSlug}` |
| `offering:<offeringSlug>/<lessonSlug>#<frag>` | lesson URL + hash when fragment is safe |

- **`currentOffering`** is always the lesson page’s route slug (same-offering shorthand).
- **Slug segments** must pass [`isSafeSlug`](../lib/slug.ts); malformed pseudo-links are left unchanged (authors see broken navigation rather than inventing paths).
- **`#fragment`**: optional; must match `[a-z0-9]+(?:-[a-z0-9]+)*` and length ≤ `SLUG_MAX_LENGTH`, or the entire href is left unchanged.
- **`http:`**, **`https:`**, **`mailto:`**, **`#local`** fragments only, and other schemes pass through untouched.

Resolver: [`lib/mdx-internal-links.ts`](../lib/mdx-internal-links.ts). Does not bypass Clerk or `students.yaml`; targets are ordinary internal URLs.

## Expression attributes

The remote MDX pipeline removes JSX attributes whose values are JavaScript expressions (security/default). Therefore patterns like `choices={[ "a", "b" ]}` or `answer={0}` are **stripped** before components receive props. Use **string literals** where needed (e.g. JSON in a single-quoted attribute for `Quiz`).

## Wired components

| Tag / pattern | Role |
|---------------|------|
| `<CompoundInterestCalculator />` | Client interactive demo |
| `![alt](../assets/file.png)` | Rewritten to authenticated asset URL |
| `<CourseImage src="..." alt="..." />` | Wrapper resolving offering-relative paths |
| `<VideoPlayer … />` | Bunny Stream (signed), Vimeo or Cloudflare iframe embed |
| `<ResourceLink assetId="..." />` | Link from `resources.yaml` — local file via asset API or external `https` URL |
| `<DownloadFile assetId="..." />` | Signed-offering file delivery hook |
| `<Quiz … />` | Client-only MCQ; see below |
| ```` ```selftest ```` | Several questions, a score and feedback; see [Self-tests](#self-tests-several-questions-with-a-score) |
| `<Term>ETF</Term>`, `<Glossary />` | An English term the reader taps for its Russian card; the course's whole glossary. See [Glossary](#glossary-english-terms-with-a-russian-card) |
| `:ru[…]`, `:::ru` | Optional Russian explanations, shown when the reader turns them on; see [Russian explanations](#russian-explanations-optional-reader-controlled) |
| Markdown `[text](url)` | `<a>` via [`MdxAnchor`](../components/mdx/MdxAnchor.tsx); supports `lesson:` / `offering:` pseudo-URLs |
| `<Anchor id="…">…</Anchor>` | Manual inline fragment target — [Manual anchors](#manual-anchors) |
| `<AnchorBlock id="…">…</AnchorBlock>` | Manual block fragment target — [Manual anchors](#manual-anchors) |
| `##` / `###` headings | Drive the lesson **Table of contents** aside on wide screens ([TOC](#table-of-contents-lesson-layout)); not special MDX tags |

Callouts and details use directive syntax (below), not raw MDX tags. A colon in ordinary text (`key:value`, `words[beg:end:step]`, `60:40`) stays as written, also in the alt text of an image. The content check warns about a directive name that pages don't have, such as `:::warnning`.

## Quiz

Props: **`question`**, **`choices`** (JSON array **string**), **`answer`** (0-based index as string or number when literal), optional **`explanation`**.

Example:

```mdx
<Quiz
  question="What best describes compound growth?"
  choices='["Returns earn further returns over time","Only the principal grows each period"]'
  answer="0"
  explanation="Reinvested returns participate in future growth."
/>
```

No server persistence: state resets on navigation.

## Russian explanations (optional, reader-controlled)

Lessons and site pages are written in English. Russian help for readers who want it goes in two forms:

```mdx
**Compound interest** :ru[(сложный процент)] means returns earn further returns.

:::ru
Проще говоря: доход начисляется не только на вложенную сумму, но и на уже полученный доход.
:::
```

- `:ru[…]` is a short inline term or gloss. `:::ru … :::` is a block, which can hold paragraphs, lists, bold text and links.
- **Hidden by default.** Readers turn them on with **Пояснения на русском**. The switch appears at the top of any page that uses them, and in the course menu next to Style. The choice is remembered in their browser and applies on every page.
- **Admin preview** always shows them, dimmed, so editors can check the Russian text.
- Not available inside ```` ```selftest ```` YAML. Write self-test explanations in English, or put a `:::ru` block right after the self-test.

## Glossary (English terms with a Russian card)

For readers who know everyday English but not the financial terms. The term stays in English in the text; a tap shows what it means in Russian. Write each term once, in `content/offerings/<course>/glossary.yaml`:

```yaml
terms:
  - en: exchange-traded fund        # the main English name
    also: [ETF]                     # other names and abbreviations (optional)
    ru: биржевой инвестиционный фонд
    note: Фонд, который торгуется на бирже как акция; внутри сразу много компаний.   # optional
    section: Funds                  # heading in <Glossary /> (optional)
    lesson: lesson-03-funds         # lesson page that explains it: "Подробнее в уроке" (optional)
    auto: false                     # optional: only marked by hand (see below); or a list of names, e.g. [stock]
```

**Found automatically.** The first mention of each term on a lesson page becomes a term card by itself; later mentions on that page stay plain, and a term marked by hand anywhere on the page isn't marked again. Names match whole words in any case with a plural ending (`ETFs`, `bonds`). Abbreviations in capitals (ETF, IRA) match in capitals only, and parts of hyphenated words are skipped ("term" in "long-term", "interest" in "high-interest"). Headings, links, code, math, Russian/English notes and components other than callouts and details are left alone. For a word that often means something else in the text ("option" as a choice, "Social Security"), set `auto: false`; to find only some of a term's names, list them (`auto: [stock]` keeps "share of the result" plain).

To mark a term by hand (another place on the page, or a term with `auto: false`), in any lesson of the course:

```mdx
Most investors start with <Term>ETFs</Term> rather than single <Term of="stock">equities</Term>.

<Glossary />                    {/* every term, by section, in file order */}
<Glossary section="Funds" />    {/* one section */}
```

- `<Term>` finds the term by its `en` name or any `also` name, ignoring case and a plural ending (`ETFs`, `shares`). When the text differs, name it: `<Term of="stock">equities</Term>`.
- The term is dotted-underlined; a tap or click opens a card with the English names, the Russian, the note and the lesson link. Esc, a tap outside or × closes it. No JavaScript: it's a native popover, so it works in the admin preview too. Older browsers show the Russian as a tooltip.
- The card is always in Russian, whether or not the reader turned on **Пояснения на русском**.
- A term that isn't in glossary.yaml shows as plain text (wavy red underline in the admin preview), and the server logs it. A broken glossary.yaml shows every term as plain text and logs the error.
- Each name may be used by one term only.

## Link preview pictures

When a site page's link is shared (Facebook, Telegram, Slack, …), the preview card shows an image
made from the page's title and first paragraph. To make a page stand out, give it its own picture
in `site.yaml`:

```yaml
pages:
  compound-interest: { image: previews/compound-interest.png }
```

- The path is under the site's `assets/` folder; `.png` or `.jpg`, best at 1200×630.
- The picture then fills the card, with the site's name in a small label. The title and
  description still show, as text under the image.
- Facebook shows only a middle strip of the image in feeds and comments, so keep the subject in
  the middle and avoid text near the top and bottom edges.
- Anyone who sees the link sees the picture, even when the page is for members only. Drafts,
  scheduled and private pages keep the platform's card.
- Facebook keeps a card it has seen: after a change, open the
  [Sharing Debugger](https://developers.facebook.com/tools/debug/), paste the page URL and press
  **Scrape Again**.

## Compact calculator catalog (site pages)

Place `<CalculatorCatalog />` on a line by itself after the introduction, followed by normal H2
topic headings and independent, top-level fenced `active-md` documents. Each document should
contain one `:::controls[Title]` calculator group with its reduced inputs, useful result(s), optional
chart, brief assumptions and a link to the full article. Readers see each one as a closed row with that
title; it opens on a tap, also without JavaScript, and starts only then, so a long catalog stays quick on
a phone. A shared link opens its own calculator. At desktop widths the page expands to two
columns; on narrower screens it stays a single column. The layout also applies in the site-page
editor preview. Topic headings and prose occupy a full row. On public pages, the marker also
enables localized client-side search and topic filters. Search matches the authored controls text
and article links. Filtering only hides existing cards, so their edited inputs remain intact.

Give every calculator a unique stable `scenario="catalog-name"` ID on its fence, even when sharing is
not enabled, so its local inputs stay with the correct calculator after reordering.

When one labelled controls fieldset contains the entire ActiveMD document, ActivePress places its
existing Reset values button inside the fieldset (visible only when values differ from defaults).
For longer documents or multiple groups, reset stays outside because it resets the whole document.

## Article covers and compact index rows

Use the same `pages.<slug>.image` in `site.yaml` for the share card, the body cover and the
index thumbnail. These components are opt-in on site pages; ordinary links and existing covers
do not change.

- Put `<ArticleCover alt="A savings illustration" />` below the article's H1 and outside its
  `active-md` fence. With no image configured, it renders nothing. Omit `alt` for decorative art.
- On an index page, use `<ArticleRow page="compound-interest" />` between category headings.
  This reads the site's page title and first prose paragraph, with one clickable row and a
  decorative thumbnail. Use optional `title`, `summary` or `note` string attributes to keep curated
  wording. Rows listing missing, unlisted, scheduled, draft or restricted pages render nothing.
- For a small download, put a pre-sized `<name>.thumb.jpg` next to the configured image, e.g.
  `previews/compound-interest.thumb.jpg` for `previews/compound-interest.png`. A 288×151 crop
  keeps a 144-pixel thumbnail sharp on 2× displays. Without a thumbnail, the row uses the full
  cover; without a cover it is text-only. Both use the normal site asset permissions.

### Local article search and reading paths

Place `<ArticleTopics />` once before the first category. Keep each H2 and its rows as
siblings of this marker. The page then gets wider and shows its rows as cards: a compact row on
a phone, a picture on top and up to three columns on a larger screen. Topic buttons come from the
H2s. A paragraph of nothing but links to those H2s right above the marker is hidden once the
buttons work, and stays for readers without JavaScript. The build makes a sharper 640-pixel
picture for these cards from each public page's cover. Readers can combine a topic with words from titles, summaries,
notes and optional `keywords`. Checks ignore case, punctuation and the distinction
between ё and е. Search runs entirely in the browser without adding the query to the URL.

```mdx
<ArticleTopics />

## Investing

<ArticleRow page="funds" keywords="ETF index" steps="Getting started=2" />

## Retirement

<ArticleRow page="roth" keywords="IRA retirement account" steps="Getting started=1|Taxes=2" />
```

Each `steps` entry joins a path by its localized title and provides its order from 1 to 9999.
Separate entries with `|`. Avoid `|` and `=` in titles. Only cards visible to a signed-out
reader contribute steps. Path links append a browser-only fragment such as
`#guide=Getting%20started`. Use literal top-level cards on the configured
`articleNavigation.index` and list each step in `articleNavigation.pages`. This lets
articles show the path position, completion and previous/next links at both ends.
Standalone and calculator-share links open the article by itself. Renaming a path
retires its old navigation fragment while retaining article completion.
Filters temporarily hide the guides. Clearing filters brings them back. The complete
public catalog and heading links work without JavaScript.

A checkmark saves only a completion flag per article in this browser's local storage, separately
for each signed-in reader ([details](content-sources.md#several-people-on-one-browser)).
Explicitly paired translations share the English canonical path as a key. Reset asks for
confirmation and clears only the articles in the current guides. When storage is blocked,
marks on the index can still be changed for the current visit. Course progress is independent.

Public articles in that group also offer bookmarks. The index lists bookmarks in the
current language and has an opt-in switch for the last six articles visited. Switching
it off clears the list. Each signed-in reader has their own bookmarks, list and switch.
These features store canonical paths locally. They omit query
strings, calculator values and fragments. Lists only show cards currently visible in
the catalog. Hiding an article does not erase prior browser history on a reader's device.

## Article dates and copies on other sites

An article's dates, and its addresses on other sites, go in `site.yaml`, not in the MDX file:

```yaml
pages:
  compound-interest:
    date: 2026-05-01
    updated: 2026-06-02
    originals: [https://example.com/compound-interest]
```

- With a `date`, an article listed in `articleNavigation.pages` shows "Published May 1, 2026" ("Опубликовано
  1 мая 2026 г." on a Russian page) above the text and appears in the site's RSS feed, with its title and first
  prose paragraph.
- Set `updated` after a real change to the text, not for a typo.
- Add `canonical: https://…` only when search engines should prefer the copy on another site. The page here then
  leaves the sitemap.

All settings: [Content layout](./content-layout.md#article-dates-canonical-links-and-the-rss-feed).

## A Russian site with optional English

A site can be written in Russian: set `language: ru` in its `site.yaml`, or for one page only
under `pages:` (`pages: { index: { language: ru } }`). The page text then gets `lang="ru"`; the
default is English. English for readers who want it goes in the same two forms,
with `en`:

```mdx
**Сложный процент** :en[(compound interest)]: доход приносит доход.

:::en
Simply put: returns earn further returns.
:::
```

- Hidden by default. Readers turn them on with **Show English**, at the top of any page that uses
  them; the choice is remembered in their browser. It is separate from the Russian switch.
- Admin preview always shows them, dimmed.
- The platform's own buttons and messages (sign in, pay, checkout) stay in English for now.

## Contact form (site pages)

`<ContactForm />` puts a **Write to us** form on a site page, for visitors who are not enrolled yet (enrolled students have the course's Help page, [help-questions.md](./help-questions.md)). The visitor leaves an email, an optional name and a question; the course team gets it by email, with the visitor as reply-to. After sending, the form gives way to a **Message sent** panel (with the text quoted back and a **Write another** button); an error shows in a red box by the button and keeps what was typed.

```mdx
Остались вопросы? [Напишите нам](#contact)

<ContactForm offering="investing-basics-next" />
```

- **`offering`** (optional, a plain string: `offering={…}` is dropped like any expression prop): the course the questions are about. Its team gets them: the people Help sends "Something else" questions to (`help.other` in `offering.yaml`, default the owners). Without it, the site's owners get them. It must be a course of the same customer; another customer's course shows an error box (and `npm run check:content` reports it). When nobody matches, the customer's support address gets it.
- **`title`**, **`text`**, **`button`** (optional): replace the form's heading, intro and button text.
- **`lang`** (optional, `en` or `ru`): the form's own words. By default they follow the page's language (`language:` in `site.yaml`), so a Russian page gets a Russian form.
- The form has `id="contact"`, so `[Write to us](#contact)` scrolls to it. Use it once per page.
- **Signed-in visitors** see "We'll reply to &lt;their verified email&gt;" instead of an email field (like `<NotifyMe />`), and that address is used.
- **Signed-out visitors** type their email. This needs Upstash Redis (`KV_REST_API_URL` / `KV_REST_API_TOKEN`, or `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`) for the daily limits; without it they see "Sign in to write to us" (Russian: "Войдите, чтобы написать нам") with a sign-in link back to the form.
- The form shows only when the customer's private users source can record messages (the `enrollments:` source in `sources.yaml`); otherwise nothing renders. In the admin preview it is a placeholder.
- After sending: "Thanks! We'll reply to your email." / "Спасибо! Мы ответим на ваш email." Errors say what to fix: a bad email, an empty or too long message (4,000 characters; 100 for the name), links in the message, today's limit, or a failure to send.

Where messages are stored, who gets them, and the limits: [help-questions.md](./help-questions.md#site-contact-form-write-to-us).

### Forms on a Russian page with "Show English"

On a Russian page with English notes (`:::en`), the words of `<NotifyMe>` and `<ContactForm>` (title, text, labels, button, messages, the Messenger line) switch to English while the reader has "Show English" on ([`components/Say.tsx`](../components/Say.tsx)). A form with its own Russian `title`, `text` or `button` takes the English ones as `titleEn`, `textEn` and `buttonEn`; without them, the form's default English words show.

## Buttons (site pages)

Call-to-action links that look like buttons, in a row (stacked on phones):

```mdx
<Buttons>
  <Button href="#notify-me">Узнать о старте</Button>
  <Button href="/s/investing-for-beginners/fund-fees" secondary>Попробовать калькулятор</Button>
</Buttons>
```

`href` may be an anchor on the page (`#notify-me` is the `<NotifyMe />` form, `#contact` the contact form), a path on this site (`/…`) or an `https://` link; anything else shows as plain text. `secondary` gives an outlined button ([`components/mdx/ButtonLink.tsx`](../components/mdx/ButtonLink.tsx)).

## Self-tests (several questions with a score)

For a lesson check with several questions, use a ```` ```selftest ```` fenced block written in YAML. Learners answer, press **Check answers**, and see a score, which answers were right, the correct answer and an optional explanation. **Try again** clears it.

**Saved scores:** when a signed-in student presses **Check answers**, their score is saved (the last one per self-test, not the answers), and the self-test shows "Last time: 4 of 5 (Mar 3)". Owners and editors see per-self-test results (how many students, the average, how many got everything right) under **Self-test results** on the offering's admin page. Editing a self-test's questions starts it afresh: old scores belong to the old questions. The course page lists the self-tests a student has no saved score for.

````mdx
```selftest
title: Check yourself            # optional; default "Self-test"
questions:
  - question: What makes compound growth faster than simple growth?
    choices:
      - Returns are reinvested and earn returns of their own
      - The principal is withdrawn each year
    answer: Returns are reinvested and earn returns of their own
    explanation: Each year's growth is added to the balance.   # optional, shown after checking
  - question: Which of these slow a real portfolio's growth?   # several correct answers → checkboxes
    choices: [Fees, Inflation, Reinvesting dividends]
    answer: [Fees, Inflation]
  - question: Doubling the years doubles the final balance.    # true / false
    answer: false
  - question: $1,000 at 10% a year for 2 years is how much?   # typed number
    answer: 1210
    tolerance: 0.5     # optional; accepted range is answer ± tolerance (default 0)
    unit: dollars      # optional; shown next to the input
```
````

- **The answer is the choice's text**, not a number, so reordering choices never breaks a question. Case doesn't matter.
- **The question type comes from the answer:** text means one choice, a list means several, `true`/`false` means true/false, and a number without `choices` means a typed number. You can also set `type: single | multi | truefalse | number`.
- **Typed numbers** accept `1,210`, `$1 210.50` and `8%`.
- **Mistakes show on the page:** a misspelled answer or invalid YAML shows a "Self-test could not load" message naming the question, so check the page after editing.
- **Admin preview** shows a placeholder with the question count. Try the test on the published lesson.
- **Limits:** up to 50 questions, 10 choices per question, and 2,000 characters per text field. All text is shown as plain text (no Markdown or HTML).

## VideoPlayer

- **Registry:** `<VideoPlayer assetId="lesson-1-recording" />` — id defined in `videos.yaml`.
- **Inline:** `<VideoPlayer provider="bunny" libraryId="123456" videoId="<guid>" />`, `provider="vimeo" videoId="..."` or `provider="cloudflare" playbackId="..."`. Prefer the registry, so ids live in one place.
- **Bunny Stream** is the provider for paid lesson recordings: the embed link is signed on the server after the enrollment check. Setup, security settings and checks: [Lesson recordings with Bunny Stream](./video-bunny.md).

Optional env **`NEXT_PUBLIC_CLOUDFLARE_STREAM_CUSTOMER`** overrides default iframe host; otherwise defaults apply per [`VideoPlayer`](../components/mdx/VideoPlayer.tsx).

Provider notes: Bunny embeds are signed with `BUNNY_STREAM_TOKEN_KEY` (server env). Vimeo and Cloudflare embeds use plain, unsigned iframe URLs, so anyone with the id can watch; don't use them for paid content.

## ResourceLink

- **Registry:** `<ResourceLink assetId="worksheet-1" />` — row defined in `resources.yaml` beside `videos.yaml`.
- **Local** (`type: local`): `path` is relative to `assets/`; each slash-separated segment must pass [`isSafeAssetSegment`](../lib/slug.ts) (filenames may include `_` and `.`; not limited to slug-only characters).
- **External** (`type: external`): `url` must be `http:` or `https:`; optional `warning` text appears under the link.

Unknown ids or missing files (local) render an amber notice in the lesson.

## CourseImage and markdown images (lessons)

- Markdown: `![alt](../assets/name.png)` — rewritten for asset API.
- Component: `<CourseImage src="file.png" alt="..." />` — src relative to offering `assets/`.

## SiteImage and markdown images (sites)

- Markdown: `![alt](../assets/name.png)` — rewritten to **`/api/site-assets/<siteSlug>/...`** ([`prepareSiteMdxSource`](../lib/mdx-site-compile.tsx)).
- Same rewrite applies to Markdown links: `[label](../assets/file.pdf)`.
- Component: [`SiteImage`](../components/mdx/SiteImage.tsx) is wired as the default **`img`** mapper for site MDX; **`src`** is relative to **`content/sites/<siteSlug>/assets/`** unless **`http(s)`** or absolute **`/`**.

See **Site pages (`/s/*`)** above and [Auth and visibility — Site asset API](./auth-and-visibility.md#site-asset-api).

## Tables

Write GitHub-style Markdown tables; alignment colons (`---:`) are respected. Inline Markdown works in cells.

```md
| Account | Taxed going in? | Taxed coming out? |
| --- | --- | --- |
| Traditional IRA | No | Yes |
| **Roth IRA** | Yes | No |
```

- Each table sits in a `div.table-scroll` region (`role="region"`, `aria-label="Table"`, `tabindex="0"`): a wide table scrolls inside its own box on phones and can be scrolled by keyboard, instead of widening the page.
- Borders and the header tint come from the text color, so tables stay readable in every style.
- Tables inside ```` ````active-md ```` blocks are rendered by ActiveMD itself and can hold `:value[…]` and `:edit[…]` controls.

## Callouts (directives)

Supported container directive names: **`note`**, **`tip`**, **`warning`**, **`danger`**, **`important`**, **`exercise`**.

Default title comes from the directive name; bracket syntax overrides the heading:

```markdown
:::tip
Short tip body.
:::

:::warning[Custom title]
Body text.
:::
```

Close with a line containing only `:::`. Implementation: [`Callout`](../components/mdx/Callout.tsx).

## Details (collapsible)

Native `<details>` via directives:

```markdown
:::details[Optional summary]
Body supports markdown and math.
:::

:::details
Summary defaults to “Details”.
:::
```

Implementation: [`Details`](../components/mdx/Details.tsx).

## LaTeX

- Inline: `$...$`
- Block: `$$` on own lines

Escape literal dollar signs when needed (e.g. `\$100`) to avoid accidental math spans.

## Adding new interactive blocks (philosophy)

- Prefer **small client islands** registered in the lesson page’s MDX component map; keep lesson compilation on the server.
- Author-facing API should stay **declarative** (props / directives) to survive `next-mdx-remote` expression stripping where applicable.
- **Persistence** (scores, progress, analytics) is out of band until an explicit backend exists; avoid implying saved state without wiring.

## See also

- [Architecture](./architecture.md)
- [Auth and visibility](./auth-and-visibility.md)
- [Content layout](./content-layout.md)

## Optional ActiveMD document (0.18.0)

In a lesson or on a site page, use a **literal string** attribute:

```mdx
<ActiveDocument source="../assets/compound-interest.md" />
```

The source is a UTF-8 Markdown file in that offering's (or, on site pages, that site's) `assets/` directory,
limited to 128 KiB. Nested safe filenames work; URLs, absolute paths, traversal,
symlinks and `.mdx` files are rejected. No browser endpoint fetches the source.
The component inherits the enclosing page's authorization: lessons need an
enrolled learner or admin; site pages follow the site's visibility (public sites
are public, so their calculator files are too). Do not place secrets in document content.

The server uses the published sanitized `renderActive` pipeline and displays
positioned author diagnostics. Numeric controls and math become live after
hydration, with independent state per instance and listener cleanup on unmount.
The locale is explicitly `en-US` on both server and client. No quiz attempts,
reader values or results are sent to the server. Changed inputs are remembered in the
reader's browser, separately for each signed-in account
([details](content-sources.md#several-people-on-one-browser)). Existing calculators and quizzes remain
separate. See the compound-interest example in investing basics lesson 3.

Admin HTML serialization renders the same sanitized defaults. Both the lesson
preview form and draft editor mount each embedded ActiveMD document independently
after inserting the serialized HTML, and destroy listeners when it changes.
Existing calculator/quiz placeholders remain unchanged.

### Why a component first?

An isolated Markdown document avoids passing calc syntax through MDX's JSX
expression restrictions (`blockJS` stays enabled), and avoids collisions with
lesson directives, TOC and heading transforms. Direct integration into the full
MDX remark pipeline remains a separate phase requiring plugin-order, directive,
heading and safety evaluation. Nested ActiveMD headings are outside the lesson
TOC. Do not replace existing lesson components until authenticated route testing
has verified the integration.

### Validation

`npm test` covers safe source resolution, real lesson compilation and static
preview defaults and multiple serialized preview documents. `npm run test:browser` uses a test-only local host with the real
client component to check hydration, numeric/math updates, independent instances
and unmount/remount in Chromium, Firefox and WebKit. It does not bypass or test
Clerk, and is not proof of authenticated production route acceptance.

### Write ActiveMD directly inside an MDX file

Use an explicit `active-md` fence. Four backticks around the block allow the
usual three-backtick calc fence inside it:

`````mdx
<Details title="Normal MDX">Existing components still work.</Details>

````active-md
```calc
input hours = 2 in 0..12
cost = hours * 50
```

:edit[Hours]{input=hours}

Cost: :value[cost]{format=fixed:2}.

$$C = {{hours}} \times 50 = {{cost | fixed:2}}$$
````
`````

Since ActiveMD 0.14.0:

- **Slider without its own number:** `:slider[Stocks]{input=sp step=5 output=none}`, then show the value
  yourself, e.g. `:value[sp]{format=pct}` (since 0.16.0: `pct:N` for a number already in percent,
  `percent:N` for a fraction like 0.6). Or keep the slider's number and format it:
  `:slider{input=share format=percent:0}`.
- **Pie charts:** values are weights, normalized to percentages of the total, and the chart redraws
  when inputs change. Quote expressions that contain spaces.

`````mdx
````active-md
```calc
input sp = 60 in 0..100
input bonds = 30 in 0..100
```

:::pie[Portfolio]{labels=both share=percent:0 format=fixed:0}
::slice[S&P 500]{value=sp}
::slice[Bonds]{value=bonds}
::slice[Cash]{value="100 - sp - bonds"}
:::
````
`````

`labels=percent` (default), `value`, `both` or `none`; `share=percent:N` for percentages (0.16.0; `digits=N` still works); `format` for values.

Colors follow the slice's position. Since 0.15.0, `color=1`…`8` on a slice keeps one meaning in one
color across a course's charts. In investing-basics: US stocks (and "you keep") 1, international 2,
bonds 3, cash 4, fees 6, lost growth 8, e.g. `::slice[Bonds]{value=bonds color=3}`.
See ActiveMD's README for the details.

Since 0.17.0 and 0.18.0, inside an `active-md` fence or an asset document:

- **Bar charts:** `:::bars[Monthly costs]{format=fixed:0}` with `::bar[Rent]{value=rent}` rows, all on one
  scale; `max=100` fixes the scale for "out of" charts.
- **Flowcharts:** `:::flow[Loan decision]` with `::node[Check {{score}}]{id=check shape=diamond}` and
  `::edge[yes]{from=check to=ok active=approved}`; `active=` highlights the path the reader's numbers take.
- **Number lines, meters, grids and shapes:** `:::numberline[…]{min=0 max=1}` with `::point`/`::range`,
  `::meter[Score]{value=score}`, `::grid[Chance]{total=100 filled=rain}`, and `::triangle`, `::rect`,
  `::circle` drawn to scale.
- **Tone:** `:value[gap]{good="gap < 0.05" bad="gap > 0.2"}` colors a result and adds ▲ / ▼.
- An unquoted value with spaces (`value=a + b`) is now an error that shows the quoted fix (`value="a + b"`).

Since 0.23.0:

- **Calc:** `if c then a else b`; a function body can be any expression; destructuring
  (`{ balance, paid } = y1`); arrays of numbers
  (`[1, 2, 3]`, `range(a, b)`, `for x in xs do x * 2`, `sum` / `len` / `mean` / `min` / `max`).
- **Columns and stacked bars:** `direction=up` draws vertical columns; a `::bar` line without `value`
  followed by `::segment` lines is one stacked bar. `show=expr` hides a bar, segment or slice while it is 0.
- **Generated rows:** a table or a bar chart can make one row per step of a record, with `from` (the
  first row), `next` (the row after `row`), `until` (the last row) and a constant `limit`. Rows follow
  the reader's inputs.

`````mdx
````active-md
```calc
input years = 10 in 1..40
fn year(prev) { prev with { year: prev.year + 1, balance: prev.balance * 1.05 + 1200, paid: prev.paid + 1200 } }
y0 = { year: 0, balance: 10000, paid: 10000 }
```

:::table[Year by year]{from=y0 next="year(row)" until="row.year >= years" limit=41 format=int}
::col[Year]{value=row.year}
::col[Balance]{value=row.balance}
:::

:::bars[Balance]{direction=up from=y0 next="year(row)" until="row.year >= years" limit=41 every=2 format=int}
::bar[Year {{row.year}}]
::segment[Paid in]{value=row.paid color=1}
::segment[Growth]{value="row.balance - row.paid" color=3}
:::
````
`````

Since 0.24.0:

- **Line charts:** `:::line` draws one line per `::series` over generated rows, with the same `from`,
  `next`, `until` and `limit` as tables. `x=` labels the rows; "Show data" shows the same numbers as a table.
- **Live chart labels:** `:value[expr]` and `{{expr}}` in a chart title or in a written bar, segment or
  slice label, or a line `::series` label, show the current value. Segment labels of a generated `:::bars`
  (one with `from` and `next`) stay constant.
- **Formats:** `plain` / `plain:N` without digit grouping (a year reads 2026) and `compact` / `compact:N`
  for short large numbers (1.2K, 3.4M).
- **Empty array:** `[]`, useful as a branch: `if n > 0 then range(1, n) else []`.

`````mdx
````active-md
```calc
input years = 10 in 1..40
fn year(prev) prev with { year: prev.year + 1, balance: prev.balance * 1.05 + 1200 }
y0 = { year: 0, balance: 10000 }
```

:::line[Balance over :value[years]{format=int} years]{from=y0 next="year(row)" until="row.year >= years" limit=41 x="2026 + row.year" xformat=plain format=compact}
::series[Balance]{value=row.balance}
:::
````
`````

Since 0.25.0:

- **`for` bodies:** `do` can be left out before a body that starts with `{` or `if`. A body that ends
  in an `if` without `else` leaves the element out, so a filter can use a value the body computes.
  Write `for p in prices if p > 10 then p`; the older `if … do` form still works but shows a warning.

`````mdx
````active-md
```calc
input limit = 10 in 0..40
prices = [12, 30, 7.5]
big = for p in prices if p > limit then p
taxed = for p in prices {
  t = p * 1.2
  if t > limit then t
}
```

:value[len(big)] prices are above the limit; with tax, :value[len(taxed)] of them, :value[sum(taxed)]{format=fixed:1} in all.
````
`````

Since 0.46.0:

- **Record patterns** take records apart wherever a name is bound: nested
  (`{ pos: { x, y } } = s`), as a function parameter (`fn cost({ qty, price }) qty * price`), and
  in `for`, `fold` and `scan` (`for { fee, extra } in plans do …`). A pattern names fields, not
  positions, so `{ fee }` alone accepts any record with `fee`.
- **`_`** marks what isn't read: a parameter (`fn f(_, k)`), a loop element (`for _ in range(1, n)`),
  or a field that must exist but isn't used (`{ x, y: _ }`). `_` can't be read or defined.

`````mdx
````active-md
```calc
input gb = 8 in 0..40
plans = [{ fee: 10, included: 2, extra: 4 }, { fee: 20, included: 10, extra: 2 }]
fn bill({ fee, included, extra }) fee + max(gb - included, 0) * extra
bills = for p in plans do bill(p)
months = sum(for _ in range(1, 12) do bill(plans[0]))
```

At :value[gb] GB the plans cost :value[bills[0]] and :value[bills[1]] a month; the first one, :value[months] a year.
````
`````

The full syntax, with which attributes are constants and which are live, is ActiveMD's
[docs/CONTROLS.md](https://github.com/vchernoy/active-md/blob/main/docs/CONTROLS.md).

**Reader inputs are remembered.** On lesson and site pages, numbers, checkbox groups,
multiple selections and records (including changes made by `apply`) are saved in the reader's
browser per page and block. **Reset values** restores the authored defaults and clears the
saved block. Other tabs follow changes when the reader isn't editing that block.
ActiveMD validates saved values against the current model and control options on restore.
Nothing is sent to the server. Admin previews never save reader inputs.

**Give a calculator an ID, so its saved values follow it.** Without one, values are saved by the
calculator's position on the page: moving, adding or removing a calculator above it loses or mixes
them. With an ID they stay with it. The attribute is the same in lessons and on site pages, on
the first line of a block (after `data` or `shared`, before the optional persistence option), or on `<ActiveDocument>`:

`````mdx
````active-md scenario="loan-payment"
```calc
input amount = 5000 in 0..100000
```
:edit[Amount]{input=amount}
````

<ActiveDocument source="../assets/savings.md" scenario="first-savings" />
`````

- An ID is a lowercase letter, then up to 63 lowercase letters, digits or hyphens, unique on the page.
  The content check reports a repeated one with both lines; until then neither calculator saves values.
  A live-session note (`live.mdx`) counts as part of the module's first page: the first open one, and any before it that isn't
  open yet.
- Keep the ID when you move the calculator or edit its text. Don't rename it or give it to another
  calculator. Use a new ID when a field changes its meaning or units.
- **Adding an ID to a calculator in a published lesson:** each reader's old values move to it once, on
  their next visit. That happens only when the calculator is still at the same position, the names of
  its fields are the same, no other calculator on the page has the same fields, no other
  saved position holds them, and every value still fits. With any doubt it starts from the
  author's values. One case can't be seen: of two calculators with the same fields, you delete one and give
  the other an ID in the same change. If it now stands where the deleted one was, it can take over the deleted one's
  numbers. So publish new IDs first, and move, delete or edit the calculators in a later change. Site pages don't carry old values over.
- In lessons an ID only names saved values. Shareable links and named copies stay on
  [public articles](content-sources.md#sharing-a-calculator-scenario).

**Memory-only site calculators.** For any sensitive named calculator, add the literal
`persist="false"` after its scenario ID on the opening fence, or on the asset component:

`````mdx
````active-md scenario="temporary-example" persist="false"
```calc
input amount = 5000
```
:edit[Amount]{input=amount}
````

<ActiveDocument source="../assets/example.md" scenario="temporary-example" persist="false" />
`````

This calculator always starts from authored defaults. Edits and Reset affect only the
current page's memory; reload/navigation restores defaults. It never reads, saves,
clears or migrates browser snapshots, follows another tab, opens shared values,
or offers scenario sharing/named copies, including on an otherwise shareable
article. Use a unique ID as usual; ordinary neighbors retain their positional
storage slots. Lessons do not support this option; invalid or nonliteral
options fail closed with a rendering error. Admin previews remain passive.
This does not erase previously saved snapshots, old shared links, or browser history,
and it is not a secure-deletion facility.

**Reader-controlled local remembering.** When appropriate for a sensitive site
calculator, use `persist="opt-in"` in place of `persist="false"`. It starts
from the same temporary mode; the reader may explicitly check **Remember my
inputs on this device** to save only this calculator in this browser. That
choice and current inputs share a separate bounded localStorage record, scoped
to the current reader, page path and unique calculator ID. No previously saved
ordinary inputs are restored or migrated. The checkbox and Reset remain local;
nothing is submitted to the server, no scenario link or named copy can be made,
and values are not synchronized between devices. Reset keeps the preference but
clears saved edits. Unchecking first stores a small, grant-specific revocation marker, so even if
the reader closes the tab while deletion waits for another tab, that grant can
no longer be restored. Open tabs and future visits remove the revoked record
under an exclusive Web Lock (then remove the marker). Cross-tab writes require
the browser's Web Locks API; stale writes cannot make revoked data eligible for
restoration. If storage denies both the marker and deletion, the checkbox
remains retryable and reports that revocation was not confirmed. If the marker
is durable but deletion fails, remembering is off and the reader is warned
that a stored record may remain. Open tabs do not acquire consent automatically; if consent is withdrawn
elsewhere they stop remembering without overwriting the reader's current
temporary edits. Reload acquires the persisted preference when present. Edits
are queued on accepted input updates; a tab closed before its write finishes may
lose the last edit. If storage is blocked or unavailable or
the browser cannot coordinate tabs, calculation remains usable without saving.
Snapshot size/shape validation still applies; a model that no longer accepts the
entire saved snapshot starts from authored defaults.

The explicit **Clear previously saved values** action removes only old named
input and named-scenario keys for this calculator in the current reader scope
and current/server-validated legacy paths. It never reads values, removes
old positional keys, clears the whole browser, or changes other calculators.
It is separate from revoking the new opt-in consent; neither action promises
secure deletion from device backups/history. Shared-browser users may still
access stored information, so local remembering is deliberately off by default.
As with memory-only calculators, admin previews are passive and lessons reject
this option.

Existing numeric snapshots stay readable. Nested numbers use version 2. Text inputs
and records or arrays containing text use version 3. All versions share the same browser
key and preserve array order and duplicates. Use only non-sensitive data in remembered
blocks. A browser profile can be shared by multiple people. Snapshots
are limited to 8 KiB and 200 named inputs. Large unchanged defaults are omitted if needed.
If the remaining edits exceed the limit or storage is disabled, a notice explains that
changes may be lost on reload.

**Code.** [`ActiveDocumentClient`](../components/mdx/ActiveDocumentClient.tsx) starts the calculators of
a block and keeps their controls disabled until they are ready. Each way of keeping inputs is a module in
[`components/mdx/active-document/`](../components/mdx/active-document/): `remembered` (ordinary calculators),
`memory-only`, `local-opt-in` and `temporary` (a shared link or a named copy); `start-documents` chooses
one. What is stored and when it is deleted is decided in `saved-inputs` and `pending-edits` for ordinary
calculators, in `consent-record` and `local-consent` for the opt-in, and in `earlier-copies` for clearing
older values. `shared-link` decides which calculator a link is for. These modules don't touch the page's
elements. They have unit tests (`tests/active-*.spec.ts`), and so do the choice in `start-documents`, what
the controls and the page's events do in `local-opt-in`, and the question before a shared calculation
replaces saved values (`scenario-banner`). Two more places store values: [`lib/active-carry-over.ts`](../lib/active-carry-over.ts)
moves them when a calculator gets an ID (unit tests too), and [`named-scenarios`](../components/mdx/named-scenarios.ts)
keeps the named copies. That one and the rest are tested in browsers (`tests/browser/`).

Each fence is an independent ActiveMD document. Variables do not flow between
fences, asset-backed documents or surrounding MDX. Inside it, write ActiveMD
Markdown, controls and math; platform JSX components such as `VideoPlayer` stay
outside the fence. The same 128 KiB source limit, sanitized renderer and client
lifecycle apply. Diagnostics use line/column positions within the embedded block.

**No ActiveMD quizzes.** ActiveMD's own quiz directives (`:::question`, `:answer`, `::choice`,
`::quiz-submit`), for example in a document pasted from TypeBridge, don't work in a fence or an asset
document here: readers would see their source text, right answers included. The content check reports
them as an error with the page and line. In a lesson, write the questions as a
[```` ```selftest ```` block](#self-tests-several-questions-with-a-score) next to the calculator; site
pages have no self-tests. Showing the directives as an example, inside a code fence, is fine.

This form works with MDX `blockJS` enabled: code content is passed as a literal
string, not as a JSX JavaScript expression. Ordinary `calc` code examples remain
examples; unmarked calc/controls throughout the MDX page are not automatically
reactive. Full-page plugin integration still needs separate design and tests.

Asset-backed documents resolve through `config/sources.yaml`, including external
course repositories, and never fall back to an unregistered local offering.

### Shared public datasets on site pages

Put public JSON in `content/sites/<site>/public-data/market.json`. The filename
selects the module name. Start with a lowercase ASCII letter, followed by
lowercase letters, digits or underscores, up to 64 characters total. Placing a
file here authorizes every page in this site to embed the entire record.
**Readers can see all fields, even fields the calculation never reads.**

```json
{"prices":[17,21],"firstYear":2024}
```

Use a single double-quoted dataset name on the opening fence.

`````mdx
````active-md data="market"
```calc
input units = 3
total = units * market.prices[0]
```

:edit[Units]{input=units}

Value: :value[total]
````
`````

For an asset-backed calculator, write
`<ActiveDocument source="../assets/stock.md" data="market" />` and use the
same Calc expressions in the Markdown file. The initial total is 51.
Each calculator still has independent inputs. Existing calculators without
a dataset work as before.

Use a UTF-8 JSON record with unique Calc field names, finite numbers, text,
nested records and nonempty homogeneous arrays. The JSON file and the combined
document plus generated module must each fit within 128 KiB. File paths, URLs,
symlinks, other sites and course lessons cannot select a dataset. Missing or
invalid data fails the content check and shows a calculator error in previews
and on the page. Check business rules such as common dates and series lengths
in the data generator and with Calc assertions.

### Sharing public data and Calc functions across sites and lessons

Use `shared="quotes"` to let two language editions use the same data and
formulas. An offering can also reuse the bundle in its lessons. The sites,
offering and bundle must belong to the same configured content source.
A bundle is a folder under `content/public-modules/`. **Everything in every
selected module is public to readers**, including unused fields, comments and
private helpers. Keep secrets and student data out of these files.

For example, create three UTF-8 files under `content/public-modules/quotes/`.

**manifest.json**

```json
{
  "sites": ["blog", "second"],
  "offerings": ["finance-course"],
  "modules": [
    {"name": "rates", "kind": "value"},
    {"name": "pricing", "kind": "calc"}
  ]
}
```

**rates.json**

```json
{"price": 17}
```

**pricing.calc**

```calc
import rates
fn cost(n) rates.price * n
export {cost}
```

The filename gives the library its name. Write the module body directly,
without a surrounding module declaration. Each import must refer to a module
earlier in the resolved module list. The library can be reused without copying its text.
This example displays 51 on either site and in a lesson of `finance-course`.

`````mdx
````active-md shared="quotes"
```calc
input n = 3
total = pricing.cost(n)
```

:edit[Units]{input=n}

:value[total]
````
`````

Asset-backed calculators can use
`<ActiveDocument source="../assets/quote.md" shared="quotes" />`. Pick either
`shared` or site-local `data` per document. Lessons support only `shared`.
The server checks the lesson's offering independently of any site grants.
A lesson can select a bundle only if the manifest lists its offering slug.
Omitting `offerings` or setting it to `[]` denies all lessons. To exclude
site pages, set the required `sites` list to `[]`. Each list accepts up to
64 distinct slugs.

A grant lets an author use the public module in any lesson of that offering.
Enrollment, release dates and admin preview permissions still control who
can read the lesson. Keep the lesson text and exercises in lesson files.
The platform checks the grant on every render and keeps lessons using shared
modules out of the public calculator HTML cache.

A manifest can include other bundles under the same source's
`content/public-modules/`. List their directory names in the optional
`includes` array. The page or lesson still uses one `shared` name.

```json
{
  "sites": ["investing"],
  "includes": ["annualreturns", "finance"],
  "modules": []
}
```

The server visits includes from left to right, loading dependencies before
the including bundle's own modules. A dependency reached through two paths
appears once. Every included bundle must allow the original site or offering.
Cycles, repeated names in one include list and collisions between distinct
module providers are errors. A bundle with includes can set `modules` to
`[]` to reuse just the dependencies. The graph may contain up to eight
bundles with at most four on any path, counting the selected bundle.

List 1–8 distinct module names across the graph. Use the same naming rules as for local datasets. A value module
requires a JSON record and cannot use the reserved filename `manifest.json`.
A Calc module uses a `.calc` file. Paths, wildcards and symlinks are rejected.

Keep all files together, including every manifest in the graph, within 128 KiB. The 128 KiB
budget for the document plus generated module source also applies. Use
`npm run check:content` and preview each language before publishing. Removing
a site or offering from the manifest prevents new renders after the change is deployed.
Previously published content can remain in cached pages and reader copies.

### Optional Python coloring on platform-approved sites

Ordinary `python` and `py` fenced blocks are escaped literal source. They never run code or interpolate Calc. The platform may enable the optional ActiveMD 0.46.0 syntax palette for a site only after approving its exact canonical customer, site, source ID, repository/ref and path in `lib/site-python-trust.ts` (default empty). Neither site metadata, MDX, a public link nor signing in grants approval. A GitHub source also needs the platform’s current fresh materialization proof from the successful sync; frozen snapshots, partial/failed syncs and missing or invalid proof leave normal site rendering available but coloring off. The proof is outside customer clones and freeze copies and never served as a public asset. The author's site editor may explicitly choose **Preview trusted Python code with colors** when the same platform approval and edit authorization hold; the ordinary preview remains plain. Do not opt in to coloring pasted code you do not consider trusted.

The reader renders plain code on the server. On an approved page with eligible fences, the bounded shared ActiveMD Python grammar applies after hydration, using at most one local worker/request at any time; no grammar/worker/style assets are requested for an unapproved or ineligible page. The ordinary-MDX discovery pool is capped at 256 eligible fences / 128 KiB. Small pages retain the eager 8-block / 8 KiB pass. Larger pages use bounded viewport demand: each burst remains at most 8 blocks / 8 KiB / 1.2 s, with source-free cold readiness capped at 600 ms inside the same burst and each source request capped at 350 ms. The page revision admits at most 128 attempted fences / 64 KiB, 32 bursts, 6 seconds active worker time and 8,192 added DOM nodes. Per-fence 2 KiB / 192 UTF-16 units per line / 80 split lines and token/depth caps are unchanged. Reverse scrolling never schedules the same attempted fence twice; remaining or canceled work stays plain. The host aborts on tab hide or revision/unmount. Missing assets, unsupported language, metadata, invalid worker replies, cancellation or timeout leave plain text. This is not a hard browser memory or CPU sandbox. Copy/selection preserves the text as rendered; pre-existing Markdown source asset-rewrite fidelity is tracked separately in #391. Native print of the page remains readable, without requiring a worker; static HTML SSR/serialization is plain. Ordinary fences outside approved site pages, lessons and embedded ActiveMD documents (including shared/library/scenario paths) remain plain; separate integration is needed for those hosts. This keeps embedded document provenance, revision hashes and shared-calculation behavior unchanged. Unmarked plain fences retain the existing MDX stylesheet: a very long ineligible line can still widen a mobile page. Fixing that plain-fence layout is separate from the optional highlight mode. No migration material or approved live site is added by this feature.

The locally generated `/active-md-highlight/<pinned-runtime-version>/` assets include the fixed worker, shared palette adapted to the site's host scope and full package notices. No additional CSP allowance or external script is required. Build with the standard `npm run dev` / `npm run build` commands (asset pre-steps); no Python runtime is downloaded.
