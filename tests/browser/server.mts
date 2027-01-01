// Test-only isolated host: no Clerk, learner routes, private config or production data.
import { STYLE_BOOT_SCRIPT } from "../../lib/styles";
import { createServer } from "node:http";
import { catalogTitle } from "../../components/mdx/CatalogCard";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile, run } from "@mdx-js/mdx";
import * as jsxRuntime from "react/jsx-runtime";
import { buildActiveRender, buildPythonHighlight } from "../../scripts/build-python-highlight.mts";
import { ACTIVE_RENDER_ASSET_PATH } from "../../lib/active-render-assets";
import { PYTHON_ASSET_PATH } from "../../lib/site-python-assets";
import { remarkPythonFences } from "../../lib/mdx-python-fences";
import { rewriteSiteAssetUrls } from "../../lib/mdx-asset-urls";
import { build } from "esbuild";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { prepareModules, type ModuleEntry } from "@vchernoy/calc";
import { renderActive } from "@vchernoy/remark-active";
import { createRequire } from "node:module";
const { readActiveDocument } = createRequire(import.meta.url)("../../lib/active-document.ts");
const { reportOnlyPolicy } = createRequire(import.meta.url)("../../lib/content-security-policy.ts");
const { VideoPlayer } = createRequire(import.meta.url)("../../components/mdx/VideoPlayer.tsx");
const { createElement } = createRequire(import.meta.url)("react");
const { renderToStaticMarkup } = createRequire(import.meta.url)("react-dom/server");
const { ActiveDocumentClient } = createRequire(import.meta.url)("../../components/mdx/ActiveDocumentClient.tsx");
const { LegacyInputsProvider } = createRequire(import.meta.url)("../../components/mdx/LegacyInputsProvider.tsx");
const { App } = createRequire(import.meta.url)("./App.tsx");
const katex = createRequire(import.meta.url)("katex");
const { ACTIVE_SAMPLES } = createRequire(import.meta.url)("../active-samples.ts");
const { parseSelfTest } = createRequire(import.meta.url)("../../lib/self-test.ts");
const { SelfTest } = createRequire(import.meta.url)("../../components/mdx/SelfTest.tsx");
const { Details } = createRequire(import.meta.url)("../../components/mdx/Details.tsx");
const longComponentAddress = "https://example.test/mortgage?amount=250000&rate=6.5&years=30&extra=100&start=2027-01";
const longChoice = JSON.stringify(parseSelfTest(`
title: Long answer
questions:
  - question: Which address?
    choices: [${JSON.stringify(longComponentAddress)}, Other]
    answer: ${JSON.stringify(longComponentAddress)}
`));
const selfTest = JSON.stringify(parseSelfTest(`
title: Check yourself
questions:
  - question: What does compounding mean?
    choices: [Returns earn further returns, Only the principal grows]
    answer: Returns earn further returns
    explanation: Reinvested returns grow too.
  - question: Which accounts are tax-advantaged?
    choices: [Roth IRA, Taxable brokerage, HSA]
    answer: [Roth IRA, HSA]
  - question: Bonds never lose value.
    answer: false
  - question: $1,000 at 10% for 2 years grows to?
    answer: 1210
    tolerance: 0.5
    unit: dollars
`));
const sample = readActiveDocument("investing-basics-2026-05", "../assets/compound-interest.md");
const html = renderActive(sample, { locale: "en-US" }).html;
const updated = renderActive(sample.replace("starting_deposit = 10000", "starting_deposit = 6000")
  .replace("final = principal", "final = 2 * principal"), { locale: "en-US" }).html;
