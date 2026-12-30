import { expect, test, type Locator } from "@playwright/test";
import { readFileSync } from "node:fs";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Quiz } from "../../components/mdx/Quiz";
import { ContactFormClient } from "../../components/site/ContactFormClient";

async function expectRadius(control: Locator, pixels: number) {
  // WebKit can serialize the calculated 16.2px radius as 16.200001px.
  const radius = await control.evaluate(el => getComputedStyle(el).borderTopLeftRadius);
  expect(radius).toMatch(/^\d+(?:\.\d+)?px$/);
  expect(parseFloat(radius)).toBeCloseTo(pixels, 4);
}

test("plain learner corners leave themed and unrelated controls alone", async ({ page }) => {
  const { css } = await postcss([tailwind()]).process(readFileSync("app/globals.css", "utf8"), { from: "app/globals.css" });
  const quiz = renderToStaticMarkup(createElement(Quiz, { question: "1 + 1", choices: ["1", "2"], answer: 1 }));
  const contact = renderToStaticMarkup(createElement(ContactFormClient, { site: "sample", page: "/", lang: "en" }));
  await page.setContent(quiz + contact + '<div id="other" class="rounded-lg"></div>');
  await page.addStyleTag({ content: css });
  await page.addStyleTag({ path: "app/styles.css" });
  const smooth = await page.evaluate(() => CSS.supports("corner-shape", "superellipse(1.5)"));
  await expect(page.locator("#other")).toHaveCSS("border-top-left-radius", "8px");
  await expectRadius(page.locator("fieldset"), smooth ? 16.2 : 12);
  for (const selector of ["fieldset button", "form textarea", "form button"]) {
    await expectRadius(page.locator(selector).first(), smooth ? 10.8 : 8);
  }
  if (smooth) await expect(page.locator("form button")).toHaveCSS("corner-top-left-shape", "superellipse(1.5)");
  await page.evaluate(() => { document.documentElement.dataset.activeStyle = "brutal"; });
  await expect(page.locator("fieldset")).toHaveCSS("border-top-left-radius", "6px");
  if (smooth) await expect(page.locator("form button")).not.toHaveCSS("corner-top-left-shape", "superellipse(1.5)");
});

test("article actions, forms and embedded controls follow all five styles", async ({ page }) => {
  const { css } = await postcss([tailwind()]).process(readFileSync("app/globals.css", "utf8"), { from: "app/globals.css" });
  await page.setContent(`
    <button class="text-blue-700 rounded-md">Copy link</button>
    <button class="text-blue-700">Bookmark</button>
    <form class="ap-notify"><input class="rounded-lg"><button class="rounded-lg">Subscribe</button></form>
    <div class="active-document"><div class="active-doc">
      <div class="active-controls"><label class="active-input"><input type="number"></label></div>
      <button class="active-apply">Apply</button><button class="active-quiz-check">Check</button>
      <input type="radio" checked><input type="checkbox" checked>
    </div></div>`);
  await page.addStyleTag({ content: css });
  for (const path of ["node_modules/@vchernoy/active-runtime/style.css", "node_modules/@vchernoy/active-runtime/styles.css", "app/styles.css", "app/document-controls.css"]) {
    await page.addStyleTag({ path });
  }
  const smooth = await page.evaluate(() => CSS.supports("corner-shape", "superellipse(1.5)"));
  await expectRadius(page.locator("form input"), smooth ? 10.8 : 8);
  await expectRadius(page.locator(".active-apply"), smooth ? 11 : 8);
  for (const style of ["sketch", "brutal", "notebook", "chalkboard"]) {
    await page.evaluate(value => { document.documentElement.dataset.activeStyle = value; }, style);
    for (const property of ["border-top-left-radius", "background-color", "box-shadow"]) {
      const expected = await page.locator(".active-quiz-check").evaluate((el, name) => getComputedStyle(el).getPropertyValue(name), property);
      await expect(page.locator(".active-apply")).toHaveCSS(property, expected);
    }
    for (const type of ["radio", "checkbox"]) {
      await expect(page.locator(`input[type="${type}"]`)).toHaveCSS("appearance", "none");
    }
  }
  for (const action of await page.locator(".text-blue-700").all()) {
    await action.hover();
    await action.focus();
    await expect(action).toHaveCSS("color", "rgb(159, 194, 255)");
  }
});
