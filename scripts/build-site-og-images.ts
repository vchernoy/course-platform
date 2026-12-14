import { buildSiteOgImages } from "../lib/build-site-og-images";

buildSiteOgImages().then(
  (manifest) => console.log(`[site-og] indexed ${Object.keys(manifest).length} public cover(s)`),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);