// The platform's own one-line document and readiness-shell rules, for layout checks.
const activeCss = readFileSync("app/globals.css", "utf8").split("\n").filter(line => line.startsWith(".active-document") || line.startsWith("fieldset[data-active-shell]")).join("\n");
const formattedInputs = renderActive("```calc\ninput amount = 10000\ninput years = 30\n```\n\n- Amount :edit[Amount]{input=amount format=int}\n- Years :edit[Years]{input=years}\n", { locale: "en-US" }).html;
const wideRow = (age: number) => `| ${age} | $10,000 | 1 | 1 | $10,450 | $227,996 | $275,935 | $207,875 | $41,024 |`;
const wideTable = renderActive(["| age | income | dependent | 8615 | standard deduction | balance before conversion | Roth Conversion | taxable | tax |", "|" + "---|".repeat(9), ...[18, 19, 23].map(wideRow)].join("\n"), { locale: "en-US" }).html;
// ActiveMD 0.23.0: an array, a generated table and generated stacked columns (a generic savings
// sample), plus a 0.24.0 line chart and a 0.25.0 for body, styled with the platform's `.active-document` rules and then the
// runtime's stylesheet, in the order app/layout.tsx imports them.
const generatedRows = renderActive([
  "```calc",
  "input start = 1000 in 0..100000",
  "input add = 100 in 0..10000",
  "input years = 3 in 1..30",
  "steps = [10, 20, 30, 40]",
  // ActiveMD 0.25.0: a for body without `do`; its else-less if skips the steps it doesn't keep.
  "large = for s in steps {",
  "  t = s * years",
  "  if t > 60 then t",
  "}",
  "fn year(prev) { prev with { year: prev.year + 1, balance: prev.balance + add, paid: prev.paid + add } }",
  "y0 = { year: 0, balance: start, paid: start }",
  "```",
  "",
  ":edit[Years]{input=years format=int} Steps :value[sum(steps)]{format=int} Large :value[len(large)]{format=int} / :value[sum(large)]{format=int}",
  "",
  ":::table[Savings by year]{from=y0 next=\"year(row)\" until=\"row.year >= years\" limit=31 format=int}",
  "::col[Year]{value=row.year}",
  "::col[Balance]{value=row.balance}",
  "::col[Paid in]{value=row.paid}",
  ":::",
  "",
  ":::bars[Savings by year]{direction=up from=y0 next=\"year(row)\" until=\"row.year >= years\" limit=31 format=int}",
  "::bar[Year {{row.year}}]",
  "::segment[Start]{value=start color=1}",
  "::segment[Added]{value=\"row.paid - start\" color=3}",
  ":::",
  "",
  // ActiveMD 0.24.0: a generated line chart with a live value in its title (#244).
  ":::line[Savings after :value[years]{format=int} years]{from=y0 next=\"year(row)\" until=\"row.year >= years\" limit=31 x=\"2026 + row.year\" xformat=plain format=int}",
  "::series[Balance]{value=row.balance}",
  "::series[Paid in]{value=row.paid}",
  ":::",
].join("\n"), { locale: "en-US" }).html;
// ActiveMD 0.26.0 (#252): array indexing, directly and through a lookup function, follows an input.
const arrayIndex = renderActive([
  "```calc",
  "values = [10, 20, 30]",
  "input index = 0 in 0..2",
  "picked = values[index]",
  "fn pick(i) values[i]",
  "looked = pick(index)",
  "```",
  "",
  ":edit[Index]{input=index format=int} Picked :value[picked]{format=int} Looked up :value[looked]{format=int}",
].join("\n"), { locale: "en-US" }).html;
// ActiveMD 0.28.0: an array of records, read by index and by a for loop, follows an input.
const recordArrays = renderActive([
  "```calc",
  "input gb = 8 in 0..40",
  "plans = [{ fee: 10, included: 2, extra: 4 }, { fee: 20, included: 10, extra: 2 }, { fee: 45, included: 40, extra: 0 }]",
  "bills = for p in plans do p.fee + max(gb - p.included, 0) * p.extra",
  "cheapest = min(bills)",
  "same = bills == [34, 20, 45]",
  "```",
  "",
  ":edit[GB]{input=gb format=int} Included :value[plans[1].included]{format=int} Cheapest :value[cheapest]{format=int} Same :value[same]{format=int}",
].join("\n"), { locale: "en-US" }).html;
// ActiveMD 0.30.0: a table from computed rows (rows=) follows an input.
const tableRows = renderActive([
  "```calc",
  "input stop = 2 in 0..10",
  "fn month(s) { n: s.n + 1, bal: s.bal - 100 }",
  "start = { n: 0, bal: 1000 }",
  "path = scan s = start for i in range(1, 5) do month(s)",
  "```",
  "",
  ":edit[Stop]{input=stop format=int}",
  "",
  ":::table[Months]{from=start rows=path until=\"row.n >= stop\" limit=10 format=int}",
  "::col[Month]{value=row.n}",
  "::col[Balance]{value=row.bal}",
  ":::",
].join("\n"), { locale: "en-US" }).html;
// ActiveMD 0.29.0: fold and scan with a record state follow an input.
const recordLoops = renderActive([
  "```calc",
  "input rate = 0 in 0..24",
  "fn month(s) { bal: s.bal * (1 + rate / 1200) - 100, paid: s.paid + 100 }",
  "start = { bal: 1000, paid: 0 }",
  "last = fold s = start for i in range(1, 3) do month(s)",
  "path = scan s = start for i in range(1, 3) do month(s)",
  "```",
  "",
  ":edit[Rate]{input=rate format=int} Left :value[last.bal]{format=fixed:0} Paid :value[last.paid]{format=int} First :value[path[0].bal]{format=fixed:0}",
].join("\n"), { locale: "en-US" }).html;
// ActiveMD 0.27.0 (#255): fold and scan over an input-sized array follow the input.
const foldScan = renderActive([
  "```calc",
  "input n = 3 in 1..10",
  "xs = range(1, n)",
  "total = fold s = 0 for x in xs do s + x",
  "steps = scan s = 0 for x in xs do s + x",
  "last_step = steps[len(steps) - 1]",
  "```",
  "",
  ":edit[N]{input=n format=int} Total :value[total]{format=int} Last step :value[last_step]{format=int}",
].join("\n"), { locale: "en-US" }).html;
const controlCss = [
  "node_modules/@vchernoy/active-runtime/style.css",
  "node_modules/@vchernoy/active-runtime/styles.css",
  "app/styles.css",
].map(path => readFileSync(path, "utf8")).join("\n");
const generatedCss = activeCss + "\n" + controlCss;
// For the editor's preview of blocks with data="market" and shared="tax" (live-preview.pw.ts). The
// real one, with its access checks and files, is in tests/admin-preview-active.spec.ts.
const LIVE_MODULES: Record<string, ModuleEntry[]> = {
  "data market": [{ kind: "value", name: "market", value: { price: 17 } }],
  "shared tax": [{ kind: "value", name: "rates", value: { amount: 5 } }, { kind: "calc", name: "rules", source: "import rates\nfn cost(n) n * rates.amount\nexport {cost}" }],
};
function liveBlock({ source, selection: { kind, name } }: { source: string; selection: { kind: string; name: string } }) {
  const modules = prepareModules(LIVE_MODULES[`${kind} ${name}`] ?? []);
  if (!modules.ok || !LIVE_MODULES[`${kind} ${name}`]) return { ok: false, error: `Cannot load ${name}.`, messages: [] };
  const { html, messages } = renderActive(source, { locale: "en-US", modules });
  return messages.some((m) => m.severity === "error") ? { ok: false, error: "ActiveDocument: a mistake", messages } : { ok: true, html, messages };
}
async function start() {
const bundle = await build({ entryPoints: ["tests/browser/entry.tsx"], bundle: true, write: false, format: "esm", jsx: "automatic", define: { "process.env.NODE_ENV": '"development"' } });
const numericChecks = renderActive([
  "```calc", "input wrap = 0", "input ship = 1", "```", "",
  ":checkbox[Gift wrap]{input=wrap}", "",
  ":::checkboxes[Delivery]", "::checkbox[Ship to my address]{input=ship}", ":::",
].join("\n"), { locale: "en-US" }).html;
const recordFixture = renderActive([
  "```calc", "input p = {x: 1, point: {y: 2}}", "```", "",
  '::button[Move]{apply="{p: {x: 4, point: {y: 8}}}"}', "",
  "Total :value[p.x + p.point.y]{format=int}",
].join("\n"), { locale: "en-US" }).html;
const textFixture = renderActive([
  "```calc", 'input fund = "VOO" in ["VOO", "SPY"]',
  'input lots = [] in array[..3] of {label:string, qty:1..}',
  'symbol = "SPY"', 'name = "Фонд 😀"', "```", "",
  '::button[Add]{apply="{fund: symbol, lots: [{label:name, qty:2}, {label:name, qty:3}]}"}', "",
  ":value[fund] :value[len(lots)]", "",
  ":::table[Lots]{rows=lots limit=3}", "::col[Name]{value=row.label}", "::col[Units]{value=row.qty}", ":::",
].join("\n"), { locale: "en-US" }).html;
const listBoxes = renderActive([
  "```calc", "input extras = [10]", "input qty = 1", "input fee = 2", "```", "",
  ":::select[Extras]{input=extras multiple size=2}", "::option[Delivery]{value=10}", "::option[Insurance]{value=20}", ":::", "",
  ":::select[Quantity]{input=qty size=2}", "::option[One]{value=1}", "::option[Two]{value=2}", ":::", "",
  '::button[Swap]{apply="{qty: fee, fee: qty}"}', "",
  "Total :value[sum(extras) + qty * 100 + fee]{format=int}",
].join("\n"), { locale: "en-US" }).html;
const checkboxFixture = (extra?: "qty" | "wrap") => renderActive([
  "```calc", "input extras = [10]", ...(extra ? [extra === "qty" ? "input qty = 2" : "input wrap = 0"] : []), "```", "",
  ...(extra === "wrap" ? [":checkbox[Gift wrap]{input=wrap}", ""] : []),
  ":::checkbox[Extras]{input=extras}", "::option[Delivery]{value=10}", "::option[Insurance]{value=20}", ":::",
  ...(extra === "qty" ? ["", ":edit[Quantity]{input=qty}"] : []),
].join("\n"), { locale: "en-US" }).html;
// Only a whole document made of a single fieldset can have its session-wide Reset inside.
const groupedInputs = (extra: "none" | "group" | "outside") => renderActive([
  "```calc", "input principal = 10000 in 0..100000", "input rate = 8 in 0..100",
  "input years = 10 in 1..100", "final = principal * (1 + rate / 100) ^ years", "```", "",
  ":::controls[Calculator]", "::edit[Principal]{input=principal}", "::edit[Rate]{input=rate}",
  ...(extra === "none" ? ["::edit[Years]{input=years}"] : []), "",
  "Total: :value[final]{format=int}", ":::", "",
  ...(extra === "group" ? [":::controls[Other]", "::edit[Years]{input=years}", ":::"] :
    extra === "outside" ? [":edit[Years]{input=years}"] : []),
].join("\n"), { locale: "en-US" }).html;
const persistBundle = await build({ entryPoints: ["tests/browser/persist-entry.tsx"], bundle: true, write: false, format: "esm", jsx: "automatic", define: { "process.env.NODE_ENV": '"development"' } });
// The admin editor with its server actions throwing; esbuild swaps the action modules for stubs.
const stub = { name: "editor-failure-stubs", setup(b: import("esbuild").PluginBuild) {
  b.onResolve({ filter: /^(@\/lib\/(admin-preview-(site|lesson)-action|draft-(site|lesson)-actions)|next\/navigation)$/ }, () => ({ path: new URL("./editor-failure-stubs.ts", import.meta.url).pathname }));
} };
const editorBundle = await build({ entryPoints: ["tests/browser/editor-entry.tsx"], bundle: true, write: false, format: "esm", jsx: "automatic", plugins: [stub], define: { "process.env.NODE_ENV": '"development"' } });
// The editor's own renderer (live-preview.pw.ts): the same samples, drawn here on the server.
const parityBundle = await build({ entryPoints: ["tests/browser/live-parity-entry.ts"], bundle: true, write: false, format: "esm" });
const paritySamples = JSON.stringify(Object.entries(ACTIVE_SAMPLES as Record<string, string>).map(([name, source]) => {
  const { html, messages } = renderActive(source, { locale: "en-US" });
  return { name, source, html, messages };
}));
// The site's real stylesheet, in the order app/layout.tsx imports it, for the editor's own layout.
const siteCss = (await postcss([tailwind()]).process(readFileSync("app/globals.css", "utf8"), { from: "app/globals.css" })).css
  + "\n" + controlCss;
// Standalone toggles have no browser-independent space between the native input and its text.
// Use the full site stylesheet (including Tailwind preflight), not just ActiveMD's CSS.
const toggleSpacing = renderActive([
  "```calc", "input inline = 0", "input compact = 0", "input grouped = 0",
  "input selections = [1]", "input choice = 1", "```", "",
  ":checkbox[Inline preference]{input=inline}", "",
  ":::controls[Compact controls]", "::checkbox[Длинная подпись для флажка, которая переносится на следующую строку]{input=compact}", ":::", "",
  ":::checkboxes[Grouped preferences]", "::checkbox[Grouped preference]{input=grouped}", ":::", "",
  ":::checkbox[Array choices]{input=selections}", "::option[First array choice]{value=1}", "::option[Second array choice]{value=2}", ":::", "",
  ":::radio[Radio choices]{input=choice}", "::option[First radio choice]{value=1}", "::option[Second radio choice]{value=2}", ":::",
].join("\n"), { locale: "en-US" });
if (toggleSpacing.messages.length) throw new Error(JSON.stringify(toggleSpacing.messages));
// Test the calculator grid with the real ESM renderer and compiled site CSS.
function catalogCard(title: string, label: string) {
  const source = [
    "```calc", "input amount = 400000 in 0..1000000", "input rate = 6 in 0..20",
    "total = amount * 1.1", "growth = total - amount", "```", "",
    "::::controls[" + title + "]", '::edit[' + label + ']{input=amount prefix="$" format=int}',
    "::slider[Annual interest rate (%)]{input=rate step=0.1}", "",
    "Total: :value[total]{format=int}", "",
    ":::pie[Contributions and growth]{labels=both share=percent:0 format=int}",
    "::slice[Contributions]{value=amount}", "::slice[Investment growth]{value=growth}", ":::", "",
    "Assumes a fixed return.", "", "[Full calculation](/s/demo/article)", "::::",
  ].join("\n");
  const rendered = renderActive(source, { locale: "en-US" });
  if (rendered.messages.length) throw new Error(JSON.stringify(rendered.messages));
  return rendered.html;
}

const catalogPayload = ["Compound interest", "Ежемесячный платёж по ипотеке", "Fund fees", "RMD"].map((title, i) =>
    catalogCard(title, i === 1 ? "Остаток на 31 декабря прошлого года" : "Starting amount"));
const catalogCards = catalogPayload.map(html => '<section data-active-document-block="" aria-label="Interactive document"><details class="catalog-card"><summary>'
  + catalogTitle(html) + '</summary><div class="active-document">' + html + "</div></details></section>");
const catalogBundle = await build({ entryPoints: ["tests/browser/catalog-entry.tsx"], bundle: true, write: false, format: "esm", jsx: "automatic" });
const catalogArticle = '<article class="lesson-mdx"><h1>Financial calculators</h1><p>Try these compact calculators.</p>'
    + '<div data-calculator-catalog="" hidden></div><h2>Finance</h2>' + catalogCards.slice(0, 3).join("")
    + "<h2>Retirement</h2>" + catalogCards[3] + "<p>Educational estimates only.</p></article>";

const generatedBundle = await build({ entryPoints: ["tests/browser/generated-entry.tsx"], bundle: true, write: false, format: "esm", jsx: "automatic", define: { "process.env.NODE_ENV": '"development"' } });
const selfTestBundle = await build({ entryPoints: ["tests/browser/self-test-entry.tsx"], bundle: true, write: false, format: "esm", jsx: "automatic", define: { "process.env.NODE_ENV": '"development"' } });
// The admin's Students table (#167) with sample rows.
// Its row actions are server actions: stubs that record the form fields instead.
const actionStubs = { name: "students-action-stubs", setup(b: import("esbuild").PluginBuild) {
  b.onResolve({ filter: /^@\/lib\/(access|credit|discount-code|household)-actions$/ }, () => ({ path: new URL("./students-action-stubs.ts", import.meta.url).pathname }));
} };
const studentsBundle = await build({ entryPoints: ["tests/browser/students-entry.tsx"], bundle: true, write: false, format: "esm", jsx: "automatic", plugins: [actionStubs], define: { "process.env.NODE_ENV": '"development"' } });
// The admin's forms and buttons for creating, hiding and deleting pages and for a course's outline, with the server's answers in the test's hands.
const structureStubs = { name: "structure-action-stubs", setup(b: import("esbuild").PluginBuild) {
  b.onResolve({ filter: /^(@\/lib\/admin-(site-page|outline)-actions|next\/navigation)$/ }, () => ({ path: new URL("./structure-action-stubs.ts", import.meta.url).pathname }));
} };
const structureBundle = await build({ entryPoints: ["tests/browser/structure-entry.tsx"], bundle: true, write: false, format: "esm", jsx: "automatic", plugins: [structureStubs], define: { "process.env.NODE_ENV": '"development"' } });
// A lesson's renewing Bunny player against a fake player.js iframe (fake-bunny-player.html); the
// renewal request (POST /api/video-link) is a stub that records requests and hands out new links.
const videoLinkStubs = { name: "video-link-stubs", setup(b: import("esbuild").PluginBuild) {
  b.onResolve({ filter: /^@\/lib\/video-link-client$/ }, () => ({ path: new URL("./video-link-client-stub.ts", import.meta.url).pathname }));
} };
const videoBundle = await build({ entryPoints: ["tests/browser/video-entry.tsx"], bundle: true, write: false, format: "esm", jsx: "automatic", plugins: [videoLinkStubs], define: { "process.env.NODE_ENV": '"development"' } });
// Uploading a recording (recording-upload.pw.ts), with Bunny's upload host replaced by this server's,
// so that no browser needs CORS answers for the requests the test takes over.
const recordingBundle = await build({ entryPoints: ["tests/browser/recording-entry.tsx"], bundle: true, write: false, format: "esm", jsx: "automatic", define: { "process.env.NODE_ENV": '"development"' } });
const recordingScript = recordingBundle.outputFiles[0].text.replaceAll("https://video.bunnycdn.com/tusupload", "http://127.0.0.1:4317/fake-tus");
// For the policy test (csp.pw.ts): a formula, and the real iframe of each video provider.
const embeds = [
  { provider: "youtube", videoId: "dQw4w9WgXcQ" },
  { provider: "vimeo", videoId: "123456789" },
  { provider: "cloudflare", playbackId: "a".repeat(32) },
  { provider: "bunny", libraryId: "12345", videoId: "00000000-0000-4000-8000-000000000001" },
].map(video => renderToStaticMarkup(createElement(VideoPlayer, video))).join("");
const formula = katex.renderToString("\\sum_{i=1}^{n} \\frac{C}{(1+r)^i}", { displayMode: true });
const fakePlayer = readFileSync(new URL("./fake-bunny-player.html", import.meta.url), "utf8");
// Synthetic approved reader/preview only; no real site configuration is enabled here.
const pythonDirectory = mkdtempSync(join(tmpdir(), "ap-python-highlight-"));
process.on("exit", () => rmSync(pythonDirectory, { recursive: true, force: true }));
await buildPythonHighlight(pythonDirectory);
await buildActiveRender(pythonDirectory);
const pythonBundle = await build({ entryPoints: ["tests/browser/python-highlight-entry.tsx"], bundle: true,
  write: false, format: "esm", splitting: true, outdir: join(pythonDirectory, "js"), jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' } });
const pythonFiles = new Map(pythonBundle.outputFiles.map(f => ["/python-fixture-js/" + f.path.split("/").pop(), f.text]));
const { PythonHighlightApp } = createRequire(import.meta.url)("./python-highlight-app.tsx");
const pythonSource = '```python\ndef greet(name):\n    # <script>alert(1)</script> {{x}} 😀\n    # [literal](../assets/example.png)\n    return name\n```\n\n```py\nprint(2)\n```\n\n[asset](../assets/example.png)';
async function pythonMdx(marked: boolean, source: string) {
  const compiled = await compile(rewriteSiteAssetUrls(source, "example-site"), { outputFormat: "function-body", remarkPlugins: marked ? [() => remarkPythonFences()] : [] });
  const { default: Content } = await run(compiled, jsxRuntime);
  return renderToStaticMarkup(createElement(Content));
}
const pythonHtml = await pythonMdx(true, pythonSource);
const plainPythonHtml = await pythonMdx(false, pythonSource);
const nextPythonHtml = await pythonMdx(true, '```python\ndef next_page():\n    return 7\n```');
const spacedPython = (count: number) => Array.from({ length: count }, (_, i) => [
  "## Example " + i, '```python\ndef example_' + i + '():\n    return ' + i + '\n```',
  ...Array.from({ length: 4 }, () => "A paragraph separates this example from the next one."),
].join("\n\n")).join("\n\n") + "\n\n```python active\nprint(99)\n```\n\n```python\n" + "x".repeat(193) + "\n```";
const pythonChapters = new Map(await Promise.all([4, 11, 140].map(async count => [count, {
  marked: await pythonMdx(true, spacedPython(count)), plain: await pythonMdx(false, spacedPython(count)),
}] as const)));
const themeBundle = await build({ entryPoints: ["tests/browser/theme-entry.tsx"], bundle: true, write: false, format: "esm", jsx: "automatic" });
createServer((req, res) => {
  if (req.url === "/theme.js") { res.setHeader("Content-Type", "text/javascript"); res.end(themeBundle.outputFiles[0].text); return; }
  if (req.url === "/theme") {
    res.setHeader("Content-Type", "text/html");
    res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><script>${STYLE_BOOT_SCRIPT}</script><style>${siteCss}</style><div id="root"></div><script type="module" src="/theme.js"></script>`);
    return;
  }
  if (req.url && pythonFiles.has(req.url)) {
    res.setHeader("Content-Type", "text/javascript"); res.end(pythonFiles.get(req.url)); return;
  }
  for (const [name, type] of [["worker.js", "text/javascript"], ["highlight.css", "text/css"], ["notices.txt", "text/plain"]]) {
    if (req.url === `${PYTHON_ASSET_PATH}/${name}`) {
      res.setHeader("Content-Type", type); res.end(readFileSync(join(pythonDirectory, PYTHON_ASSET_PATH, name))); return;
    }
  }
  if (req.url === `${ACTIVE_RENDER_ASSET_PATH}/worker.js`) {
    res.setHeader("Content-Type", "text/javascript"); res.end(readFileSync(join(pythonDirectory, ACTIVE_RENDER_ASSET_PATH, "worker.js"))); return;
  }
  if (req.url?.startsWith("/python-highlight")) {
    const query = new URL(req.url, "http://127.0.0.1").searchParams;
    const mode = query.has("plain") ? "plain" : query.has("preview") ? "preview" : "reader";
    const chapter = pythonChapters.get(Number(query.get("chapter")));
    const html = chapter ? (mode === "plain" ? chapter.plain : chapter.marked) : (mode === "plain" ? plainPythonHtml : pythonHtml);
    const props = { html: html + (mode === "preview" ? formattedInputs : ""), nextHtml: nextPythonHtml, mode };
    const payload = JSON.stringify(props).replace(/</g, "\\u003c");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; worker-src 'self'");
    res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>' + siteCss + '</style><div id="root">' + renderToStaticMarkup(createElement(PythonHighlightApp, props)) + '</div><script type="application/json" id="python-payload">' + payload + '</script><script type="module" src="/python-fixture-js/python-highlight-entry.js"></script>');
    return;
  }
  // Some browser builds ask for a favicon; answer it so their console stays free of 404s.
  if (req.url === "/favicon.ico") { res.writeHead(204); res.end(); return; }
  // The same pages with the site's report-only policy (csp.pw.ts).
  if (req.url?.startsWith("/csp/")) {
    res.setHeader("Content-Security-Policy-Report-Only", reportOnlyPolicy({ ...process.env, NODE_ENV: "production" }));
    req.url = req.url.slice("/csp".length);
  }
  const katexFile = /^\/katex\/(katex\.min\.css|fonts\/[A-Za-z0-9_-]+\.(?:woff2|woff|ttf))$/.exec(req.url ?? "")?.[1];
  if (katexFile) {
    res.setHeader("Content-Type", katexFile.endsWith(".css") ? "text/css" : `font/${katexFile.split(".").pop()}`);
    res.end(readFileSync("node_modules/katex/dist/" + katexFile));
    return;
  }
  if (req.url === "/embeds") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/katex/katex.min.css"><main style="max-width:320px">' + formula + embeds + '</main>');
    return;
  }
  if (req.url === "/self-test.js") { res.setHeader("Content-Type", "text/javascript"); res.end(selfTestBundle.outputFiles[0].text); return; }
  if (req.url === "/selftest") {
    res.setHeader("Content-Type", "text/html");
    res.end('<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div><script type="application/json" id="selftest-payload">' + selfTest.replace(/</g, "\\u003c") + '</script><script type="module" src="/self-test.js"></script>');
    return;
  }
  if (req.url === "/persist.js") { res.setHeader("Content-Type", "text/javascript"); res.end(persistBundle.outputFiles[0].text); return; }
  if (req.url?.startsWith("/persist")) {
    const payload = req.url.startsWith("/persist-memory") ? { neighbor: formattedInputs, memory: req.url.includes("compact") ? groupedInputs("none") : formattedInputs }
      : req.url.startsWith("/persist-lesson") ? { savings: html, gift: numericChecks }
      : req.url.startsWith("/persist-share?updated") ? updated
      : req.url === "/persist-single-group" || req.url?.startsWith("/persist-share?grouped") ? groupedInputs("none")
      : req.url === "/persist-multiple-groups" ? groupedInputs("group")
      : req.url === "/persist-outside-group" ? groupedInputs("outside")
      : req.url === "/persist-numeric-checks" ? numericChecks
      : req.url === "/persist-text" ? textFixture
      : req.url === "/persist-record" ? recordFixture
      : req.url === "/persist-lists" ? listBoxes
      : req.url === "/persist-checks" ? checkboxFixture()
      : req.url === "/persist-mixed" ? checkboxFixture("qty")
      : req.url === "/persist-mixed-checks" ? checkboxFixture("wrap") : html;
    // Deliberately server-render the same two client blocks for the hydration readiness regression.
    const initial = req.url === "/persist-share?grouped&ssr" ? renderToStaticMarkup(createElement(
      LegacyInputsProvider, { share: { path: "/persist-share", language: "en", article: "d".repeat(32) } },
      ...[ ["a", "savings"], ["b", "retire"] ].map(([id, scenario]) => createElement("div", { key: id, "data-testid": id },
        createElement(ActiveDocumentClient, { scenario, revision: id!.repeat(32), html: payload, persist: true }))),
    )) : "";
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end('<!doctype html><meta name="viewport" content="width=device-width"><style>' + generatedCss + '</style><div id="root">' + initial + '</div><script type="application/json" id="payload">' + JSON.stringify(payload).replace(/</g, "\\u003c") + '</script><script type="module" src="/persist.js"></script>');
    return;
  }
  if (req.url === "/students.js") { res.setHeader("Content-Type", "text/javascript"); res.end(studentsBundle.outputFiles[0].text); return; }
  if (req.url === "/students" || req.url?.startsWith("/students?")) {
    res.setHeader("Content-Type", "text/html");
    res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><div id="root"></div><script type="module" src="/students.js"></script>');
    return;
  }
  if (req.url === "/structure.js") { res.setHeader("Content-Type", "text/javascript"); res.end(structureBundle.outputFiles[0].text); return; }
  if (req.url === "/structure") {
    res.setHeader("Content-Type", "text/html");
    res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><div id="root"></div><script type="module" src="/structure.js"></script>');
    return;
  }
  if (req.url === "/recordings.js") { res.setHeader("Content-Type", "text/javascript"); res.end(recordingScript); return; }
  if (req.url === "/recordings") {
    res.setHeader("Content-Type", "text/html");
    res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><div id="root"></div><script type="module" src="/recordings.js"></script>');
    return;
  }
  if (req.url === "/video.js") { res.setHeader("Content-Type", "text/javascript"); res.end(videoBundle.outputFiles[0].text); return; }
  if (req.url === "/video" || req.url?.startsWith("/video?")) {
    res.setHeader("Content-Type", "text/html");
    res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><div id="root"></div><script type="module" src="/video.js"></script>');
    return;
  }
  if (req.url?.startsWith("/fake-bunny/embed/")) { res.setHeader("Content-Type", "text/html"); res.end(fakePlayer); return; }
  if (req.url === "/editor.js") { res.setHeader("Content-Type", "text/javascript"); res.end(editorBundle.outputFiles[0].text); return; }
  // Draws a block with data of its own (liveBlock above), in place of app/api/admin-active-preview.
  if (req.url === "/api/admin-active-preview") {
    let body = "";
    req.on("data", (part) => { body += part; });
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(liveBlock(JSON.parse(body))));
    });
    return;
  }
  if (req.url === "/live-parity.js") { res.setHeader("Content-Type", "text/javascript"); res.end(parityBundle.outputFiles[0].text); return; }
  if (req.url === "/live-parity") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end('<!doctype html><meta charset="utf-8"><pre id="result">Loading</pre><script type="application/json" id="payload">' + paritySamples.replace(/</g, "\\u003c") + '</script><script type="module" src="/live-parity.js"></script>');
    return;
  }
  if (req.url === "/catalog-search.js") { res.setHeader("Content-Type", "text/javascript"); res.end(catalogBundle.outputFiles[0].text); return; }
  if (req.url === "/long-component-words?choice" || req.url === "/long-component-words?details") {
    const content = req.url.endsWith("?choice")
      ? createElement(SelfTest, { data: longChoice })
      : createElement(Details, { title: longComponentAddress }, "Expanded details");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>' + siteCss + '</style>'
      + '<article class="lesson-mdx" style="padding: 1rem">' + renderToStaticMarkup(content) + '</article>');
    return;
  }
  if (req.url === "/checkbox-spacing") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>' + siteCss + '</style>'
      + '<article class="lesson-mdx" style="padding: 1rem"><section data-active-document-block=""><div class="active-document">' + toggleSpacing.html + '</div></section></article>');
    return;
  }
  if (req.url === "/calculator-catalog-search" || req.url === "/calculator-catalog-search?ru") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>' + siteCss + '</style><div id="root"></div><script type="application/json" id="payload">' + JSON.stringify(catalogPayload).replace(/</g, "\\u003c") + '</script><script type="module" src="/catalog-search.js"></script>');
    return;
  }
  if (req.url === "/calculator-catalog") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end('<!doctype html><meta name="viewport" content="width=device-width"><style>' + siteCss + '</style>'
      + '<div class="site-frame"><div class="mx-auto max-w-(--site-width) px-4 sm:px-6">' + catalogArticle + "</div></div>");
    return;
  }
  if (req.url === "/editor?styled") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>' + siteCss + '</style><main style="padding:16px"><div id="root"></div></main><script type="module" src="/editor.js"></script>');
    return;
  }
  if (req.url === "/editor" || req.url?.startsWith("/editor?")) {
    res.setHeader("Content-Type", "text/html");
    res.end('<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="/editor.js"></script>');
    return;
  }
  if (req.url === "/formatted-inputs") {
    res.setHeader("Content-Type", "text/html");
    res.end('<!doctype html><meta name="viewport" content="width=device-width"><style>body{margin:0;padding:16px;font:16px sans-serif}' + generatedCss + '</style><div class="active-document">' + formattedInputs + '</div>');
    return;
  }
  if (req.url === "/wide-table") {
    res.setHeader("Content-Type", "text/html");
    res.end('<!doctype html><meta name="viewport" content="width=device-width"><style>body{margin:0;padding:16px;font:16px sans-serif}' + activeCss + '</style><main style="max-width:640px"><div class="active-document">' + wideTable + '</div></main>');
    return;
  }
  if (req.url === "/generated.js") { res.setHeader("Content-Type", "text/javascript"); res.end(generatedBundle.outputFiles[0].text); return; }
  if (req.url === "/record-arrays") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0;padding:16px;font:16px sans-serif}' + generatedCss + '</style><main style="max-width:640px"><div id="root"></div></main><script type="application/json" id="payload">' + JSON.stringify(recordArrays).replace(/</g, "\\u003c") + '</script><script type="module" src="/generated.js"></script>');
    return;
  }
  if (req.url === "/record-loops") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0;padding:16px;font:16px sans-serif}' + generatedCss + '</style><main style="max-width:640px"><div id="root"></div></main><script type="application/json" id="payload">' + JSON.stringify(recordLoops).replace(/</g, "\\u003c") + '</script><script type="module" src="/generated.js"></script>');
    return;
  }
  if (req.url === "/table-rows") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0;padding:16px;font:16px sans-serif}' + generatedCss + '</style><main style="max-width:640px"><div id="root"></div></main><script type="application/json" id="payload">' + JSON.stringify(tableRows).replace(/</g, "\\u003c") + '</script><script type="module" src="/generated.js"></script>');
    return;
  }
  if (req.url === "/fold-scan") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0;padding:16px;font:16px sans-serif}' + generatedCss + '</style><main style="max-width:640px"><div id="root"></div></main><script type="application/json" id="payload">' + JSON.stringify(foldScan).replace(/</g, "\\u003c") + '</script><script type="module" src="/generated.js"></script>');
    return;
  }
  if (req.url === "/array-index") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0;padding:16px;font:16px sans-serif}' + generatedCss + '</style><main style="max-width:640px"><div id="root"></div></main><script type="application/json" id="payload">' + JSON.stringify(arrayIndex).replace(/</g, "\\u003c") + '</script><script type="module" src="/generated.js"></script>');
    return;
  }
  if (req.url === "/generated-rows") {
    res.setHeader("Content-Type", "text/html");
    res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0;padding:16px;font:16px sans-serif}' + generatedCss + '</style><main style="max-width:640px"><div id="root"></div></main><script type="application/json" id="payload">' + JSON.stringify(generatedRows).replace(/</g, "\\u003c") + '</script><script type="module" src="/generated.js"></script>');
    return;
  }
  if (req.url === "/bundle.js") { res.setHeader("Content-Type", "text/javascript"); res.end(bundle.outputFiles[0].text); return; }
  if (req.url !== "/") { res.writeHead(404); res.end(); return; }
  res.setHeader("Content-Type", "text/html");
  res.end('<!doctype html><meta name="viewport" content="width=device-width"><div id="root">' + renderToStaticMarkup(createElement(App, { html })) + '</div><script type="application/json" id="payload">' + JSON.stringify(html).replace(/</g, "\\u003c") + '</script><script type="module" src="/bundle.js"></script>');
}).listen(4317, "127.0.0.1");

}
void start();
