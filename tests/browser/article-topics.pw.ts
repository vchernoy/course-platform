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
          <p id="jumps"><a href="#налоги">Tax topic</a> · <a href="#market">Market topic</a></p>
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
  const topics = page.getByRole("group", { name: "Тема" }).getByRole("button");
  await expect(topics).toHaveText(["Все 3", "Налоги 1", "Market 2"]);
  const [all, taxes, market] = [0, 1, 2].map(n => topics.nth(n));
  const pressed = page.locator('[data-topic][aria-pressed="true"]');
  await expect(pressed).toHaveText("Все 3");
  // The buttons replace the author's row of jump links, which stays for readers without JavaScript.
  await expect(page.locator("#jumps")).toBeHidden();
  const rows = page.locator("[data-site-article-row]:visible");
  for (let i = 0; i < 2; i++) {
    await market.click();
    await expect(pressed).toHaveText("Market 2");
    // Simulate delivery of the previous jump's queued event after a new selection.
    await page.evaluate(() => window.dispatchEvent(new HashChangeEvent("hashchange")));
    await expect(rows).toHaveText(["Funds", "Stocks"]);
    await expect(page.locator("#налоги")).toBeHidden();
    await page.getByText("Jump").click();
    await expect(pressed).toHaveText("Все 3");
    await expect(rows).toHaveText(["Tax", "Funds", "Stocks"]);
  }
  // Follow the selected heading, then return to the earlier hidden heading.
  await market.click();
  for (const id of ["market", "налоги"]) {
    await page.evaluate(id => new Promise<void>(resolve => {
      window.addEventListener("hashchange", () => resolve(), { once: true });
      window.location.hash = id;
    }), id);
  }
  await expect(pressed).toHaveText("Все 3");
  await expect(rows).toHaveCount(3);
  await taxes.click();
  await expect(rows).toHaveText(["Tax"]);
  await all.click();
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
    await page.locator("button[aria-expanded]").first().click();
  }
  await open("");
  const rows = page.locator("[data-site-article-row]:visible");
  const paths = page.locator("button[aria-expanded]");
  const query = page.getByRole("searchbox");
  await query.fill("СЧЕТ ira");
  await expect(rows).toHaveText(["Roth"]);
  await page.getByRole("button", { name: "Savings 1" }).click();
  await expect(rows).toHaveCount(0);
  await expect(page.locator("output")).toHaveText("No articles found");
  await page.getByText("Clear filters").click();
  await expect(rows).toHaveCount(2);
  await expect(page.locator("ol a")).toHaveText(["First", "Roth"]);
  await page.getByRole("checkbox", { name: "Completed · Roth" }).check();
  await expect(paths).toHaveText(["Basics 1 / 2", "Tax 1 / 1"]);
  await expect(paths.first()).toHaveAttribute("aria-expanded", "true");
  expect(requests).toEqual(["https://catalog.test/s/demo/articles"]);
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual(["activepress:read:v1:/s/demo/roth"]);
  await open("ru/");
  await expect(page.getByRole("checkbox", { name: "Прочитано · Roth" })).toBeChecked();
  await expect(page.locator("ol a").last()).toHaveAttribute("href", "/s/demo/ru/roth#guide=Basics");
  page.once("dialog", dialog => dialog.accept());
  await page.getByText("Сбросить отметки").click();
  await expect(paths).toHaveText(["Basics 0 / 2", "Tax 0 / 1"]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.evaluate(() => Object.defineProperty(window, "localStorage", { get() { throw new Error("storage blocked"); } }));
  await page.getByRole("checkbox", { name: "Прочитано · Roth" }).check();
  await expect(page.getByText(/Хранилище недоступно/)).toBeVisible();
});

