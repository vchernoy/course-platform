import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Element, Nodes } from "hast";
import { fromHtml } from "hast-util-from-html";
import { toString } from "hast-util-to-string";
import { renderActive } from "@vchernoy/remark-active";
import { readActiveDocument } from "../lib/active-document";
import { compileAnnouncementMarkdown, compileLessonMdxContent, compileLessonMdxContentForHtmlPreview } from "../lib/mdx-lesson-compile";

// Every element under a parsed HTML node, in document order (for structural assertions).
const isElement = (node: Nodes): node is Element => node.type === "element";
function descendants(node: Nodes): Element[] {
  if (!("children" in node)) return [];
  return node.children.flatMap(child => isElement(child) ? [child, ...descendants(child)] : []);
}
const hasClass = (el: Element, name: string) => Array.isArray(el.properties.className) && el.properties.className.includes(name);
// The text of every <output> showing a given expression.
const outputs = (html: string, expression: string) => descendants(fromHtml(html, { fragment: true }))
  .filter(el => el.tagName === "output" && el.properties.dataActiveValue === expression).map(el => toString(el));

describe("ActiveDocument", () => {
  it("preserves literal lesson and announcement code while resolving genuine asset links, including rendered ActiveMD", async () => {
    const code = 'sample = "[literal](../assets/example.png)"\n';
    const base = '[image](../assets/example.png)\n\n```python\n' + code + '```\n';
    const inline = '`[literal](../assets/inline.png)`';
    const options = { offeringSlug: "investing-basics-2026-05", videos: {}, resources: {} };
    for (const compile of [compileLessonMdxContent, compileLessonMdxContentForHtmlPreview, compileAnnouncementMarkdown]) {
      const nested = compile === compileAnnouncementMarkdown ? "" : '\n````active-md\n[inside](../assets/chart.png)\n\n```python\n' + code + '```\n````\n';
      const html = renderToStaticMarkup(await compile({ ...options, source: base + "\n" + inline + "\n" + nested }));
      const nodes = descendants(fromHtml(html, { fragment: true }));
      const codes = nodes.filter(el => el.tagName === "code").map(el => toString(el));
      expect(codes).toEqual(compile === compileAnnouncementMarkdown ? [code, "[literal](../assets/inline.png)"] : [code, "[literal](../assets/inline.png)", code]);
      const hrefs = nodes.filter(el => el.tagName === "a").map(el => el.properties.href);
      expect(hrefs).toContain("/api/offering-assets/investing-basics-2026-05/example.png");
      if (nested) expect(hrefs).toContain("/api/offering-assets/investing-basics-2026-05/chart.png");
    }
  });

  it("supports bounded fenced ActiveMD inside MDX while preserving components and ordinary calc examples", async () => {
    const active = '```calc\ninput x = 2\ny = x * 3\n```\n\n:edit{input=x}\n\n:value[y]\n\n$$y={{y}}$$';
    const source = '<Details title="MDX">Normal component</Details>\n\n````active-md\n' + active + '\n````\n\n```calc\nexample = 123\n```';
    for (const compile of [compileLessonMdxContent, compileLessonMdxContentForHtmlPreview]) {
      const html = renderToStaticMarkup(await compile({ offeringSlug: "investing-basics-2026-05", source, videos: {}, resources: {} }));
      expect(html).toContain("Normal component");
      expect(html).toContain('data-active-input="x"');
      expect(html).toContain('>6</output>');
      expect(html).toContain('class="katex');
      expect(html).toContain('language-calc');
      expect(html).toContain('example = 123');
    }
  });
  it("renders ActiveMD pie charts (with slice color=) and slider readout options inside lesson MDX", async () => {
    const active = '```calc\ninput sp = 60 in 0..100\nbonds = 100 - sp\n```\n\n:slider[Stocks]{input=sp step=5 output=none} :value[sp]{format=int}%\n\n:::pie[Portfolio]\n::slice[S&P 500]{value=sp}\n::slice[Bonds]{value=bonds color=3}\n:::';
    for (const compile of [compileLessonMdxContent, compileLessonMdxContentForHtmlPreview]) {
      const html = renderToStaticMarkup(await compile({ offeringSlug: "investing-basics-2026-05", source: '````active-md\n' + active + '\n````', videos: {}, resources: {} }));
      expect(html).not.toContain('role="alert"');
      expect(html).toContain('type="range"');
      // output=none: the only <output> is the author's own :value.
      expect(html.match(/<output/g)).toHaveLength(1);
      expect(html).toContain('<figcaption class="active-chart-title">Portfolio</figcaption>');
      expect(html).toContain('role="img" aria-label="Pie chart: Portfolio"');
      expect(html.match(/<path class="active-chart-slice/g)).toHaveLength(2);
      expect(html).toContain('<span class="active-chart-share">60%</span>');
      expect(html).toContain('<span class="active-chart-share">40%</span>');
      expect(html).toContain('data-active-pie-colors="1,3"');
      expect(html).toContain('<path class="active-chart-slice active-chart-c3"');
    }
  });
  it("renders ActiveMD 0.22.0 records from functions, with and == inside lesson MDX", async () => {
    const active = [
      '```calc',
      'input rate = 5 in 0..20',
      'fn year(prev) { prev with { balance: prev.balance * (1 + rate / 100), paid: prev.paid } }',
      'y0 = { balance: 10000, paid: 10000 }',
      'y2 = year(year(y0))',
      'same = year(y0) == year(y0)',
      '```',
      '',
      ':slider[Rate]{input=rate step=1} :value[y2.balance]{format=fixed:0} of :value[y2.paid]{format=int}',
      '',
      ':::when[same]',
      'Equal records.',
      ':::',
      '',
      '$$B_2 = {{y2.balance | fixed:0}}$$',
    ].join('\n');
    for (const compile of [compileLessonMdxContent, compileLessonMdxContentForHtmlPreview]) {
      const html = renderToStaticMarkup(await compile({ offeringSlug: "investing-basics-2026-05", source: '````active-md\n' + active + '\n````', videos: {}, resources: {} }));
      expect(html).not.toContain('role="alert"');
      expect(html).toContain('data-active-value="y2.balance"');
      expect(html).toContain('>11,025</output>');
      expect(html).toContain('>10,000</output>');
      expect(html).toContain('Equal records.');
      expect(html).toContain('class="katex');
    }
  });
  it("renders ActiveMD 0.23.0 arrays, if-then-else, destructuring and expression function bodies inside lesson MDX", async () => {
    const active = [
      '```calc',
      'input rate = 5 in 0..20',
      'fn grow(x) x * (1 + rate / 100)',
      'prices = [12, 30, 7.5]',
      'total = sum(prices)',
      'big = len(for p in prices if p > 10 then p)',
      '{ balance, paid } = { balance: grow(1000), paid: 1000 }',
      'over = if total > 40',
      '  then 1',
      '  else 0',
      '```',
      '',
      ':slider[Rate]{input=rate step=1} :value[total] :value[big] :value[balance]{format=fixed:0} of :value[paid]{format=int}',
      '',
      ':::when[over]',
      'Over forty.',
      ':::',
      '',
      '$$\\bar p = {{mean(prices) | fixed:1}}$$',
    ].join('\n');
    // The fixture uses the current syntax: no "older form" warnings (lesson pages don't show them).
    expect(renderActive(active, { locale: "en-US" }).messages).toEqual([]);
    for (const compile of [compileLessonMdxContent, compileLessonMdxContentForHtmlPreview]) {
      const html = renderToStaticMarkup(await compile({ offeringSlug: "investing-basics-2026-05", source: '````active-md\n' + active + '\n````', videos: {}, resources: {} }));
      expect(html).not.toContain('role="alert"');
      expect(html).toContain('>49.5</output>');
      expect(outputs(html, "big")).toEqual(["2"]);
      expect(html).toContain('>1,050</output>');
      expect(html).toContain('>1,000</output>');
      expect(html).toContain('Over forty.');
      expect(html).toContain('16.5');
    }
  });
  it("renders ActiveMD 0.23.0 arrays, a generated table and generated stacked columns inside lesson MDX", async () => {
    const active = [
      '```calc',
      'input start = 1000 in 0..100000',
      'input add = 100 in 0..10000',
      'input years = 3 in 1..30',
      'steps = for x in range(1, 4) do x * 10',
      'fn bonus(b) if b > 1000 then 50 else 0',
      'fn year(prev) { prev with { year: prev.year + 1, balance: prev.balance + add + bonus(prev.balance), paid: prev.paid + add } }',
      'y0 = { year: 0, balance: start, paid: start }',
      '```',
      '',
      ':edit[Years]{input=years} :value[sum(steps)]{format=int} :value[len(steps)]{format=int} :value[max([3, 9, 4])]{format=int}',
      '',
      ':::table[Savings by year]{from=y0 next="year(row)" until="row.year >= years" limit=31 format=int}',
      '::col[Year]{value=row.year}',
      '::col[Balance]{value=row.balance}',
      '::col[Paid in]{value=row.paid}',
      ':::',
      '',
      ':::bars[Savings by year]{direction=up from=y0 next="year(row)" until="row.year >= years" limit=31 format=int}',
      '::bar[Year {{row.year}}]',
      '::segment[Paid in]{value=row.paid color=1}',
      '::segment[Bonus]{value="row.balance - row.paid" color=3}',
      ':::',
    ].join('\n');
    for (const compile of [compileLessonMdxContent, compileLessonMdxContentForHtmlPreview]) {
      const html = renderToStaticMarkup(await compile({ offeringSlug: "investing-basics-2026-05", source: '````active-md\n' + active + '\n````', videos: {}, resources: {} }));
      expect(html).not.toContain('role="alert"');
      expect(html).not.toContain('active-error');
      // Arrays: steps = [10, 20, 30, 40].
      expect(html).toContain('data-active-value="sum(steps)" data-active-format="int" aria-live="polite">100</output>');
      expect(html).toContain('data-active-value="len(steps)" data-active-format="int" aria-live="polite">4</output>');
      expect(html).toContain('aria-live="polite">9</output>');
      // The generated table: its generator and cells reach the runtime, years 0 to 3 are rendered.
      expect(html).toContain('data-active-row-from="y0" data-active-row-next="year(row)" data-active-row-until="row.year >= years" data-active-row-limit="31"');
      expect(html).toContain('<div class="active-table-scroll" role="region" tabindex="0" aria-label="Savings by year"><table><caption class="active-chart-title">Savings by year</caption>');
      expect(html).toContain('<th scope="col" data-active-cell="row.balance">Balance</th>');
      expect(html).toContain('<tr><th scope="row">3</th><td>1,400</td><td>1,300</td></tr>');
      expect(html.match(/<th scope="row">/g)).toHaveLength(4);
      // Generated stacked columns: one column per row, two segments each.
      expect(html).toContain('class="active-chart active-bars active-bars-stacked active-bars-up"');
      expect(html).toContain('data-active-row-label="[&#x22;Year &#x22;,{&#x22;expression&#x22;:&#x22;row.year&#x22;}]"');
      expect(html).toContain('data-active-bar-values="1000,0;1100,0;1200,50;1300,100"');
      // Two segments per column for the screen-reader text; the zero bonus of years 0 and 1 draws nothing.
      expect(html.match(/<span class="active-bar-part"/g)).toHaveLength(8);
      expect(html.match(/<rect class="active-chart-bar active-chart-segment/g)).toHaveLength(6);
      expect(html).toContain('<span class="active-chart-label">Year 3<span class="active-visually-hidden">: </span></span>');
      expect(html).toContain('<span class="active-chart-share">1,400</span>');
    }
  });
  it("renders ActiveMD 0.24.0 line charts, live chart titles and the plain and compact formats inside lesson MDX", async () => {
    const active = [
      '```calc',
      'input years = 3 in 1..30',
      'input start = 1200000 in 0..10000000',
      'fn year(prev) prev with { year: prev.year + 1, balance: prev.balance * 1.05 }',
      'y0 = { year: 0, balance: start }',
      '```',
      '',
      ':edit[Years]{input=years} :value[2026 + years]{format=plain} :value[start]{format=compact}',
      '',
      ':::pie[Split after :value[years]{format=int} years]',
      '::slice[Start]{value=start}',
      '::slice[Growth]{value="start * 0.05 * years"}',
      ':::',
      '',
      ':::line[Balance by year]{from=y0 next="year(row)" until="row.year >= years" limit=31 x="2026 + row.year" xformat=plain format=compact}',
      '::series[Balance]{value=row.balance}',
      ':::',
    ].join('\n');
    for (const compile of [compileLessonMdxContent, compileLessonMdxContentForHtmlPreview]) {
      const html = renderToStaticMarkup(await compile({ offeringSlug: "investing-basics-2026-05", source: '````active-md\n' + active + '\n````', videos: {}, resources: {} }));
      expect(html).not.toContain('role="alert"');
      expect(html).not.toContain('active-error');
      // plain: a year without digit grouping; compact: a short large number.
      expect(html).toContain('data-active-value="2026 + years" data-active-format="plain" aria-live="polite">2029</output>');
      expect(html).toContain('data-active-value="start" data-active-format="compact" aria-live="polite">1.2M</output>');
      // A live value in a chart title, in the visible title and the chart's accessible name.
      expect(html).toContain('<figcaption class="active-chart-title">Split after <span class="active-value" data-active-value="years" data-active-format="int">3</span> years</figcaption>');
      expect(html).toContain('aria-label="Pie chart: Split after 3 years"');
      // The line chart, checked by structure rather than the runtime's internal attribute encodings: an SVG
      // with the series path, the "Show data" toggle, the value axis and the data table (years 2026 to 2029).
      const charts = descendants(fromHtml(html, { fragment: true })).filter(el => el.tagName === "figure" && hasClass(el, "active-line"));
      expect(charts).toHaveLength(1);
      const line = descendants(charts[0]);
      const svgs = line.filter(el => el.tagName === "svg");
      expect(svgs).toHaveLength(1);
      const paths = descendants(svgs[0]).filter(el => el.tagName === "path" && hasClass(el, "active-line-path"));
      expect(paths).toHaveLength(1);
      expect(String(paths[0].properties.d)).toMatch(/^M/);
      const toggles = line.filter(el => el.tagName === "details" && hasClass(el, "active-line-toggle"));
      expect(toggles).toHaveLength(1);
      expect(descendants(toggles[0]).filter(el => el.tagName === "summary").map(el => toString(el))).toEqual(["Show data"]);
      const axis = line.find(el => hasClass(el, "active-line-y"));
      expect(axis && axis.children.filter(isElement).map(el => toString(el))).toEqual(["1.5M", "1M", "500K", "0"]);
      const tables = line.filter(el => el.tagName === "table");
      expect(tables).toHaveLength(1);
      const table = descendants(tables[0]);
      expect(table.filter(el => el.tagName === "caption").map(el => toString(el))).toEqual(["Balance by year"]);
      const body = table.find(el => el.tagName === "tbody");
      const rows = body ? body.children.filter(isElement).map(row => row.children.filter(isElement).map(cell => [cell.tagName, toString(cell)].join(":"))) : [];
      expect(rows).toEqual([
        ["th:2026", "td:1.2M"],
        ["th:2027", "td:1.3M"],
        ["th:2028", "td:1.3M"],
        ["th:2029", "td:1.4M"],
      ]);
    }
  });
  it("renders ActiveMD 0.25.0 for bodies (no do before { or if, an else-less if skips) inside lesson MDX", async () => {
    const active = [
      '```calc',
      'input limit = 10 in 0..40',
      'prices = [12, 30, 7.5]',
      'big = for p in prices if p > limit then p',
      'taxed = for p in prices {',
      '  t = p * 1.2',
      '  if t > limit then t',
      '}',
      '```',
      '',
      ':slider[Limit]{input=limit step=1} :value[len(big)] / :value[sum(big)] / :value[len(taxed)] / :value[sum(taxed)]{format=fixed:1}',
    ].join('\n');
    for (const compile of [compileLessonMdxContent, compileLessonMdxContentForHtmlPreview]) {
      const html = renderToStaticMarkup(await compile({ offeringSlug: "investing-basics-2026-05", source: '````active-md\n' + active + '\n````', videos: {}, resources: {} }));
      expect(html).not.toContain('role="alert"');
      // Lengths too, so a skipped element can't pass as one that became 0: 12 and 30 pass; 7.5 * 1.2 = 9 doesn't.
      expect(outputs(html, "len(big)")).toEqual(["2"]);
      expect(outputs(html, "sum(big)")).toEqual(["42"]);
      expect(outputs(html, "len(taxed)")).toEqual(["2"]);
      expect(outputs(html, "sum(taxed)")).toEqual(["50.4"]);
    }
  });
  it("renders ActiveMD 0.26.0 array indexing (direct and through a lookup function) inside lesson MDX (#252)", async () => {
    const active = [
      '```calc',
      'values = [10, 20, 30]',
      'input index = 0 in 0..2',
      'picked = values[index]',
      'fn pick(i) values[i]',
      'looked = pick(index)',
      '```',
      '',
      ':slider[Index]{input=index step=1} :value[picked] / :value[looked]',
    ].join('\n');
    for (const compile of [compileLessonMdxContent, compileLessonMdxContentForHtmlPreview]) {
      const html = renderToStaticMarkup(await compile({ offeringSlug: "investing-basics-2026-05", source: '````active-md\n' + active + '\n````', videos: {}, resources: {} }));
      expect(html).not.toContain('role="alert"');
      expect(outputs(html, "picked")).toEqual(["10"]);
      expect(outputs(html, "looked")).toEqual(["10"]);
    }
  });
  it("renders an ActiveMD 0.30.0 table from computed rows inside lesson MDX", async () => {
    const active = [
      '```calc',
      'input stop = 2 in 0..10',
      'fn month(s) { n: s.n + 1, bal: s.bal - 100 }',
      'start = { n: 0, bal: 1000 }',
      'path = scan s = start for i in range(1, 5) do month(s)',
      '```',
      '',
      ':::table[Months]{from=start rows=path until="row.n >= stop" limit=10 format=int}',
      '::col[Month]{value=row.n}',
      '::col[Balance]{value=row.bal}',
      ':::',
    ].join('\n');
    for (const compile of [compileLessonMdxContent, compileLessonMdxContentForHtmlPreview]) {
      const html = renderToStaticMarkup(await compile({ offeringSlug: "investing-basics-2026-05", source: '````active-md\n' + active + '\n````', videos: {}, resources: {} }));
      expect(html).not.toContain('role="alert"');
      expect(html).toContain('data-active-row-rows="path"');
      const body = html.slice(html.indexOf("<tbody>"), html.indexOf("</tbody>"));
      expect(body.match(/<tr>/g)).toHaveLength(3);
      expect(body).toContain(">800<");
    }
  });

  it("renders ActiveMD 0.29.0 record-state fold and scan inside lesson MDX", async () => {
    const active = [
      '```calc',
      'input rate = 12 in 0..24',
      'fn month(s) { bal: s.bal * (1 + rate / 1200) - 100, paid: s.paid + 100 }',
      'start = { bal: 1000, paid: 0 }',
      'last = fold s = start for i in range(1, 3) do month(s)',
      'path = scan s = start for i in range(1, 3) do month(s)',
      '```',
      '',
      ':slider[Rate]{input=rate step=1} :value[last.bal]{format=fixed:0} / :value[last.paid] / :value[path[0].bal] / :value[len(path)]',
    ].join('\n');
    for (const compile of [compileLessonMdxContent, compileLessonMdxContentForHtmlPreview]) {
      const html = renderToStaticMarkup(await compile({ offeringSlug: "investing-basics-2026-05", source: '````active-md\n' + active + '\n````', videos: {}, resources: {} }));
      expect(html).not.toContain('role="alert"');
      expect(outputs(html, "last.bal")).toEqual(["727"]);
      expect(outputs(html, "last.paid")).toEqual(["300"]);
      expect(outputs(html, "path[0].bal")).toEqual(["910"]);
      expect(outputs(html, "len(path)")).toEqual(["3"]);
    }
  });

  it("renders ActiveMD 0.28.0 arrays of records inside lesson MDX", async () => {
    const active = [
      '```calc',
      'input gb = 8 in 0..40',
      'plans = [{ fee: 10, included: 2, extra: 4 }, { fee: 20, included: 10, extra: 2 }]',
      'bills = for p in plans do p.fee + max(gb - p.included, 0) * p.extra',
      'cheapest = min(bills)',
      'same = bills == [34, 20]',
      '```',
      '',
      ':slider[GB]{input=gb step=1} :value[plans[1].included] / :value[cheapest] / :value[same]',
    ].join('\n');
    for (const compile of [compileLessonMdxContent, compileLessonMdxContentForHtmlPreview]) {
      const html = renderToStaticMarkup(await compile({ offeringSlug: "investing-basics-2026-05", source: '````active-md\n' + active + '\n````', videos: {}, resources: {} }));
      expect(html).not.toContain('role="alert"');
      expect(outputs(html, "plans[1].included")).toEqual(["10"]);
      expect(outputs(html, "cheapest")).toEqual(["20"]);
      expect(outputs(html, "same")).toEqual(["1"]);
    }
  });

  it("renders ActiveMD 0.27.0 fold, scan and membership inside lesson MDX (#255)", async () => {
    const active = [
      '```calc',
      'input n = 3 in 1..10',
      'xs = range(1, n)',
      'total = fold s = 0 for x in xs do s + x',
      'steps = scan s = 0 for x in xs do s + x',
      'last_step = steps[len(steps) - 1]',
      'has_two = 2 in xs',
      '```',
      '',
      ':slider[N]{input=n step=1} :value[total] / :value[last_step] / :value[has_two]',
    ].join('\n');
    for (const compile of [compileLessonMdxContent, compileLessonMdxContentForHtmlPreview]) {
      const html = renderToStaticMarkup(await compile({ offeringSlug: "investing-basics-2026-05", source: '````active-md\n' + active + '\n````', videos: {}, resources: {} }));
      expect(html).not.toContain('role="alert"');
      expect(outputs(html, "total")).toEqual(["6"]);
      expect(outputs(html, "last_step")).toEqual(["6"]);
    }
  });
  it("sanitizes inline source and reports failures without enabling MDX JavaScript", async () => {
    const compile = async (body: string) => renderToStaticMarkup(await compileLessonMdxContentForHtmlPreview({
      offeringSlug: "investing-basics-2026-05", source: '````active-md\n' + body + '\n````', videos: {}, resources: {},
    }));
    const html = await compile('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\nHello');
    expect(html).toContain('Hello'); expect(html).not.toContain('<script'); expect(html).not.toContain('<img');
    expect(await compile('```calc\ny = missing\n```\n\n:value[y]')).toContain('role="alert"');
    expect(await compile('x'.repeat(128 * 1024 + 1))).toContain('at most 128 KiB');
    // A source over the old 64 KiB cap still renders.
    expect(await compile('word '.repeat(14000))).not.toContain('role="alert"');
    const outside = renderToStaticMarkup(await compileLessonMdxContentForHtmlPreview({offeringSlug:"investing-basics-2026-05",source:'{1 + 2}',videos:{},resources:{}}));
    expect(outside).not.toContain('>3<');
  });
  it("bounds reads to regular Markdown assets and rejects traversal, URLs, symlinks and oversized files", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "active-source-"));
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(root);
    try {
      const assets = path.join(root, "content/offerings/demo/assets");
      fs.mkdirSync(path.dirname(assets), { recursive: true });
      fs.writeFileSync(path.join(path.dirname(assets), "offering.yaml"), "title: Demo\n"); fs.mkdirSync(assets, { recursive: true });
      fs.writeFileSync(path.join(assets, "ok.md"), "safe");
      fs.writeFileSync(path.join(root, "private.md"), "private");
      fs.symlinkSync(path.join(root, "private.md"), path.join(assets, "link.md"));
      fs.writeFileSync(path.join(assets, "huge.md"), "x".repeat(128 * 1024 + 1));
      expect(readActiveDocument("demo", "../assets/ok.md")).toBe("safe");
      for (const source of ["https://example.com/a.md", "/etc/passwd.md", "../assets/../../private.md", "../assets/link.md", "../assets/huge.md", "../assets/missing.md", "../assets/ok.mdx", "../assets/%2e%2e/private.md"]) {
        expect(() => readActiveDocument("demo", source)).toThrow();
      }
      expect(() => readActiveDocument("../demo", "../assets/ok.md")).toThrow();
    } finally { cwd.mockRestore(); fs.rmSync(root, { recursive: true, force: true }); }
  });
  it("resolves registered external offerings without falling back to unconfigured local content", () => {
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "active-external-"));
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(project);
    const write = (file: string, value: string) => {
      fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, value);
    };
    try {
      write(path.join(project, "config/sources.yaml"), "customers:\n  - id: demo\n    sources:\n      - dir: remote\n");
      write(path.join(project, "remote/content/offerings/external/offering.yaml"), "title: External\n");
      write(path.join(project, "remote/content/offerings/external/assets/calc.md"), "External calculator");
      expect(readActiveDocument("external", "../assets/calc.md")).toBe("External calculator");
      write(path.join(project, "content/offerings/hidden/offering.yaml"), "title: Hidden\n");
      write(path.join(project, "content/offerings/hidden/assets/calc.md"), "Not registered");
      expect(() => readActiveDocument("hidden", "../assets/calc.md")).toThrow("not registered");
      fs.symlinkSync(path.join(project, "content/offerings/hidden/assets/calc.md"), path.join(project, "remote/content/offerings/external/assets/leak.md"));
      expect(() => readActiveDocument("external", "../assets/leak.md")).toThrow();
    } finally { cwd.mockRestore(); fs.rmSync(project, { recursive: true, force: true }); }
  });
  it("compiles literal source attributes under blockJS and renders identical sanitized defaults in preview", async () => {
    const params = { offeringSlug: "investing-basics-2026-05", source: '<ActiveDocument source="../assets/compound-interest.md" />', videos: {}, resources: {} };
    const lesson = renderToStaticMarkup(await compileLessonMdxContent(params));
    const preview = renderToStaticMarkup(await compileLessonMdxContentForHtmlPreview(params));
    for (const html of [lesson, preview]) {
      expect(html).toContain("Deposit (starts at 10,000.00)");
      expect(html).toContain("21,589.25");
      expect(html).toContain('class="katex');
      expect(html).not.toContain('role="alert"');
    }
    expect(preview).toContain("Interactive document preview");
    const bad = renderToStaticMarkup(await compileLessonMdxContent({ ...params, source: '<ActiveDocument source="../../config/students.yaml" />' }));
    expect(bad).toContain('role="alert"'); expect(bad).not.toContain("@example.com");
  });
});
