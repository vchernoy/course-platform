import { expect, test } from "@playwright/test";
import { build } from "esbuild";

test("topic selection preserves rows, jump links and matching counts", async ({ page }) => {
  const bundle = await build({
    stdin: {
      contents: `
        import { createRoot } from "react-dom/client";
        import { ArticleTopics } from "./components/mdx/ArticleTopics";
        createRoot(document.body).render(<article>
          <a href="#налоги">Jump</a>
          <ArticleTopics language="ru" />
          <h2 id="налоги">Налоги</h2>
          <a data-site-article-row="">Tax</a>
          <h2 id="empty">Empty</h2>
          <h2 id="market">Market</h2>
          <a data-site-article-row="">Funds</a>
          <a data-site-article-row="">Stocks</a>
        </article>);
      `,
      resolveDir: process.cwd(), loader: "tsx",
    },
    jsx: "automatic", write: false, bundle: true,
  });
  await page.setContent("<style>[data-site-article-row]{display:grid}</style><body></body>");
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const select = page.getByRole("combobox", { name: "Тема" });
  await expect(select.locator("option")).toHaveText(["Все темы (3)", "Налоги (1)", "Market (2)"]);
  const rows = page.locator("[data-site-article-row]:visible");
  for (let i = 0; i < 2; i++) {
    await select.selectOption("market");
    // Simulate delivery of the previous jump's queued event after a new selection.
    await page.evaluate(() => window.dispatchEvent(new HashChangeEvent("hashchange")));
    await expect(rows).toHaveText(["Funds", "Stocks"]);
    await expect(page.locator("#налоги")).toBeHidden();
    await page.getByText("Jump").click();
    await expect(select).toHaveValue("");
    await expect(rows).toHaveText(["Tax", "Funds", "Stocks"]);
  }
  // Follow the selected heading, then return to the earlier hidden heading.
  await select.selectOption("market");
  for (const id of ["market", "налоги"]) {
    await page.evaluate(id => new Promise<void>(resolve => {
      window.addEventListener("hashchange", () => resolve(), { once: true });
      window.location.hash = id;
    }), id);
  }
  await expect(select).toHaveValue("");
  await expect(rows).toHaveCount(3);
  await select.selectOption("налоги");
  await expect(rows).toHaveText(["Tax"]);
  await select.selectOption("");
  await expect(rows).toHaveCount(3);
});

test("search stays local, combines with topics, and shares reading marks across paths and translations", async ({ page }) => {
  const bundle = await build({
    stdin: {
      contents: `
        import { createRoot } from "react-dom/client";
        import { ArticleTopics } from "./components/mdx/ArticleTopics";
        const ru = location.pathname.includes("/ru/");
        createRoot(document.body).render(<article>
          <ArticleTopics language={ru ? "ru" : "en"} />
          <h2 id="savings">Savings</h2>
          <a data-site-article-row="" href="/s/demo/start" aria-label="First" data-steps="Basics=1" data-progress-id="/s/demo/start">First</a>
          <h2 id="taxes">Tax</h2>
          <a data-site-article-row="" aria-label="Roth" href={ru ? "/s/demo/ru/roth" : "/s/demo/roth"}
            data-progress-id="/s/demo/roth" data-steps="Tax=1|Basics=2" data-keywords="IRA пенсионный счёт">Roth</a>
        </article>);
      `,
      resolveDir: process.cwd(), loader: "tsx",
    }, jsx: "automatic", write: false, bundle: true,
  });
  await page.setViewportSize({ width: 320, height: 720 });
  const requests: string[] = [];
  await page.route("https://catalog.test/**", route => {
    requests.push(route.request().url());
    return route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" });
  });
  async function open(prefix: string) {
    await page.goto("https://catalog.test/s/demo/" + prefix + "articles");
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.locator("summary").first().click();
  }
  await open("");
  const rows = page.locator("[data-site-article-row]:visible");
  const query = page.getByRole("searchbox");
  await query.fill("СЧЕТ ira");
  await expect(rows).toHaveText(["Roth"]);
  await page.getByRole("combobox").selectOption("savings");
  await expect(rows).toHaveCount(0);
  await expect(page.locator("output")).toHaveText("No articles found");
  await page.getByText("Clear filters").click();
  await expect(rows).toHaveCount(2);
  await expect(page.locator("details").first().locator("a")).toHaveText(["First", "Roth"]);
  await page.getByRole("checkbox", { name: "Completed · Roth" }).check();
  await expect(page.locator("summary")).toHaveText(["Basics 1 / 2", "Tax 1 / 1"]);
  expect(requests).toEqual(["https://catalog.test/s/demo/articles"]);
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual(["activepress:read:v1:/s/demo/roth"]);
  await open("ru/");
  await expect(page.getByRole("checkbox", { name: "Прочитано · Roth" })).toBeChecked();
  await expect(page.locator("details").first().locator("a").last()).toHaveAttribute("href", "/s/demo/ru/roth");
  page.once("dialog", dialog => dialog.accept());
  await page.getByText("Сбросить отметки").click();
  await expect(page.locator("summary")).toHaveText(["Basics 0 / 2", "Tax 0 / 1"]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.evaluate(() => Object.defineProperty(window, "localStorage", { get() { throw new Error("storage blocked"); } }));
  await page.getByRole("checkbox", { name: "Прочитано · Roth" }).check();
  await expect(page.getByText(/Хранилище недоступно/)).toBeVisible();
});
