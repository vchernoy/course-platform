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
returns null and optional server-only value-free diagnostics. The isolated projection is tested
but **not exposed by any HTTP route or client bundle** in this release; the future integration must
select candidates from the actual server-rendered index and retain the existing request/cache
invalidation contract.

All/Any are set intersection/union; empty selection is the admitted universe for both. Exact is
direct assignment only; inclusive expands ancestors. Unknown and absent-from-universe selection
have empty postings, not a special publicly distinguishing error. Related does not expand results.
A future public search will resolve only approved projected concepts; internal retired mapping is
not a public route or alias oracle.

Deploy this tolerant engine before adding tags to content. To roll back to an older version that
does not recognize `topics`, first remove/revert authored `topics` in all affected site.yaml files
(or roll back to a version supporting the optional metadata); otherwise an older page-settings
validator rejects the new key. No content is migrated here, so a rollback now does not require any
content changes. Future pilot: review a small curated bilingual sample, then separately wire a
responsive discovery UI and visibility/cache tests of its real published HTTP payload.
