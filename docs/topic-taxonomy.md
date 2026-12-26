# Site-local taxonomy engine (v1, #380)

The engine is installed **without a discovery UI, routes, content migration, or client-side
vocabulary**. Existing site readers/search, article cards, sales pages, referral and enrollment
behavior stay unchanged. The reviewed design and future pilot sequence are in
[the design evidence](evidence/372-taxonomy-design.md).

## Optional metadata

A site may later define `content/sites/<site>/taxonomy.yaml`. This is synthetic illustrative data
only, not production content:

```yaml
version: 1
concepts:
  - id: t-a1
    slug: reserves
    labels:
      en: { preferred: Reserves, alternate: [Cash cushion], hidden: [Emergency cash] }
      ru: { preferred: Резервы, alternate: [Финансовая подушка] }
  - id: t-b2
    slug: emergency-reserves
    parents: [t-a1]
    oldSlugs: [cash-reserve]
    labels:
      en: { preferred: Emergency reserves }
      ru: { preferred: Резерв на чрезвычайные расходы }
retired:
  - id: t-c3
    slug: old-emergency-fund
    redirectTo: t-b2
    aliases:
      en: [Emergency fund]
```

Both locales' preferred labels are required; alternate, hidden and description (plain text)
are optional. IDs/slugs use lowercase ASCII letters, digits and separated hyphens (48/100
characters respectively). `oldSlugs` are explicit unique tombstones. `related` edges are authored
once, made symmetric, never transitive, and cannot overlap ancestry. Parent IDs must be
active; reject cycles. Retired IDs have one active redirect target, no chains or recycling.
The validator catches collisions in a snapshot; avoiding ID/slug reuse across revisions and
preserving redirect tombstones remain editorial review obligations.

A declared, source-present `articleNavigation.pages` entry may have
`pages.<slug>.topics: [t-b2]` in its **own** site.yaml. It can be draft/private; metadata is
not public by virtue of being valid. An unassigned article participates in the authorized
unfiltered universe. Broad+descendant direct assignments give a warning, not an auto-edit;
duplicates, unknown/retired IDs and undeclared or source-missing assignments are errors.

Normalization is NFC, Unicode lowercase, whitespace trim/collapse and replacement of U+2010 or
U+2011 by ASCII hyphen; no full casefold, punctuation, accent or ё/е equivalence. Unicode
controls, format characters and isolated surrogate code units are rejected before normalization.
The locale-free alias resolver reports ambiguity rather than arbitrarily choosing a concept.
Retired labels are explicit aliases of the active target. The server graph and all aliases
are private: the public payload omits aliases, descriptions, retired IDs and old slugs.

## Limits and failure behavior

The pure engine (`lib/topic-taxonomy.ts`) receives validated in-memory data and an explicitly
authorized universe. The server adapter (`lib/site-taxonomy.ts`) reads an optional 1 MiB regular
UTF-8 file using the tenant's content root, rejecting file symlinks, unsafe paths, malformed YAML,
duplicate keys, anchors/aliases, explicit tags/merge keys, more than 100,000 AST nodes or depth
20. The schema limits include 2,000 active+retired concepts, eight parents, 16 symmetric related
neighbors, 12 old slugs and 12 entries per alternate/hidden list; label/description lengths
160/500 UTF-16 units; max graph depth 32 (nodes), 250,000 ancestor pairs including self,
100,000 authorized article candidates/unique rows, 16 direct tags per row, at most one million
combined exact/inclusive postings and 32 selected topic IDs. Index construction enforces posting
limits as it builds; no unbounded transitive closure or stale metadata fallback.

`loadSite` continues to validate ordinary settings strictly. Structurally valid site.yaml may
contain topics of any value; topic-only entries are excluded from normal page settings (and so
cannot cause an ordinary missing-page check). The separate loader validates them; malformed
**whole** site.yaml remains an invalid site as before. Taxonomy diagnostics are strict content-check
errors (or redundancy warnings), including site-relative location and list indices, not author
values. Production's existing report-only content check never holds up deployment/enrollment.
Normal site loaders never read or return the taxonomy graph.

The public projection adapter receives actual index ArticleRow candidate slugs from the server
(not request-supplied arbitrary sites/slugs), resolves and checks the same server admission used
by ArticleRow, confirms source presence, declared article scope, same site, no external canonical
and explicit EN/RU locale, then deduplicates canonical rows. It emits only direct tags of eligible
rows and concepts with at least one eligible descendant (or own member); no private/empty/related-
only concepts, private counts, other-locale metadata, stale cache fallback, or raw graph. A failure
returns null and optional server-only value-free diagnostics. The engine slice originally exposed no HTTP/client payload. #422 adds the opt-in public
article-index integration described below, using the existing request/cache invalidation contract.

All/Any are set intersection/union; empty selection is the admitted universe for both. Exact is
direct assignment only; inclusive expands ancestors. Unknown and absent-from-universe selection
have empty postings, not a special publicly distinguishing error. Related does not expand results.
A future public search will resolve only approved projected concepts; internal retired mapping is
not a public route or alias oracle.

Deploy this tolerant engine before adding tags to content. To roll back to an older version that
does not recognize `topics`, first remove/revert authored `topics` in all affected site.yaml files
(or roll back to a version supporting the optional metadata); otherwise an older page-settings
validator rejects the new key. No content is migrated here, so rollback now does not require content changes.

## Opt-in article index (#422)

After a site owner reviews a small vocabulary and article assignments, add **`taxonomy: true`**
under its existing `articleNavigation` in `site.yaml`, for example:

```yaml
articleNavigation:
  index: articles
  pages: [retirement, roth-ira, emergency-fund]
  taxonomy: true
```

The existing declared canonical, indexable article index must contain exactly one top-level
`<ArticleTopics />` marker and literal `<ArticleRow page="..."/>` siblings under Markdown h2 headings.
Transparent top-level JSX fragments/expressions after the marker are unsupported: their DOM
siblings cannot be safely inferred from this literal index contract, so the whole semantic filter
is disabled instead of sending incomplete counts. Genuinely wrapped notes/details are excluded
from the projection. Unsupported layouts, missing/invalid taxonomy or no eligible tags leave
ordinary search intact.
The switch is default-off; malformed values disable discovery without breaking other pages.
Preview, non-public/external-canonical index pages, other host routes and unrelated sites do not
receive taxonomy data. Each translated/mounted site opts in separately using its own local
metadata; canonical links are resolved via the existing public-site path map.

The server sends only the used concept labels/parents/inclusive counts and canonical hrefs
with direct topic IDs from that same public same-locale index. UI additionally limits the
source to 1 MiB, candidate rows to 5,000, projected concepts to 256 and serialized payload
to 512 KiB. No raw graph, hidden or retired labels, aliases, private counts or outside rows.
Counts are distinct canonical articles across the eligible index, not text-dependent facet
counts. Existing heading topic and text search intersect with semantic filters. All selected
is intersection, Any selected is union, both include descendants, no tags returns the old
list (including untagged articles, other links and old ordering); selected tags deduplicate
canonical links in original index order. Keyboard-accessible chips are limited to 32. Clear
filters resets all selections and search; existing heading hash jumps remain native. Nothing
is written to storage or sent to the server on selection; no new filter URLs or topic
routes, canonical/hreflang/sitemap or cache changes. Invalid data does not reuse a previous
graph; existing signed-out route revalidation and deployment invalidation apply.

Only synthetic fixtures are added here. Review a small curated EN/RU content pilot before
enabling the switch in an actual site; no bulk tagging, topic pages or related recommendations.
To disable or roll back UI, set the switch false/remove it; retain engine support for authored topics.
