# #372 semantic taxonomy: site-local design and set-engine evidence

**Design review only. Do not merge as an implementation or migrate article tags until reviewed.** No change to current metadata parsing, content, ActiveMD, search, access or routes. Probe uses invented concept IDs and synthetic rows; no private article source/labels/inventory included.

## Choice of model

Use an explicit concept scheme per site, inspired by [W3C SKOS Primer](https://www.w3.org/TR/skos-primer/) and [SKOS Reference, §5 labels and §8 semantic relations](https://www.w3.org/TR/skos-reference/). Preferred/alternate/hidden labels separate from identity; direct broader relations infer transitive ancestors; related is symmetric, not transitive or hierarchical, and SKOS excludes overlap with ancestry. Our controlled vocabulary additionally rejects cycles, unknown references and ambiguous normalized aliases: stronger local editorial invariants, not a claim SKOS itself mandates a DAG. No RDF/SPARQL/datastore dependency.

Alternatives: a flat tag list is easiest but fails inherited search; a tree is simpler but cannot model one concept legitimately under several broader subjects; DAG with explicit parents and labels is right for this scope. Do not turn DAG into a universal knowledge graph or infer edges from article prose. A site content snapshot contains one approved vocabulary; shared cross-site vocabularies later need explicit stable ownership/version and permission contract.

## Proposal: versioned YAML and stable identities

Put schema and definitions in `content/sites/<site>/taxonomy.yaml`, loaded through existing tenant-scoped content root and validated together with `site.yaml`. Optional file: sites with no taxonomy keep current behavior. Use existing strict YAML tooling (`yaml` in lib/sites.ts), reject duplicate keys, aliases/anchors/merge-keys or uncontrolled expansion, unknown fields, oversized bytes/entries/depth/strings; never allow filesystem paths or script expressions in fields. Slightly extend the existing known page-settings list with optional `topics` on declared article pages; avoid reading tag metadata from arbitrary MDX front matter or duplicating metadata sources. Existing `SitePageSettings` validates exact keys, so this is a deliberate schema change. Proposed illustrative YAML:

```yaml
version: 1
concepts:
  - id: t-410a
    slug: retirement
    labels:
      en:
        preferred: Retirement
        alternate: []
      ru:
        preferred: Пенсия
        alternate: []
  - id: t-410b
    slug: ira
    parents: [t-410a]
    labels:
      en: { preferred: IRA }
      ru: { preferred: IRA }
  - id: t-410c
    slug: roth-ira
    parents: [t-410b]
    labels:
      en: { preferred: Roth IRA, alternate: [Roth individual retirement account] }
      ru: { preferred: Roth IRA }
```

`site.yaml` under `pages.<pageSlug>.topics: [t-410c]`. Existing article remains visible without topics; untagged pages are included under All/Search, not accidentally omitted. IDs are opaque stable IDs with short validated lexical form; a list (not record) lets validator detect duplicate IDs. Slugs are stable distinct route segments, not inferred from label; keep unique old slug tombstones/redirect mapping and never recycle IDs/slugs within site. Prefer ID-based routes if simpler. Rename changes labels only. Stable article identity initially canonical logical site/page after redirect resolution, unique within one site; language variants remain separate articles. If site hierarchy is used across translated sites, explicitly copy compatible IDs and validate each independent vocabulary version, do not auto-import another tenant. `siteAlternates` already handles article canonical/hreflang; it is not a taxonomy permission or ID equivalence system.

Localized preferred label required per supported locale of the vocabulary; alternate/hidden search labels optional, descriptions optional with explicit plain-text lengths. Alias matching must be exact after locale-aware policy: proposed NFC + Unicode lower-case (not full casefold; document limits), trim/collapse whitespace, map Unicode hyphen/non-breaking hyphen to ASCII hyphen only. Do not strip punctuation, diacritics, digits, or replace Russian ё with е; explicit approved alternates can express such equivalence. Locale-keyed alias map; identical normalized label in EN/RU can be separate concepts only with required explicit locale. Locale-free lookups return unique concept or ambiguity, never select silently. Collision across different resolved canonical IDs in one locale fails. Preserve synonyms through confirmed merges without erasing uncertainty. Test decomposed accent, Cyrillic case, hyphen, 401(k) versus 401k, ё versus е; the current word-search normalization is deliberately more forgiving, unsuitable for identity.

Direct parent IDs only, deduplicate or reject duplicate edges; topological cycle check; related edges written once then symmetric in memory, with no ancestry overlap in either direction. Optional retired concept records contain merge redirect and historical slugs/aliases; no active edges to retired nodes. Before committing a merge, explicitly migrate article assignments, parents, related edges and old slug redirects; validate resulting graph/aliases/URLs and refuse cycles. Keep retired IDs as tombstones for old URLs and migration tooling; CI warns or rejects legacy assignments after a defined transition rather than silently rewriting authored metadata. Related links never imply inherited membership. Broad + descendant tags are redundant for inclusive filtering but not exact-only intent: warn and suggest maximal-specificity antichain, never auto-delete; confirm editorial exception.

## Actual host integration boundary

Read public main 9fe75488 source (no private content). `components/mdx/SiteArticlePreviews.tsx` creates ArticleRow, resolves redirects then calls `sitePageView(target.site,target.page,{isTeam:false},Date.now())?.indexable` before even loading source. It emits admitted row link and manually authored keywords/steps; `components/mdx/ArticleTopics.tsx` groups **existing server-admitted DOM rows by h2 headings**, then filters one topic + substring words. This is not a real semantic taxonomy, and its `normalize` lowercases, folds ё and replaces punctuation: preserve as free-text search, not ID resolution. Use this existing UI for pilot, don't build a duplicate catalog.

Critical: “can open” is broader than “may appear in public discovery.” `lib/site-access.ts` indexable requires open + public visibility + public access. `lib/site-page-load.ts` checks viewer permissions/groups for individual pages, which may expose locked previews, not public taxonomic metadata. Public U in v1 must be **only actually indexable and source-present, canonical, locale-appropriate article rows approved by server**, as current ArticleRow (not all files and not every URL a signed-in user may open). Apply permission + source existence before selecting metadata, sending badges/postings, counting or searching. Restrict to the current site's canonical targets: existing article cards may follow explicit cross-site redirects but do not import the other site's taxonomy automatically; treat such legacy link cards as no semantic tags or exclude them from taxonomy-only results until explicit mapping. Avoid duplicating canonical target rows in counts. Distinct articles within one site use unique canonical IDs even if a diamond DAG has multiple paths.

Build-time validation may read all tenant-local metadata to diagnose unknown tags/dangling edges, but build artifact or client bundle must never contain private/draft/unlisted/paid/locked/future article IDs, tags, labels derived only from those articles, titles, counts, related or hidden metadata. Generate a public approved subset at snapshot/publication time; scheduled releases mean current visibility must still be applied at request time or via verified cache invalidation as existing pages require. A deployment invalidation must also revoke prior public topic/search metadata when page becomes private. Do not let auth-dependent output enter anonymous CDN routes (`app/s-anon`). For v1 skip private-personal topic pages, even signed in. Expose only concept nodes needed by public results or explicitly approved public editorial topic metadata, not every private vocabulary label (including related-only or empty labels); omit topic pages with zero public results unless explicitly approved. No public count may depend on inaccessible rows; no leak via sibling facet data, filter errors, canonical URLs, sitemap or related suggestions. Unknown/private topic lookup should not disclose existence via special error or redirect. Add server-response/payload tests, not only hidden DOM assertions.

Add topic IDs to server-rendered eligible same-site ArticleRows, and an approved compact vocabulary view; keep current headings/jumps/reading paths/reader shelf. Filter text and All/Any independently (intersection with text search). No new exact-only or NOT UI until user requests, but engine contracts can support them. Accessible multi-select buttons, pressed state, live result count, focus/reset and existing hash jumps at narrow viewport. Stable topic page route separate from arbitrary filters; choose reserved namespace after checking mounted site route collisions, redirect old topic slugs only within same site and approved public targets. Keep current article URLs, navigation and hreflang. Only index meaningful editorial public topic pages; noindex filter combinations and thin/empty pages. Do not deploy or change sitemap until policy reviewed.

## Algebra, storage, and measured evidence

Let A_exact(t) be authorized rows explicitly assigned a canonical ID; A(t) expands to descendant assignments by ancestor closure, includes t. One logical ID per result, no relation-name inference. Selected tags canonicalize and deduplicate. All selected = intersection; Any selected = union; zero selected = U in both (explicit UI convention, not mathematical empty union). NOT if introduced is U minus result, never global table complement. Parent & child = child; parent | child = parent. Related separate. Exact-only tests direct membership even when inclusive redundancy warning exists. Keep source direct assignments distinct from inferred postings; no mutation on querying.

Adjacent `372-taxonomy-probe.mjs` is an executable synthetic proof, not production schema/API. Uses pure native maps/sets and topological ancestor construction. Tests multi-parent diamond, alias normalization, old redirects, cycle/missing/related clash, direct/inclusive/related, zero selection and empty result, parent-child laws, explicit redundancy, site guard and independent graph traversal oracle; mock U prefiltered, **does not simulate host access control**. Input fixtures deliberately omit unauthorized rows. Retired ID canonicalizes in probe only; migration policy above still needs review.

Measured Node 24.24.0 local synthetic 1,200 concepts, 10,000 articles with up to 3 direct tags: 15,906 closure pairs; 29,867 direct and 279,761 expanded article postings; graph 85.3 ms, index 407.6 ms, 1,000 pair queries 39.1 ms; 8 larger graph queries compared exactly to independent per-row direct-edge traversal. A 1,000-node chain already generates 500,500 closure pairs (~119.3 ms). Timings are single run, local environment and GC dependent, not production latency or memory proof. Worst closure can grow quadratically, expanded postings O(articles × ancestors per direct tag). Thus use validated bounds (e.g. start maximum 2,000 concepts, max parent edges, depth, total closure pairs and postings; choose exact operational caps from representative pilot and 100k-row/deep/wide synthetic stress). On cap breach return clear validation diagnostic and keep last valid/discovery disabled for affected site rather than break unrelated tenant publishing; never reuse stale public auth-sensitive data. Prefer simple sets and bounded static artifact for current scale. Do not justify bitsets or search service until measured. On large expansion, alternative compute query descendant sets and union exact postings rather than materialize every expanded posting; compare memory/time before designing adaptive mode.

## Delivery tiers and review gates

1. Approve schema/version, ID/slug lifecycle and locale normalization, public discovery scope (indexable vs directly accessible), path ownership, limits and tenant safety, redirects/merge policy. Design PR only.
2. Small pure TypeScript engine and tests with strict schema + graph diagnostics, no deps/Fs/react in engine; inject already-authorized row universe; add site-local loader/validator using existing content-root contract, fail closed on unsafe invalid data without freezing unrelated tenants. No UI or private data migration.
3. Private Investing pilot 5–10 editorially reviewed EN/RU article pairs, no source copied here; ensure tags reflect actual main topic not incidental words. Validate canonical/site owner/snapshot, no tags on untagged page behavior regression. Compare against existing filter and search; test private/public/unlisted, min locale, release time, role, reset, stale cached data and duplicate redirect.
4. UI + topic page proof (responsive desktop/mobile and keyboard, test published JSON/HTML/sitemap against hidden metadata sentinel); only then add scoped related recommendations, preserving direct editorial links. Scoring can prefer specific direct shared IDs (broad inferred overlap weaker), exclude self and nonpublic/other-locale; deterministic stable tie-break, benchmark on approved corpus, human review. Do not silently rank related-only tags or auto-add crosslinks. 
5. Agent instructions read vocabulary existing IDs, propose new concept/aliases/edges in review, cite editorial rationale, warn/flag ambiguity and redundancy, no automatic mass taxonomy merge/rewrite. Future shared vocab, SKOS export, advanced query language only if a real consumer warrants it.

This design requires review. No new runtime package, content parsing, index/cache changes or collection of private metadata was performed.
