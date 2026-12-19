import { buildSiteMounts } from "../lib/build-site-mounts";
import fs from "node:fs";
import { buildSiteRedirects } from "../lib/site-redirects";
import { SITE_REDIRECTS, SITE_MOUNTS } from "../lib/site-redirect-manifest";

const moves = buildSiteRedirects();
fs.mkdirSync("generated", { recursive: true });
fs.writeFileSync(SITE_REDIRECTS, JSON.stringify(moves));
console.log(`[site-redirects] ${moves.length} page(s) moved`);
fs.writeFileSync(SITE_MOUNTS, JSON.stringify(buildSiteMounts()));
