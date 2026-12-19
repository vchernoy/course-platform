import fs from "node:fs";
import { buildSiteRedirects } from "../lib/site-redirects";
import { SITE_REDIRECTS } from "../lib/site-redirect-manifest";

const moves = buildSiteRedirects();
fs.mkdirSync("generated", { recursive: true });
fs.writeFileSync(SITE_REDIRECTS, JSON.stringify(moves));
console.log(`[site-redirects] ${moves.length} page(s) moved`);
