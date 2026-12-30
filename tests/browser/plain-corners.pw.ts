import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Quiz } from "../../components/mdx/Quiz";
import { ContactFormClient } from "../../components/site/ContactFormClient";

test("plain learner corners leave themed and unrelated controls alone", async ({ page }) => {
  const { css } = await postcss([tailwind()]).process(readFileSync("app/globals.css", "utf8"), { from: "app/globals.css" });
  const quiz = renderToStaticMarkup(createElement(Quiz, { question: "1 + 1", choices: ["1", "2"], answer: 1 }));
  const contact = renderToStaticMarkup(createElement(ContactFormClient, { site: "sample", page: "/", lang: "en" }));
  await page.setContent(quiz + contact + '<div id="other" class="rounded-lg"></div>');
  await page.addStyleTag({ content: css });
  await page.addStyleTag({ path: "app/styles.css" });
  const smooth = await page.evaluate(() => CSS.supports("corner-shape", "superellipse(1.5)"));
  await expect(page.locator("#other")).toHaveCSS("border-top-left-radius", "8px");
  await expect(page.locator("fieldset")).toHaveCSS("border-top-left-radius", smooth ? "16.2px" : "12px");
  for (const selector of ["fieldset button", "form textarea", "form button"]) {
    await expect(page.locator(selector).first()).toHaveCSS("border-top-left-radius", smooth ? "10.8px" : "8px");
  }
  if (smooth) await expect(page.locator("form button")).toHaveCSS("corner-top-left-shape", "superellipse(1.5)");
  await page.evaluate(() => { document.documentElement.dataset.activeStyle = "brutal"; });
  await expect(page.locator("fieldset")).toHaveCSS("border-top-left-radius", "6px");
  if (smooth) await expect(page.locator("form button")).not.toHaveCSS("corner-top-left-shape", "superellipse(1.5)");
});
