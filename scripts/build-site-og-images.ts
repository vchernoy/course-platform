import { buildSiteOgImages } from "../lib/build-site-og-images";

const manifest = buildSiteOgImages();
console.log(`[site-og] indexed ${Object.keys(manifest).length} public cover(s)`);
