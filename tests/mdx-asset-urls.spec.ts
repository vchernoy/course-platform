import { describe, expect, it } from "vitest";
import { rewriteLessonAssetUrls, rewriteSiteAssetUrls } from "@/lib/mdx-asset-urls";

const site = (source: string) => rewriteSiteAssetUrls(source, "demo-site");
const lesson = (source: string) => rewriteLessonAssetUrls(source, "demo-course");
const announcement = (source: string) => rewriteLessonAssetUrls(source, "demo-course", "announcement");

describe("parsed Markdown asset destinations", () => {
  it("changes only actual inline assets, preserving destination escapes, query and fragment", () => {
    const source = '[link](../assets/doc.pdf?download=1#page=2) ![image](../assets/fig\\(1\\).png "title ](../assets/not-a-link)")';
    expect(site(source)).toBe(source.replace("../assets/doc.pdf", "/api/site-assets/demo-site/doc.pdf").replace("../assets/fig", "/api/site-assets/demo-site/fig"));
    expect(lesson(source)).toBe(source.replace("../assets/doc.pdf", "/api/offering-assets/demo-course/doc.pdf").replace("../assets/fig", "/api/offering-assets/demo-course/fig"));
    expect(announcement(source)).toBe(lesson(source));
  });

  it("does not alter other asset spellings, references, raw JSX attributes, escaped Markdown or plain text", () => {
    const source = [
      '\\[escaped](../assets/escaped.png) [text]\\(../assets/escaped.png)',
      '[link](<../assets/angle.png>) [link]( ../assets/space.png) [link](./assets/dot.png)',
      '![ref][image] [link](https://example.invalid/assets/absolute.png)',
      '',
      '[image]: ../assets/ref.png',
      '',
      '<a href="../assets/raw.png">raw</a>',
      '<span title="literal ](../assets/raw.png)">raw</span>',
      '',
      'literal ](../assets/text.png)',
    ].join("\n");
    expect(site(source)).toBe(source);
  });

  it("preserves ordinary fences, nested quotes/lists, inline multibackticks and unclosed fences", () => {
    const source = [
      '[prose](../assets/real.png)',
      '',
      '~~~~python',
      'print("[sample](../assets/code.png)")',
      '~~~',
      '~~~~',
      '',
      '> ````python',
      '> print("[sample](../assets/quote.png)")',
      '> ```',
      '> ````',
      '',
      '- Example:',
      '',
      '  ```',
      '  [sample](../assets/list-code.png)',
      '  ```',
      '',
      '`` ` [literal](../assets/inline.png) ` ``',
      '[label `[literal](../assets/inline-label.png)`](../assets/label.pdf)',
      '',
      '```python',
      'print("[sample](../assets/open.png)")',
    ].join("\n");
    const rewritten = source.replace("../assets/real.png", "/api/site-assets/demo-site/real.png").replace("../assets/label.pdf", "/api/site-assets/demo-site/label.pdf");
    expect(site(source)).toBe(rewritten);
  });

  it("uses the actual Markdown announcement grammar, including indented code and raw HTML", () => {
    const source = [
      '[outside](../assets/real.png)',
      '',
      '    [indented](../assets/indented.png)',
      '',
      '<pre>[html](../assets/html.png)</pre>',
      '',
      '{literal braces, no MDX expression} [second](../assets/second.png)',
      '',
      '$ [math-like text](../assets/dollars.png) $',
    ].join("\n");
    expect(announcement(source)).toBe(source.replace("../assets/real.png", "/api/offering-assets/demo-course/real.png").replace("../assets/second.png", "/api/offering-assets/demo-course/second.png").replace("../assets/dollars.png", "/api/offering-assets/demo-course/dollars.png"));
  });

  it("rewrites rendered ActiveMD Markdown links inside nested fences without rewriting nested literal code", () => {
    const source = [
      '\uFEFF😀 [outer](../assets/outer.png)',
      '',
      '> - ~~~~active-md',
      '>   [asset](../assets/real.pdf)',
      '>   ![x](../assets/chart.png)',
      '>   ',
      '>   ```calc',
      '>   x = "[sample](../assets/calc.png)"',
      '>   ```',
      '>   ',
      '>   `[inline](../assets/inner.png)`',
      '>   ~~~~',
      '',
      '[last](../assets/last.png)',
    ].join("\r\n");
    const rewritten = ["outer.png", "real.pdf", "chart.png", "last.png"].reduce((text, file) => text.replace("../assets/" + file, "/api/site-assets/demo-site/" + file), source);
    expect(site(source)).toBe(rewritten);
  });

  it("no-op for unsafe slugs and rejected MDX syntax", () => {
    const valid = "![x](../assets/x.png)";
    expect(rewriteSiteAssetUrls(valid, "../evil")).toBe(valid);
    expect(rewriteLessonAssetUrls(valid, "../evil")).toBe(valid);
    const malformed = "{ broken expression\n\n" + valid;
    expect(site(malformed)).toBe(malformed);
  });
});