test("public reading context follows guide links and keeps bookmarks and opt-in history local", async ({ page }) => {
  const bundle = await build({
    stdin: {
      contents: `
        import { createRoot } from "react-dom/client";
        import { ArticleReader, ReaderShelf } from "./components/mdx/ReaderShelf";
        const pages = ["one", "two"].map(name => ({ title: name, id: "/s/demo/"+name, href: "/s/demo/"+name }));
        const index = "/s/demo/articles";
        const guides = [{title: "Путь A", pages}];
        createRoot(document.body).render(location.pathname === index ? <><ReaderShelf pages={pages} ru={false} /><div id="article-index-footer" /></> :
          <><ArticleReader page={location.pathname} index={index} guides={guides} ru={false} />
          <article>Test</article><div id="article-reader-footer" /></>);
      `,
      resolveDir: process.cwd(), loader: "tsx",
    }, jsx: "automatic", write: false, bundle: true,
  });
  await page.setViewportSize({ width: 320, height: 720 });
  await page.route("https://catalog.test/**", route => route.fulfill({
    contentType: "text/html", body: "<!doctype html><body></body>",
  }));
  const open = async (target: string) => {
    await page.goto("https://catalog.test/s/demo/" + target);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
  };
  await open("one");
  await expect(page.getByText("Bookmark", { exact: true })).toBeVisible();
  await expect(page.getByRole("navigation")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.length)).toBe(0);
  await page.getByText("Bookmark", { exact: true }).click();
  await open("articles");
  await expect(page.getByRole("link", { name: "one" })).toHaveAttribute("href", "/s/demo/one");
  await page.locator("#article-index-footer").getByRole("checkbox").check();
  await open("one?utm_source=example#guide=" + encodeURIComponent("Путь A"));
  await expect(page.getByRole("navigation")).toHaveCount(2);
  await page.getByRole("checkbox").last().check();
  await expect(page.getByRole("checkbox").first()).toBeChecked();
  await page.getByText("Next →").first().click();
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await expect(page.getByText("← Previous").first()).toBeVisible();
  await expect(page.locator("progress").last()).toHaveAttribute("value", "1");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await open("articles");
  await expect(page.getByRole("link")).toHaveText(["one", "two", "one"]);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toMatch(/utm_source|guide=/);
  await page.getByRole("checkbox").uncheck();
  await expect(page.getByText("Continue reading")).toHaveCount(0);
  await page.getByRole("button", { name: "Remove · one" }).click();
  await expect(page.getByRole("link")).toHaveCount(0);
});

test("each signed-in reader has their own bookmarks, recent articles and marks, also after a switch without a reload", async ({ page }) => {
  const bundle = await build({
    stdin: {
      // `?user=` stands for the scope the server gives a signed-in reader; a "test-user" event changes
      // it in place, as the page's refresh does after someone signs in or out without a full reload.
      contents: `
        import { useEffect, useState } from "react";
        import { createRoot } from "react-dom/client";
        import { ArticleTopics } from "./components/mdx/ArticleTopics";
        import { LegacyInputsProvider } from "./components/mdx/LegacyInputsProvider";
        import { ArticleReader } from "./components/mdx/ReaderShelf";
        const pages = ["one", "two"].map(name => ({ id: "/s/demo/" + name, href: "/s/demo/" + name }));
        const index = "/s/demo/articles";
        function Page() {
          const [scope, setScope] = useState(new URLSearchParams(location.search).get("user") ?? undefined);
          useEffect(() => { window.addEventListener("test-user", e => setScope(e.detail ?? undefined)); }, []);
          return location.pathname === index ? <LegacyInputsProvider scope={scope}><article>
            <ArticleTopics language="en" />
            <h2 id="all">All</h2>
            {pages.map(({ href }) => <a key={href} data-site-article-row="" href={href} aria-label={href.slice(8)}
              data-progress-id={href} data-steps={"Path=" + (href.endsWith("one") ? 1 : 2)}>Card</a>)}
          </article></LegacyInputsProvider> :
          <ArticleReader key={scope} scope={scope} page={location.pathname} index={index} guides={[{ title: "Path", pages }]} ru={false} />;
        }
        createRoot(document.body).render(<Page />);
      `,
      resolveDir: process.cwd(), loader: "tsx",
    }, jsx: "automatic", write: false, bundle: true,
  });
  await page.route("https://catalog.test/**", route => route.fulfill({
    contentType: "text/html", body: "<!doctype html><body></body>",
  }));
  const open = async (target: string) => {
    await page.goto("https://catalog.test/s/demo/" + target);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
  };
  const become = (user: string | null) =>
    page.evaluate(detail => { window.dispatchEvent(new CustomEvent("test-user", { detail })); }, user);
  const keys = () => page.evaluate(() => Object.keys(localStorage).sort());
  const path = page.locator("button[aria-expanded]");
  const recent = page.getByRole("checkbox", { name: /Remember six recent articles/ });
  const bookmarks = page.getByRole("button", { name: /^Remove · / });
  const button = page.getByRole("button", { name: /bookmark/i });

  // Signed out: the keys that readers already have.
  await open("articles");
  await path.click();
  await page.getByRole("checkbox", { name: "Completed · two" }).check();
  await recent.check();
  await open("two");
  await button.click();
  const signedOut = ["activepress:bookmark:v1:/s/demo/two", "activepress:read:v1:/s/demo/two", "activepress:recent:v1:/s/demo/articles"];
  await expect.poll(keys).toEqual(signedOut);

  // Anna starts with nothing, and what she does is hers.
  await open("articles?user=anna");
  await expect(path).toHaveText("Path 0 / 2");
  await expect(recent).not.toBeChecked();
  await expect(bookmarks).toHaveCount(0);
  await recent.check();
  await open("one?user=anna#guide=Path");
  await expect(button).toHaveText("Bookmark");
  await button.click();
  await page.getByRole("checkbox", { name: "Completed" }).check();
  const anna = ["activepress:bookmark:v1:u.anna:/s/demo/one", "activepress:read:v1:u.anna:/s/demo/one", "activepress:recent:v1:u.anna:/s/demo/articles"];
  await expect.poll(keys).toEqual([...signedOut, ...anna].sort());

  // Someone else signs in on the article, then on the list, without a reload.
  await become("boris");
  await expect(button).toHaveText("Bookmark");
  await expect(page.getByRole("checkbox", { name: "Completed" })).not.toBeChecked();
  await become("anna");
  await expect(button).toHaveText("Remove bookmark");
  await expect(page.getByRole("checkbox", { name: "Completed" })).toBeChecked();
  await open("articles?user=anna");
  await expect(path).toHaveText("Path 1 / 2");
  await expect(bookmarks).toHaveAccessibleName("Remove · one");
  await expect(page.getByText("Continue reading")).toBeVisible();
  await become("boris");
  await expect(path).toHaveText("Path 0 / 2");
  await expect(bookmarks).toHaveCount(0);
  await expect(page.getByText("Continue reading")).toHaveCount(0);
  await expect(recent).not.toBeChecked();
  // Boris's marks, and clearing them, leave the others' alone.
  await path.click();
  await page.getByRole("checkbox", { name: "Completed · two" }).check();
  await expect.poll(keys).toContain("activepress:read:v1:u.boris:/s/demo/two");
  page.once("dialog", dialog => dialog.accept());
  await page.getByText("Reset progress").click();
  await expect.poll(keys).toEqual([...signedOut, ...anna].sort());

  // Signed out again: the shared list is as it was, and only that.
  await become(null);
  await expect(path).toHaveText("Path 1 / 2");
  await expect(bookmarks).toHaveAccessibleName("Remove · two");
  await expect(recent).toBeChecked();
});

