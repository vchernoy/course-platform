/**
 * `npm run check:content`: load and compile every offering and site of every customer with the
 * platform's own loaders and MDX pipeline (lib/content-check.ts), and list what would break.
 *
 *   npm run check:content                  # exit 1 when there are errors (CI, content pull requests)
 *   npm run check:content -- --report-only # print problems, always exit 0 (the npm prebuild step)
 *   npm run check:content -- --customer acme
 *
 * Checks the sources present on disk: this repository's content/, plus external-content/ after
 * `npm run sync:sources`. Sources that aren't there (private repositories without a token) are skipped.
 * Runs with `tsx --conditions=import` (see package.json): the MDX packages are ESM-only.
 *
 * --report-only never fails, whatever happens (even if the check itself crashes or hangs): the
 * production build must go on, because the same deploy makes paid enrollments go live.
 */
export {};

const args = process.argv.slice(2);
const reportOnly = args.includes("--report-only");
const customers = args.flatMap((a, i) => (a === "--customer" && args[i + 1] ? [args[i + 1]!] : []));
/** A hung check must not hold up a deploy. */
const REPORT_ONLY_TIMEOUT_MS = 5 * 60 * 1000;

function log(msg: string) {
  console.log(`[content-check] ${msg}`);
}

function giveUp(why: string): never {
  console.error(`[content-check] the check itself failed: ${why}`);
  if (reportOnly) log("content was not checked; the build continues.");
  process.exit(reportOnly ? 0 : 2);
}

async function main(): Promise<number> {
  // Loaded here, so that even a module that fails to load is reported instead of failing the build.
  const { checkContent, formatProblem, summarize } = await import("../lib/content-check");
  const report = await checkContent(customers.length ? { customers } : {});
  if (report.missingSources.length) log(`not on disk, skipped: ${report.missingSources.join(", ")}`);
  for (const p of report.problems) {
    const line = `[content-check] ${p.level === "error" ? "ERROR" : "warning"} ${formatProblem(p)}`;
    if (p.level === "error") console.error(line);
    else console.warn(line);
  }
  log(`checked ${summarize(report.counts)}`);
  const total = report.problems.length;
  if (reportOnly) {
    if (total) log(`${total} problem(s); the build continues. Only people who open those pages see them; fix them in the content repository.`);
    return 0;
  }
  // A green check that checked nothing would be a false green: a folder source that isn't there
  // (wrong `path`), or no offering or site at all.
  let failed = report.counts.errors > 0;
  if (report.missingDirSources.length) {
    console.error(`[content-check] ERROR folder source(s) not found: ${report.missingDirSources.join(", ")}. Check dir:/path: in config/sources.yaml (or the workflow's path input).`);
    failed = true;
  }
  if (report.counts.offerings + report.counts.sites === 0) {
    console.error("[content-check] ERROR no offerings or sites found: expected content/offerings/<slug>/offering.yaml or content/sites/<slug>/site.yaml in the sources.");
    failed = true;
  }
  return failed ? 1 : 0;
}

if (reportOnly) {
  process.on("uncaughtException", (e) => giveUp(e instanceof Error ? e.message : String(e)));
  process.on("unhandledRejection", (e) => giveUp(e instanceof Error ? e.message : String(e)));
  setTimeout(() => giveUp(`still running after ${REPORT_ONLY_TIMEOUT_MS / 60000} minutes`), REPORT_ONLY_TIMEOUT_MS).unref();
}

main().then(
  (code) => process.exit(code),
  (e) => giveUp(e instanceof Error ? e.message : String(e))
);
