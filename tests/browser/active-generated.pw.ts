import { expect, test } from "@playwright/test";

// ActiveMD 0.23.0 inside the platform's island (components/mdx/ActiveDocumentClient.tsx): an array, a
// generated table and generated stacked columns follow an input, with the platform's
// `.active-document` rules and the runtime stylesheet in the order app/layout.tsx imports them.
test("generated table rows and stacked columns follow an input", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/generated-rows");
  const table = page.locator(".active-table table");
  const rows = table.locator("tbody tr");
  const columns = page.locator(".active-bars-up .active-bars-list > .active-chart-item:not([hidden])");
  await expect(page.locator('[data-active-value="sum(steps)"]')).toHaveText("100");
  await expect(table.locator("caption")).toHaveText("Savings by year");
  await expect(rows).toHaveCount(4);
  await expect(rows.last()).toHaveText(["3", "1,300", "1,300"].join(""));
  await expect(columns).toHaveCount(4);
  await expect(columns.last().locator(".active-chart-label")).toContainText("Year 3");
  await expect(columns.last().locator(".active-bar-parts")).toHaveText("Start 1,000, Added 300");

  await page.getByRole("spinbutton", { name: "Years" }).fill("10");
  await expect(rows).toHaveCount(11);
  await expect(rows.last().locator("th")).toHaveText("10");
  await expect(rows.last().locator("td").first()).toHaveText("2,000");
  await expect(columns).toHaveCount(11);
  await expect(columns.last().locator(".active-chart-share")).toHaveText("2,000");

  await page.getByRole("spinbutton", { name: "Years" }).fill("1");
  await expect(rows).toHaveCount(2);
  await expect(columns).toHaveCount(2);

  // Thirty years: the table and the columns scroll inside their own labelled region, never the page.
  await page.getByRole("spinbutton", { name: "Years" }).fill("30");
  await expect(rows).toHaveCount(31);
  const region = page.getByRole("region", { name: "Savings by year" });
  await expect(region).toHaveAttribute("tabindex", "0");
  // The runtime's `.active-table table { display: table }` wins over the platform's wide-table rule,
  // so the focusable region scrolls, not the table inside it.
  expect(await table.evaluate(el => getComputedStyle(el).display)).toBe("table");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  const list = page.locator(".active-bars-up .active-bars-list");
  expect(await list.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  await expect(list).toHaveAttribute("tabindex", "0");

  await expect(page.locator(".active-error")).toHaveCount(0);
  expect(errors).toEqual([]);
});

// ActiveMD 0.24.0 (#244): a generated line chart with a live value in its title, on the same page and
// under the same stylesheet order. Its data table is behind "Show data"; the page never scrolls sideways.
// ActiveMD 0.25.0: a `for` body (steps times years, kept when over 60) follows the same input.
test("a line chart and a for body follow an input", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/generated-rows");
  const chart = page.locator("figure.active-line");
  const paths = chart.locator("svg path.active-line-path");
  const toggle = chart.locator("details.active-line-toggle");
  const data = chart.locator(".active-line-data");
  const table = data.locator("table");
  const rows = table.locator("tbody tr");
  const largeCount = page.locator('[data-active-value="len(large)"]');
  const largeSum = page.locator('[data-active-value="sum(large)"]');
  const noSidewaysScroll = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

  await expect(chart.locator("figcaption")).toHaveText("Savings after 3 years");
  await expect(largeCount).toHaveText("2");
  await expect(largeSum).toHaveText("210");
  await expect(paths).toHaveCount(2);
  await expect(paths.first()).toHaveAttribute("d", /^M[\d.]+ [\d.]+(L[\d.]+ [\d.]+){3}$/);
  const before = await paths.first().getAttribute("d");
  await expect(rows).toHaveCount(4);
  // Closed: the data table is only for screen readers, a 1px clipped box.
  expect((await data.boundingBox())!.width).toBeLessThanOrEqual(1);
  await noSidewaysScroll();

  await toggle.getByText("Show data").click();
  await expect(toggle).toHaveAttribute("open", "");
  await expect(table).toBeVisible();
  expect(await table.evaluate(el => getComputedStyle(el).display)).toBe("table");
  expect((await data.boundingBox())!.width).toBeGreaterThan(100);
  await expect(rows.first().locator("th")).toHaveText("2026");
  await expect(rows.last()).toHaveText(["2029", "1,300", "1,300"].join(""));
  await noSidewaysScroll();

  await page.getByRole("spinbutton", { name: "Years" }).fill("10");
  await expect(chart.locator("figcaption")).toHaveText("Savings after 10 years");
  await expect(largeCount).toHaveText("4");
  await expect(largeSum).toHaveText("1,000");
  await expect(rows).toHaveCount(11);
  await expect(rows.last()).toHaveText(["2036", "2,000", "2,000"].join(""));
  await expect(paths.first()).not.toHaveAttribute("d", before!);

  // Thirty years with the table open: still no sideways page scroll at 390px.
  await page.getByRole("spinbutton", { name: "Years" }).fill("30");
  await expect(chart.locator("figcaption")).toHaveText("Savings after 30 years");
  await expect(largeSum).toHaveText("3,000");
  await expect(rows).toHaveCount(31);
  await noSidewaysScroll();

  await expect(page.locator(".active-error")).toHaveCount(0);
  expect(errors).toEqual([]);
});