test("semantic tags are opt-in, inclusive, localized and combine with existing search and headings", async ({ page }) => {
  const bundle = await build({
    stdin: {
      contents: `
        import { createRoot } from "react-dom/client";
        import { ArticleTopics } from "./components/mdx/ArticleTopics";
        const ru = location.pathname.includes("/ru/");
        const concepts = [
          { id: "root", label: ru ? "Сбережения" : "Savings", parents: [], count: 3 },
          { id: "tax", label: ru ? "Налоги" : "Taxes", parents: ["root"], count: 2 },
          { id: "retirement", label: ru ? "Пенсия" : "Retirement", parents: ["root"], count: 2 },
          { id: "roth", label: ru ? "Рот" : "Roth", parents: ["tax", "retirement"], count: 1 },
        ];
        const base = ru ? "/s/demo/ru/" : "/s/demo/";
        const rows = [{ href: base+"roth", topics:["roth"] }, { href: base+"tax", topics:["tax"] },
          { href: base+"retire", topics:["retirement"] }];
        createRoot(document.getElementById("root")).render(<article className="lesson-mdx">
          <a href="#other">Jump</a>
          <ArticleTopics language={ru ? "ru" : "en"} taxonomy={{ concepts, rows }} />
          <h2 id="money">Money</h2>
          <a data-site-article-row="" href={base+"roth"}>Roth example</a>
          <a data-site-article-row="" href={base+"tax"}>Tax example</a>
          <h2 id="other">Other</h2>
          <a data-site-article-row="" href={base+"retire"}>Retirement guide</a>
          <a data-site-article-row="" href={base+"roth"}>Duplicate link</a>
          <a data-site-article-row="" href={base+"plain"}>Untagged guide</a>
          <a data-site-article-row="" href="/s/elsewhere/roth">Elsewhere</a>
        </article>);
      `, resolveDir: process.cwd(), loader: "tsx",
    }, jsx: "automatic", bundle: true, write: false,
  });
  const { readFileSync } = await import("node:fs");
  const postcss = (await import("postcss")).default;
  const tailwind = (await import("@tailwindcss/postcss")).default;
  const css = (await postcss([tailwind()]).process(readFileSync("app/globals.css", "utf8"), { from: "app/globals.css" })).css;
  await page.setViewportSize({ width: 320, height: 760 });
  await page.route("https://taxonomy-fixture.test/**", route => route.fulfill({
    contentType: "text/html", body: '<!doctype html><meta name="viewport" content="width=device-width"><style>' + css +
      '</style><main style="padding:16px" id="root"></main>',
  }));
  for (const ru of [false, true]) {
    const url = "https://taxonomy-fixture.test/s/demo/" + (ru ? "ru/" : "") + "articles";
    await page.goto(url);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const rows = page.locator("[data-site-article-row]:visible");
    const tags = page.getByRole("group", { name: ru ? "Темы статей" : "Article tags", exact: true }).getByRole("button");
    await expect(tags).toHaveText(ru ? ["Сбережения 3", "Налоги 2", "Пенсия 2", "Рот 1"] : ["Savings 3", "Taxes 2", "Retirement 2", "Roth 1"]);
    await expect(rows).toHaveCount(6);
    await tags.nth(0).focus();
    await tags.nth(0).press("Space");
    await expect(tags.nth(0)).toHaveAttribute("aria-pressed", "true");
    await expect(rows).toHaveText(["Roth example", "Tax example", "Retirement guide"]);
    // Parent + child intersection = child; parent + child union = parent.
    await tags.nth(1).click();
    await expect(rows).toHaveText(["Roth example", "Tax example"]);
    await page.locator('[data-taxonomy-mode="any"]').click();
    await expect(rows).toHaveCount(3);
    await tags.nth(0).click();
    await tags.nth(2).click();
    await expect(rows).toHaveCount(3);
    await page.locator('[data-taxonomy-mode="all"]').click();
    await expect(rows).toHaveText(["Roth example"]);
    await page.getByRole("searchbox").fill("Tax");
    await expect(rows).toHaveCount(0);
    await expect(page.locator("output")).toHaveText(ru ? "Ничего не найдено" : "No articles found");
    await page.getByRole("searchbox").fill("example");
    await page.getByRole("button", { name: "Other 4" }).click();
    await expect(rows).toHaveCount(0);
    await page.getByRole("button", { name: ru ? "Сбросить фильтры" : "Clear filters" }).click();
    await expect(rows).toHaveCount(6);
    await expect(page.getByRole("searchbox")).toHaveValue("");
    await expect(page.locator('[data-taxonomy-tag][aria-pressed="true"]')).toHaveCount(0);
    await expect(page.locator('[data-taxonomy-mode="all"]')).toHaveAttribute("aria-pressed", "true");
    expect(page.url()).toBe(url);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    // Existing jump is still a native anchor; reveal clears other filters.
    await tags.nth(1).click();
    await page.getByRole("button", { name: "Money 2" }).click();
    await page.getByText("Jump", { exact: true }).click();
    await expect(rows).toHaveCount(6);
    await expect(page).toHaveURL(url + "#other");
  }
});

