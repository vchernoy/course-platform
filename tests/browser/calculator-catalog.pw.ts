import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { renderActive } from "@vchernoy/remark-active";

let css: string;
test.beforeAll(async () => {
  css = (await postcss([tailwind()]).process(readFileSync("app/globals.css", "utf8"), { from: "app/globals.css" })).css
    + "\n" + readFileSync("node_modules/@vchernoy/active-runtime/style.css", "utf8")
    + "\n" + readFileSync("app/styles.css", "utf8");
});

function card(title: string, label: string) {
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
  expect(rendered.messages).toEqual([]);
  return '<section data-active-document-block="" aria-label="Interactive document"><div class="active-document">' + rendered.html + "</div></section>";
}

test("catalog topics span both columns; calculators fit at desktop and phone widths", async ({ page }) => {
  const cards = ["Compound interest", "Ежемесячный платёж по ипотеке", "Fund fees", "RMD"].map((title, i) =>
    card(title, i === 1 ? "Остаток на 31 декабря прошлого года" : "Starting amount"));
  const article = '<article class="lesson-mdx"><h1>Financial calculators</h1><p>Try these compact calculators.</p>'
    + '<div data-calculator-catalog="" hidden></div><h2>Finance</h2>' + cards.slice(0, 3).join("")
    + "<h2>Retirement</h2>" + cards[3] + "<p>Educational estimates only.</p></article>";
  await page.setContent('<!doctype html><meta name="viewport" content="width=device-width"><style>' + css + '</style>'
    + '<div class="site-frame"><div class="mx-auto max-w-(--site-width) px-4 sm:px-6">' + article + "</div></div>");
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    const geometry = await page.evaluate(() => {
      const box = (e: Element) => {
        const r = e.getBoundingClientRect();
        return { x: r.x, y: r.y, right: r.right, width: r.width, bottom: r.bottom };
      };
      const items = [...document.querySelectorAll("[data-active-document-block]")];
      return {
        boxes: items.map(box), headings: [...document.querySelectorAll("article > h2")].map(box),
        article: box(document.querySelector("article")!), scrollWidth: document.documentElement.scrollWidth,
        overflowing: items.some(el => el.scrollWidth > el.clientWidth + 1),
      };
    });
    const [one, two, three, four] = geometry.boxes;
    expect(geometry.scrollWidth, String(width)).toBeLessThanOrEqual(width);
    expect(geometry.overflowing, String(width)).toBe(false);
    expect(geometry.headings[1].y, String(width)).toBeGreaterThanOrEqual(three.bottom);
    if (width < 1024) {
      expect(two.x, String(width)).toBeCloseTo(one.x, 0);
      expect(two.y, String(width)).toBeGreaterThanOrEqual(one.bottom);
    } else {
      expect(two.x, String(width)).toBeGreaterThan(one.right);
      expect(two.y, String(width)).toBeCloseTo(one.y, 0);
      expect(three.x, String(width)).toBeCloseTo(one.x, 0);
      expect(four.x, String(width)).toBeCloseTo(one.x, 0);
      expect(geometry.headings[1].width, String(width)).toBeCloseTo(geometry.article.width, 0);
    }
  }
  // The editor preview can be narrow even on a wide screen.
  await page.locator("article").evaluate(el => { el.style.maxWidth = "480px"; });
  const compact = await page.locator("[data-active-document-block]").evaluateAll(items =>
    items.map(e => ({ x: e.getBoundingClientRect().x, y: e.getBoundingClientRect().y })));
  expect(compact[1].x).toBeCloseTo(compact[0].x, 0);
  expect(compact[1].y).toBeGreaterThan(compact[0].y);
  await page.locator("article").evaluate(el => { el.style.maxWidth = ""; });
  // The exact same markup without the opt-in stays a regular, one-column article.
  await page.locator("[data-calculator-catalog]").evaluate(el => el.remove());
  expect(await page.locator("article").evaluate(el => getComputedStyle(el).display)).toBe("block");
});
