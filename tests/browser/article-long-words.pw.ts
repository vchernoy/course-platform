import { expect, test } from "@playwright/test";

const address = "http://127.0.0.1:8000/mortgage?amount=250000&rate=6.5&years=30&extra=100&start=2027-01";

test("a long address breaks inside the article, and table columns keep their width", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  // Any page of the test server with the site's styles.
  await page.goto("/checkbox-spacing");
  await page.locator("article.lesson-mdx").evaluate((article, address) => {
    article.innerHTML = `<h2>${address}</h2><p>Open ${address} in a browser.</p><p><a href="#">${address}</a></p>
      <ul><li>Then <code>${address}</code></li></ul>
      <div class="table-scroll"><table><tr><th>Address</th><th>Description</th></tr><tr><td>${address}</td><td>Mortgage</td></tr></table></div>`;
  }, address);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  const table = page.locator("article table");
  const widths = () => table.locator("th").evaluateAll(cells => cells.map(cell => cell.getBoundingClientRect().width));
  const shown = await widths();
  await table.evaluate(element => { element.style.overflowWrap = "normal"; });
  expect(shown).toEqual(await widths());
  expect(await page.locator(".table-scroll").evaluate(box => box.scrollWidth > box.clientWidth)).toBe(true);
});

// Exercise each real component separately, so either overflowing item fails its own test.
for (const component of ["choice", "details"] as const) {
  test(`a long address in a ${component} stays inside a 320px viewport`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(`/long-component-words?${component}`);
    const label = component === "choice"
      ? page.getByRole("radio", { name: /^https:\/\/example\.test\/mortgage\?/ })
      : page.locator("summary").filter({ hasText: "https://example.test/mortgage?" });
    await expect(label).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  });
}