// ActiveMD 0.26.0 (#252): `values[index]` and a lookup function reading the array follow an input.
test("array indexing follows an input", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto("/array-index");
  await expect(page.locator('[data-active-value="picked"]')).toHaveText("10");
  await expect(page.locator('[data-active-value="looked"]')).toHaveText("10");
  await page.getByRole("spinbutton", { name: "Index" }).fill("2");
  await expect(page.locator('[data-active-value="picked"]')).toHaveText("30");
  await expect(page.locator('[data-active-value="looked"]')).toHaveText("30");
  await expect(page.locator(".active-error")).toHaveCount(0);
  expect(errors).toEqual([]);
});

// ActiveMD 0.27.0 (#255): fold and scan over `range(1, n)` follow an input.
test("fold and scan follow an input", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto("/fold-scan");
  await expect(page.locator('[data-active-value="total"]')).toHaveText("6");
  await expect(page.locator('[data-active-value="last_step"]')).toHaveText("6");
  await page.getByRole("spinbutton", { name: "N" }).fill("5");
  await expect(page.locator('[data-active-value="total"]')).toHaveText("15");
  await expect(page.locator('[data-active-value="last_step"]')).toHaveText("15");
  await expect(page.locator(".active-error")).toHaveCount(0);
  expect(errors).toEqual([]);
});

// ActiveMD 0.28.0: an array of records follows an input.
test("an array of records follows an input", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto("/record-arrays");
  await expect(page.locator('[data-active-value="plans[1].included"]')).toHaveText("10");
  await expect(page.locator('[data-active-value="cheapest"]')).toHaveText("20");
  await expect(page.locator('[data-active-value="same"]')).toHaveText("1");
  await page.getByRole("spinbutton", { name: "GB" }).fill("20");
  await expect(page.locator('[data-active-value="cheapest"]')).toHaveText("40");
  await expect(page.locator('[data-active-value="same"]')).toHaveText("0");
  await expect(page.locator(".active-error")).toHaveCount(0);
  expect(errors).toEqual([]);
});

// ActiveMD 0.29.0: fold and scan with a record state follow an input.
test("record-state fold and scan follow an input", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto("/record-loops");
  await expect(page.locator('[data-active-value="last.bal"]')).toHaveText("700");
  await expect(page.locator('[data-active-value="path[0].bal"]')).toHaveText("900");
  await page.getByRole("spinbutton", { name: "Rate" }).fill("12");
  await expect(page.locator('[data-active-value="last.bal"]')).toHaveText("727");
  await expect(page.locator('[data-active-value="path[0].bal"]')).toHaveText("910");
  await expect(page.locator('[data-active-value="last.paid"]')).toHaveText("300");
  await expect(page.locator(".active-error")).toHaveCount(0);
  expect(errors).toEqual([]);
});

// ActiveMD 0.30.0: a table from computed rows follows an input.
test("a rows= table follows an input", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto("/table-rows");
  const rows = page.locator(".active-table tbody tr");
  await expect(rows).toHaveCount(3);
  await page.getByRole("spinbutton", { name: "Stop" }).fill("10");
  await expect(rows).toHaveCount(6);
  await expect(rows.last()).toContainText("500");
  await expect(page.locator(".active-error")).toHaveCount(0);
  expect(errors).toEqual([]);
});
