/**
 * `npm prebuild` step: write the asset index of every offering and site (lib/asset-index.ts) to
 * generated/asset-index.json, which production loads instead of parsing every lesson on a cold start.
 *
 * - An offering or site whose index can't be built is logged as an ERROR and left out of the file.
 *   This never stops the build (content problems never do: the same deploy makes paid enrollments go
 *   live). At runtime that item's index is built on first use, so it is served as usual if that
 *   works, and to its team only if it fails there too.
 * - If the file can't be written at all (a crash, a timeout, a disk error), strict mode fails the
 *   build, like scripts/sync-sources.ts: on Vercel (or with SOURCES_STRICT=1) the last good
 *   deployment keeps serving. Elsewhere it is an ERROR and the build goes on; the server then builds
 *   each index on first use.
 *
 * Any old file is deleted first, so a stale index is never deployed.
 * Runs with `tsx --conditions=import` (see package.json): the MDX packages are ESM-only.
 */
import fs from "node:fs";
import path from "node:path";

const TIMEOUT_MS = 5 * 60 * 1000;
// Same switch as scripts/sync-sources.ts.
const strict = process.env.VERCEL === "1" || process.env.SOURCES_STRICT === "1";

function fail(why: string): never {
  console.error(`[asset-index] ERROR the asset index was not written: ${why}`);
  if (strict) {
    console.error("[asset-index] stopping the build (strict mode, as on Vercel); the previous deployment keeps serving.");
    process.exit(1);
  }
  console.error("[asset-index] the build continues; the server builds each offering's and site's index on first use.");
  process.exit(0);
}

async function main(): Promise<void> {
  const { ASSET_INDEX_FILE, buildAllAssetIndexes } = await import("../lib/asset-index");
  const { listCollectionSlugs } = await import("../lib/content-roots");
  const { maskEmails } = await import("../lib/alerts");
  const out = path.join(process.cwd(), ASSET_INDEX_FILE);
  fs.rmSync(out, { force: true });
  const { file, errors } = buildAllAssetIndexes((collection) => listCollectionSlugs(collection));
  // No absolute paths or email addresses in the build log.
  const clean = (msg: string) => maskEmails(msg.split(`${process.cwd()}${path.sep}`).join(""));
  for (const e of errors) console.error(`[asset-index] ERROR ${clean(e)} (the server tries again on first use; if that fails too, its files go to its team only)`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(file)}\n`, "utf8");
  console.log(`[asset-index] wrote ${ASSET_INDEX_FILE}: ${Object.keys(file.items).length} offering(s) and site(s), ${file.failed.length} failed`);
}

const timer = setTimeout(() => fail(`timed out after ${TIMEOUT_MS / 1000}s`), TIMEOUT_MS);
timer.unref();
main()
  .then(() => process.exit(0))
  .catch((e: unknown) => fail(e instanceof Error ? e.message.split("\n")[0]! : String(e)));
