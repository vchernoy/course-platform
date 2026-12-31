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
  await page.addStyleTag({ path: "node_modules/@vchernoy/active-runtime/styles.css" });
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

test("article actions, forms and embedded controls follow all eight styles", async ({ page }) => {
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
  for (const path of ["node_modules/@vchernoy/active-runtime/style.css", "node_modules/@vchernoy/active-runtime/styles.css", "app/styles.css"]) {
    await page.addStyleTag({ path });
  }
  const smooth = await page.evaluate(() => CSS.supports("corner-shape", "superellipse(1.5)"));
  await expectRadius(page.locator("form input"), smooth ? 10.8 : 8);
  await expectRadius(page.locator(".active-apply"), smooth ? 11 : 8);
  for (const style of ["sketch", "brutal", "notebook", "chalkboard", "paper", "technical", "contrast"]) {
    await page.evaluate(value => { document.documentElement.dataset.activeStyle = value; }, style);
    for (const property of ["border-top-left-radius", "background-color", "box-shadow"]) {
      const expected = await page.locator(".active-quiz-check").evaluate((el, name) => getComputedStyle(el).getPropertyValue(name), property);
      await expect(page.locator(".active-apply")).toHaveCSS(property, expected);
    }
    const apply = page.locator(".active-apply");
    const fill = await apply.evaluate(el => getComputedStyle(el).backgroundColor);
    await apply.hover();
    await expect(apply).toHaveCSS("background-color", fill);
    await page.mouse.move(0, 0);
    for (const type of ["radio", "checkbox"]) {
      await expect(page.locator(`input[type="${type}"]`)).toHaveCSS("appearance", "none");
    }
  }
  await page.evaluate(() => { document.documentElement.dataset.activeStyle = "chalkboard"; });
  for (const action of await page.locator(".text-blue-700").all()) {
    await action.hover();
    await action.focus();
    await expect(action).toHaveCSS("color", "rgb(159, 194, 255)");
  }
});

test("learner settings persist all eight styles, dark mode and compact density independently", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/theme");
  const picker = page.getByRole("combobox", { name: "Style", exact: true });
  await expect(picker.locator("option")).toHaveCount(8);
  for (const style of ["plain", "sketch", "brutal", "notebook", "chalkboard", "paper", "technical", "contrast"]) {
    await picker.selectOption(style);
    await expect(page.locator(".active-toggle")).toHaveCSS("column-gap", "8px");
    await expect(page.locator(".active-toggle input")).toHaveCSS("margin-inline-end", "0px");
    if (style !== "plain") await expect(page.locator("details")).toHaveCSS("border-top-style", "solid");
  }
  await page.getByRole("button", { name: "Appearance and density" }).click();
  await page.getByRole("combobox", { name: "Appearance", exact: true }).selectOption("dark");
  await page.getByRole("combobox", { name: "Density", exact: true }).selectOption("compact");
  await page.getByRole("button", { name: "Done" }).click();
  await page.reload();
  await expect(picker).toHaveValue("contrast");
  await expect(page.locator("html")).toHaveAttribute("data-density", "compact");
  await expect(page.locator(".active-doc")).toHaveCSS("background-color", "rgb(0, 0, 0)");
  await expect(page.locator(".active-doc")).toHaveCSS("color", "rgb(255, 255, 255)");
  await page.getByText("Show details").click();
  await expect(page.getByRole("checkbox")).toBeChecked();
});

test("selected topic keeps the filled button colors on every surface", async ({ page }) => {
  await page.goto("/calculator-catalog-search");
  const selected = page.locator('button[data-topic][aria-pressed="true"]');
  const other = page.locator('button[data-topic][aria-pressed="false"]').first();
  await other.click();
  await expect(selected).toHaveAttribute("data-topic", "finance");
  // The outline changes by style, but the selected fill should keep Tailwind's blue.
  const blue = await page.evaluate(() => {
    const sample = document.createElement("span");
    sample.style.backgroundColor = "var(--color-blue-700)";
    document.body.append(sample);
    const color = getComputedStyle(sample).backgroundColor;
    sample.remove();
    return color;
  });
  for (const style of ["plain", "sketch", "brutal", "notebook", "chalkboard", "paper", "technical", "contrast"]) {
    await page.evaluate(value => {
      if (value === "plain") delete document.documentElement.dataset.activeStyle;
      else document.documentElement.dataset.activeStyle = value;
    }, style);
    await expect(selected).toHaveCSS("color", "rgb(255, 255, 255)");
    await expect(selected).toHaveCSS("background-color", blue);
    await expect(other).not.toHaveCSS("background-color", blue);
  }
});

test("dark announcements, live sessions and student messages keep readable text", async ({ page }) => {
  await page.goto("/theme");
  await page.evaluate(() => {
    document.body.classList.add("bg-zinc-50");
    document.body.insertAdjacentHTML("beforeend", `
      <section id="tints">
        <div class="bg-amber-50 text-zinc-800">Announcement<span class="text-amber-700">Draft</span></div>
        <div class="bg-sky-50 text-zinc-800">Live session<span class="text-zinc-600">Time</span></div>
        <div class="bg-sky-100 text-zinc-900">Message<span class="text-zinc-500">Date</span></div>
      </section>`);
  });
  for (const theme of ["system", "dark"]) {
    await page.emulateMedia({ colorScheme: theme === "system" ? "dark" : "light" });
    for (const style of ["plain", "sketch", "brutal", "paper", "technical", "contrast", "chalkboard"]) {
      const ratios = await page.locator("#tints").evaluate((root, { theme, style }) => {
        const data = document.documentElement.dataset;
        if (theme === "system") delete data.theme;
        else data.theme = theme;
        if (style === "plain") delete data.activeStyle;
        else data.activeStyle = style;
        // Composite translucent chalk tints over the board and convert CSS colors to sRGB.
        const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
        const luminance = (color: string) => {
          ctx.fillStyle = getComputedStyle(document.body).backgroundColor;
          ctx.fillRect(0, 0, 1, 1);
          ctx.fillStyle = color;
          ctx.fillRect(0, 0, 1, 1);
          const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, value => {
            const c = value / 255;
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        return Array.from(root.children).flatMap(panel => {
          const bg = luminance(getComputedStyle(panel).backgroundColor);
          return [panel, panel.firstElementChild!].map(text =>
            (luminance(getComputedStyle(text).color) + 0.05) / (bg + 0.05));
        });
      }, { theme, style });
      expect(Math.min(...ratios), theme + " " + style).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test("public style preferences work by keyboard on a narrow Russian page without sign-in", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/theme#ru");
  const style = page.getByRole("combobox", { name: "Стиль", exact: true });
  await style.selectOption("paper");
  await style.press("Tab");
  const open = page.getByRole("button", { name: "Оформление и плотность" });
  await expect(open).toBeFocused();
  await open.press("Enter");
  const density = page.getByRole("combobox", { name: "Плотность", exact: true });
  await density.selectOption("compact");
  await expect(density).toBeInViewport({ ratio: 1 });
  expect(await page.locator(".ap-preferences").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await density.press("Escape");
  await expect(open).toBeFocused();
  await page.reload();
  await expect(style).toHaveValue("paper");
  await expect(page.locator("html")).toHaveAttribute("data-density", "compact");
});
