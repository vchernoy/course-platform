# Public article discovery and analytics

This audit covers source and local rendering tests. Search engine indexing, traffic and event delivery require separate production checks.

## Discovery

- Site metadata uses the canonical public path for anonymous indexable pages, including mounted Russian pages. The Open Graph URL matches that path. Configure SITE_URL to the production origin so metadata, JSON-LD and sitemap links agree.
- At build time, explicit mountTranslations entries create reciprocal hreflang links with self references. Keep an article unpaired until its translation is public. Check both URLs after a translation is published.
- The dynamic sitemap includes publicly indexable pages at their mounted paths. Test old addresses as redirects separately. Keep redirect sources and share fragments out of the sitemap. A page whose `canonical` is on another address is left out too, and carries no hreflang links; its Open Graph URL stays its own, so shared links open it here.
- For pages listed under articleNavigation, the server emits Article and BreadcrumbList only when the article, collection and publication home all pass anonymous indexing checks. The headline comes from the same title source as the social preview. `pages.<slug>.date` and `updated` in site.yaml add datePublished and dateModified, and the matching article:published_time and article:modified_time. Supply real bylines before extending the schema with them.

## Analytics boundaries

Production can load Vercel Web Analytics unless WEB_ANALYTICS=off. The page URL filter excludes admin, authentication and API routes. It clears the fragment (including both scenario versions) and keeps only code and five campaign parameters. Never place calculator values or personal identifiers in these retained parameters or the path.

This change adds no tracking. The URL filter does not sanitize arbitrary event properties. If aggregate share metrics are needed, review a fixed event schema first. Limit it to a public article ID, language and action such as copy or restore. Exclude links, inputs, outputs, fingerprints, user IDs and error text.

## Verification

- Run the article-navigation and site-social-metadata specs for escaping, public access, language and canonical links. The site-mount tests cover bilingual routes and the sitemap tests exercise visibility.
- The web-analytics test runs the browser boot filter against a synthetic scenario link and checks the outgoing URL.
- After deployment, compare anonymous HTML for each language with sitemap.xml and validate the structured data. With a synthetic scenario, inspect a production pageview and confirm the outgoing URL contains no scenario or private input. Avoid using real financial data for these checks.
