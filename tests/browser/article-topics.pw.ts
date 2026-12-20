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
