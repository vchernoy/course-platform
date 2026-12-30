import { expect, test } from "@playwright/test";

test("catalog topics span both columns; calculators fit at desktop and phone widths", async ({ page }) => {
  await page.goto("/calculator-catalog");
  for (const [open, width] of [false, true].flatMap(open => [320, 390, 768, 1024, 1440].map(width => [open, width] as const))) {
    await page.setViewportSize({ width, height: 850 });
    await page.locator("details.catalog-card").evaluateAll((cards, open) => cards.forEach(card => { (card as HTMLDetailsElement).open = open; }), open);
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

test("calculator search and topic filters keep edited inputs, charts, and reset controls mounted", async ({ page }) => {
  await page.goto("/calculator-catalog-search");
  const search = page.getByRole("searchbox", { name: "Search calculators" });
  const topics = page.getByRole("group", { name: "Topic" }).getByRole("button");
  await expect(topics).toHaveText(["All 4", "Finance 3", "Retirement 1"]);
  const allCards = page.locator("[data-active-document-block]");
  const cards = page.locator("[data-active-document-block]:visible");
  const first = allCards.first();
  const amount = first.locator('[data-active-input="amount"]');
  const total = first.locator('[data-active-value="total"]');
  const reset = first.getByRole("button", { name: "Reset values" });
  await expect(amount).toBeHidden();
  await first.locator("summary").click();
  await expect(total).toHaveText("440,000");
  await amount.fill("500000");
  await amount.blur();
  await expect(total).toHaveText("550,000");
  await expect(reset).toBeVisible();
  const chart = first.locator("svg").first();
  await expect(chart).toBeVisible();
  const originalInput = await amount.elementHandle();

  await search.fill("FUND FEES");
  await expect(cards).toHaveCount(1);
  await expect(cards.first().locator("legend")).toHaveText("Fund fees");
  // The only calculator found opens and works.
  await expect(cards.first().locator('[data-active-value="total"]')).toBeVisible();
  await expect(page.locator("#retirement")).toBeHidden();
  await topics.last().click();
  await expect(cards).toHaveCount(0);
  await expect(page.locator("[data-calculator-catalog] output")).toHaveText("No calculators found");
  await expect(page.locator("#finance")).toBeHidden();
  await expect(page.locator("#retirement")).toBeHidden();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(cards).toHaveCount(4);
  await expect(allCards).toHaveCount(4);
  expect(await amount.evaluate((element, original) => element === original, originalInput)).toBe(true);
  await expect(total).toHaveText("550,000");
  await expect(chart).toBeVisible();
  await expect(reset).toBeVisible();
  await reset.click();
  await expect(total).toHaveText("440,000");
  await expect(reset).toBeHidden();

  await topics.last().click();
  await expect(cards).toHaveCount(1);
  await expect(cards.first().locator("legend")).toHaveText("RMD");
  await expect(page.locator("#finance")).toBeHidden();
  await expect(page.locator("#retirement")).toBeVisible();
  await page.evaluate(() => { location.hash = "#finance"; });
  await expect(cards).toHaveCount(4);
  await expect(topics.first()).toHaveAttribute("aria-pressed", "true");
});

test("Russian catalog search normalizes ё and works on narrow screens", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/calculator-catalog-search?ru");
  const search = page.getByRole("searchbox", { name: "Поиск по калькуляторам" });
  await expect(page.getByRole("group", { name: "Тема" }).getByRole("button")).toHaveText(["Все 4", "Финансы 3", "Пенсия 1"]);
  await search.fill("ПЛАТЕЖ ипотеке");
  const cards = page.locator("[data-active-document-block]:visible");
  await expect(cards).toHaveCount(1);
  await expect(cards.first().locator("legend")).toHaveText("Ежемесячный платёж по ипотеке");
  await expect(page.locator("[data-calculator-catalog] output")).toHaveText("Калькуляторов найдено: 1");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await search.fill("no-such-calculator");
  await expect(page.getByText("Ничего не найдено")).toBeVisible();
  await page.getByRole("button", { name: "Сбросить фильтры" }).click();
  await expect(cards).toHaveCount(4);
});

test("a number typed right after a calculator is opened counts", async ({ page }) => {
  await page.goto("/calculator-catalog-search");
  await expect(page.getByRole("searchbox")).toBeVisible();
  const card = page.locator("details.catalog-card").nth(2);
  // All in one task, before the browser can report that the card is open.
  await card.evaluate((card: HTMLDetailsElement) => {
    card.querySelector("summary")!.click();
    const amount = card.querySelector<HTMLInputElement>('[data-active-input="amount"]')!;
    amount.focus();
    amount.value = "500000";
    amount.dispatchEvent(new Event("input", { bubbles: true }));
    amount.blur();
  });
  await expect(card).toHaveAttribute("open");
  await expect(card.locator('[data-active-value="total"]')).toHaveText("550,000");
  await expect(card.getByRole("button", { name: "Reset values" })).toBeVisible();
});

test("a closed calculator starts when it is opened, and a shared link opens its own", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { async writeText(link: string) { document.body.dataset.copied = link; } } });
  });
  await page.goto("/calculator-catalog-search");
  const card = (index: number) => page.locator("details.catalog-card").nth(index);
  // "Reset values" and "Share this calculation" are added when a calculator starts.
  const started = page.locator(".active-share");
  await expect(page.locator("summary").filter({ hasText: "Fund fees" })).toBeVisible();
  await expect(page.getByRole("searchbox")).toBeVisible();
  await expect(started).toHaveCount(0);
  await card(2).locator("summary").first().press("Enter");
  await expect(started).toHaveCount(1);
  const amount = card(2).locator('[data-active-input="amount"]');
  await amount.fill("500000");
  await amount.blur();
  // Closing keeps it as it is.
  await card(2).locator("summary").first().click();
  await expect(amount).toBeHidden();
  await card(2).locator("summary").first().click();
  await expect(card(2).locator('[data-active-value="total"]')).toHaveText("550,000");
  await card(2).getByText("Share this calculation").click();
  await card(2).getByRole("button", { name: "Copy link with values" }).click();
  await expect(card(2).getByText("Link copied")).toBeVisible();
  const link = (await page.locator("body").getAttribute("data-copied"))!;

  await page.evaluate(() => localStorage.clear());
  await page.goto("about:blank");
  await page.goto(link);
  await expect(card(2).getByText(/Shared calculation/)).toBeInViewport();
  await expect(card(2).locator('[data-active-value="total"]')).toHaveText("550,000");
  await expect(card(1)).not.toHaveAttribute("open");
  await expect(card(3)).not.toHaveAttribute("open");

  // The link pasted into the page that is already open.
  await page.goto("/calculator-catalog-search");
  await expect(page.getByRole("searchbox")).toBeVisible();
  await page.evaluate(hash => { location.hash = hash; }, new URL(link).hash);
  await expect(card(2).getByText(/Shared calculation/)).toBeInViewport();
  // A broken link says so where the reader can see it.
  await page.goto("about:blank");
  await page.goto("/calculator-catalog-search#state=2.broken");
  await expect(page.getByText(/This link is invalid/)).toBeVisible();
});
