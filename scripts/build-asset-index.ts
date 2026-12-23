/**
 * `npm prebuild` step: write the asset index of every offering and site (lib/asset-index.ts) to
 * generated/asset-index.json, which production loads instead of parsing every lesson on a cold start.
 *
 * - An offering or site whose index can't be built is logged as an ERROR and left out of the file.
 *   This never stops the build (content problems never do: the same deploy makes paid enrollments go
 *   live). At runtime that item's index is built on first use, so it is served as usual if that
 *   works, and to its team only if it fails there too.
 * - After {@link LIMIT_MS} no further index is started: what is left is logged as an ERROR and left out
 *   the same way, so a lot of content can't hold up the deploy either.
 * - If the file can't be written at all (a crash, a disk error, modules that don't load), strict mode fails the
 *   build, like scripts/sync-sources.ts: on Vercel (or with SOURCES_STRICT=1) the last good
 *   deployment keeps serving. Elsewhere it is an ERROR and the build goes on; the server then builds
 *   each index on first use.
 *
 * Then it writes each lesson's self-tests to generated/self-test-index.json (lib/self-test-index.ts)
 * for the course overview. That file only saves time, so a failure there is an ERROR in the log and
 * never stops the build: the server then reads the lessons itself.
 *
 * Any old file is deleted first, so a stale index is never deployed.
 * Runs with `tsx --conditions=import` (see package.json): the MDX packages are ESM-only.
 */
import fs from "node:fs";
import path from "node:path";

const LIMIT_MS = 5 * 60 * 1000;
const startedAt = Date.now();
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
  const { SELF_TEST_INDEX_FILE, buildSelfTestIndex } = await import("../lib/self-test-index");
  const { listCollectionSlugs } = await import("../lib/content-roots");
  const { maskEmails } = await import("../lib/alerts");
  const out = path.join(process.cwd(), ASSET_INDEX_FILE);
  const selfTestsOut = path.join(process.cwd(), SELF_TEST_INDEX_FILE);
  fs.rmSync(out, { force: true });
  fs.rmSync(selfTestsOut, { force: true });
  const until = startedAt + LIMIT_MS;
  const { file, errors, late } = buildAllAssetIndexes((collection) => listCollectionSlugs(collection), until);
  // No absolute paths or email addresses in the build log.
  const clean = (msg: string) => maskEmails(msg.split(`${process.cwd()}${path.sep}`).join(""));
  for (const e of errors) console.error(`[asset-index] ERROR ${clean(e)} (the server tries again on first use; if that fails too, its files go to its team only)`);
  if (late.length) console.error(`[asset-index] ERROR not indexed within ${LIMIT_MS / 60000} minutes: ${late.join(", ")}; the build continues and the server builds them on first use`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(file)}\n`, "utf8");
  console.log(`[asset-index] wrote ${ASSET_INDEX_FILE}: ${Object.keys(file.items).length} offering(s) and site(s), ${file.failed.length} failed`);
  if (Date.now() >= until) {
    console.error("[self-test-index] ERROR not written: no time left (the server reads the lessons instead)");
    return;
  }
  try {
    const selfTests = buildSelfTestIndex(listCollectionSlugs("offerings"));
    fs.writeFileSync(selfTestsOut, `${JSON.stringify(selfTests)}\n`, "utf8");
    const lessons = Object.values(selfTests.offerings).flatMap((o) => Object.values(o));
    console.log(`[self-test-index] wrote ${SELF_TEST_INDEX_FILE}: ${lessons.reduce((n, l) => n + l.tests.length, 0)} self-test(s) in ${lessons.length} lesson(s)`);
  } catch (e) {
    fs.rmSync(selfTestsOut, { force: true });
    console.error(`[self-test-index] ERROR not written: ${clean(e instanceof Error ? e.message.split("\n")[0]! : String(e))} (the server reads the lessons instead)`);
  }
}

// Only loading the modules waits; the indexes are built in one go, which no timer interrupts.
const timer = setTimeout(() => fail(`its modules didn't load within ${LIMIT_MS / 1000}s`), LIMIT_MS);
timer.unref();
main()
  .then(() => process.exit(0))
  .catch((e: unknown) => fail(e instanceof Error ? e.message.split("\n")[0]! : String(e)));
