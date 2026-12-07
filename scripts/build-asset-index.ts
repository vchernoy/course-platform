/**
 * `npm prebuild` step: write the asset index of every offering and site (lib/asset-index.ts) to
 * generated/asset-index.json, which production loads instead of parsing every lesson on a cold start.
 *
 * Never fails the build (the same deploy makes paid enrollments go live), but never fails quietly:
 * an offering or site whose index can't be built, or a run that can't write the file at all, is
 * logged as an ERROR, and at runtime the assets of whatever is missing from the file are served to
 * the team only (fail closed). Any old file is deleted first, so a stale index is never deployed.
 *
 * Runs with `tsx --conditions=import` (see package.json): the MDX packages are ESM-only.
 */
import fs from "node:fs";
import path from "node:path";

const TIMEOUT_MS = 5 * 60 * 1000;

function fail(why: string): never {
  console.error(`[asset-index] ERROR the asset index was not written: ${why}`);
  console.error("[asset-index] ERROR until a build writes it, files of lessons and pages are served to each offering's and site's team only.");
  process.exit(0);
}

async function main(): Promise<void> {
  const { ASSET_INDEX_FILE, buildAllAssetIndexes } = await import("../lib/asset-index");
  const { listCollectionSlugs } = await import("../lib/content-roots");
  const out = path.join(process.cwd(), ASSET_INDEX_FILE);
  fs.rmSync(out, { force: true });
  const { file, errors } = buildAllAssetIndexes((collection) => listCollectionSlugs(collection));
  const { maskEmails } = await import("../lib/alerts");
  // No absolute paths or email addresses in the build log.
  const clean = (msg: string) => maskEmails(msg.split(`${process.cwd()}${path.sep}`).join(""));
  for (const e of errors) console.error(`[asset-index] ERROR ${clean(e)} (its assets go to its team only until this is fixed)`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(file)}\n`, "utf8");
  console.log(`[asset-index] wrote ${ASSET_INDEX_FILE}: ${Object.keys(file.items).length} offering(s) and site(s), ${file.failed.length} failed`);
}

const timer = setTimeout(() => fail(`timed out after ${TIMEOUT_MS / 1000}s`), TIMEOUT_MS);
timer.unref();
main()
  .then(() => process.exit(0))
  .catch((e: unknown) => fail(e instanceof Error ? e.message.split("\n")[0]! : String(e)));
