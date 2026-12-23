import { buildSiteMounts } from "../lib/build-site-mounts";
import fs from "node:fs";
import path from "node:path";
import { maskEmails } from "../lib/alerts";
import { buildSiteRedirects } from "../lib/site-redirects";
import { SITE_REDIRECTS, SITE_MOUNTS } from "../lib/site-redirect-manifest";

/** A redirect, a mounted section or a language pair is left out: say so and go on (no absolute paths or emails in the log). */
function skip(site: string, why: string) {
  const line = why.split("\n")[0]!.split(`${process.cwd()}${path.sep}`).join("");
  console.error(`[site-redirects] ERROR ${site}: ${maskEmails(line)}; the build continues`);
}

const moves = buildSiteRedirects(skip);
fs.mkdirSync("generated", { recursive: true });
fs.writeFileSync(SITE_REDIRECTS, JSON.stringify(moves));
console.log(`[site-redirects] ${moves.length} page(s) moved`);
fs.writeFileSync(SITE_MOUNTS, JSON.stringify(buildSiteMounts(Date.now(), skip)));