test("fallback for a transparent MDX fragment preserves the whole searchable legacy index", async ({ page }) => {
  // The server-route regression checks the real compiled MDX's explicit opt-in falls
  // back to no taxonomy. Reproduce that DOM shape with a real React fragment sibling.
  const bundle = await build({
    stdin: {
      contents: `
        import { createRoot } from "react-dom/client";
        import { ArticleTopics } from "./components/mdx/ArticleTopics";
        createRoot(document.getElementById("root")).render(<article>
          <ArticleTopics language="en" />
          <h2 id="first">First</h2>
          <a data-site-article-row="" href="/s/blog/post">Article post</a>
          <><a data-site-article-row="" href="/s/blog/plain">Article plain</a></>
          <h2 id="other">Other</h2>
          <a data-site-article-row="" href="/s/blog/unrelated">Unrelated</a>
        </article>);
      `, resolveDir: process.cwd(), loader: "tsx",
    }, jsx: "automatic", bundle: true, write: false,
  });
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await expect(page.getByRole("searchbox")).toBeVisible();
  await expect(page.locator("[data-site-taxonomy]")).toHaveCount(0);
  const rows = page.locator("article > [data-site-article-row]:visible");
  await page.getByRole("button", { name: "First 2" }).click();
  await expect(rows).toHaveText(["Article post", "Article plain"]);
  await page.getByRole("searchbox").fill("plain");
  await expect(rows).toHaveText(["Article plain"]);
  await expect(page.locator("output")).toHaveText("Articles found 1");
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(rows).toHaveText(["Article post", "Article plain", "Unrelated"]);
});
