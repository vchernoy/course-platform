# Proposed composition of public Calc bundles

Status: design only. An article or a lesson currently selects one bundle with
`shared="name"`. Keep that fence stable. A future Rent vs Buy page could
select `shared="rentbuy"` with a manifest like this.

```json
{
  "sites": ["investing"],
  "includes": ["finance", "housing"],
  "modules": [{ "kind": "calc", "name": "rentbuy" }]
}
```

## Resolution contract

1. Resolve the page or lesson, customer and content source through existing
   server-side access checks. The server supplies this identity. An include is
   a bundle name, never a filesystem path, remote URL or expression.
2. Traverse dependencies in declared order, depth first. Check every manifest
   against the original document owner, including transitive dependencies.
   Keep the same real-directory and nested-source restrictions. An offering
   must have an explicit grant on every dependency. A site grant cannot substitute.
3. Track the active path to reject cycles and a completed set to deduplicate
   diamonds by source and bundle. Reject two distinct providers of the same
   module name, even with identical bytes. Never shadow an earlier import.
4. Append each bundle's modules in order after its dependencies. Require every
   import to resolve earlier. Do one prepare, analysis and render for the
   resulting snapshot. Preserve a single aggregate budget across all manifests,
   modules, JSON nodes, generated source and computation. Bound graph depth and
   visited edges before opening more files. Start with depth four, eight distinct
   bundles and the existing eight-module total. Count each distinct file once.
5. Recheck grants before cache access. Cache only eligible public renders by
   ordered dependency bytes, document, owner and runtime version. Keep shared
   lesson output outside public caches. Changes to any module must invalidate
   the revision used in calculation links.
6. Return a generic unavailable message on failure. Show the exact dependency
   path to trusted content authors in local checks only.

## Review criteria

- A diamond resolves once in deterministic order. A cycle, duplicate module,
  revoked nested grant, same slug in a different source, unsafe file or oversized
  graph stops before execution. Repeat after warming the cache.
- Compare the composed result with an explicitly flattened fixture, including
  inputs, form bindings, diagnostics, table rows and totals.
- No network loader, runtime user import or change to the Calc language.
  All included payloads are visible to readers. Keep private values outside
  public bundles.
- A comma-separated fence remains an alternative if two unrelated bundles
  need occasional use together. It duplicates the ordering contract across
  pages. Start with one reusable manifest and revisit after the first pilot.
