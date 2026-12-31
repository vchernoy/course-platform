import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Button } from "../../components/mdx/ButtonLink";
import { STYLES } from "../../lib/styles";

test("site button labels follow the theme on both fills", async ({ page }) => {
  const { css } = await postcss([tailwind()]).process(readFileSync("app/globals.css", "utf8"), { from: "app/globals.css" });
  const buttons = [false, true].map(secondary =>
    renderToStaticMarkup(createElement(Button, { href: "#пример", secondary }, "Пример"))
  ).join("");
  await page.setContent(`<div class="lesson-mdx">${buttons}</div>`);
  await page.addStyleTag({ content: css });
  await page.addStyleTag({ path: "node_modules/@vchernoy/active-runtime/styles.css" });
  await page.addStyleTag({ path: "app/styles.css" });
  for (const { id } of STYLES) {
    await page.evaluate(style => {
      if (style === "plain") delete document.documentElement.dataset.activeStyle;
      else document.documentElement.dataset.activeStyle = style;
    }, id);
    const primary = page.locator(".ap-button-primary");
    const secondary = page.locator(".ap-button-secondary");
    await expect(primary).toHaveCSS("color", id === "chalkboard" ? "rgb(27, 43, 35)" : "rgb(255, 255, 255)");
    await expect(secondary).toHaveCSS("color", id === "chalkboard" ? "rgb(246, 248, 242)" : await primary.evaluate(el => getComputedStyle(el).backgroundColor));
    await expect(primary).toHaveCSS("text-decoration-line", "none");
    await expect(secondary).toHaveCSS("text-decoration-line", "none");
  }
});
