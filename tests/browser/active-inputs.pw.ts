import { expect, test } from "@playwright/test";

const ARRAY_NOTICE = "Selections in this group reset on reload.";
const DEPOSIT = { name: "Deposit (starts at 10,000.00)", exact: true } as const;

test("remembers reader inputs per block across reloads, and Reset brings the author's values back", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto("/persist");
  const a = page.getByTestId("a"), b = page.getByTestId("b");
  const depositA = a.getByRole("spinbutton", DEPOSIT);
  await expect(depositA).toHaveValue("10000");
  await expect(a.getByRole("button", { name: "Reset values" })).toBeHidden();

  await depositA.fill("20000");
  await expect(a.locator("output").last()).toHaveText("43,178.50");
  await expect(a.getByRole("button", { name: "Reset values" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("active-inputs:v1:/persist:0"))).toContain("20000");

  await page.reload();
  await expect(depositA).toHaveValue("20000");
  await expect(a.locator("output").last()).toHaveText("43,178.50");
  // The other block on the page keeps its own values.
  await expect(b.getByRole("spinbutton", DEPOSIT)).toHaveValue("10000");

  await a.getByRole("button", { name: "Reset values" }).click();
  await expect(depositA).toHaveValue("10000");
  await expect(a.getByRole("button", { name: "Reset values" })).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem("active-inputs:v1:/persist:0"))).toBeNull();
  await page.reload();
  await expect(depositA).toHaveValue("10000");
  expect(errors).toEqual([]);
});

test("ignores saved values that no longer fit and works without storage", async ({ page }) => {
  await page.goto("/persist");
  await page.evaluate(() => {
    localStorage.setItem("active-inputs:v1:/persist:0", JSON.stringify({ version: 1, values: [["principal", -5], ["nosuch", 1]] }));
    localStorage.setItem("active-inputs:v1:/persist:1", "not json");
  });
  await page.reload();
  await expect(page.getByTestId("a").getByRole("spinbutton", DEPOSIT)).toHaveValue("10000");
  await expect(page.getByTestId("b").getByRole("spinbutton", DEPOSIT)).toHaveValue("10000");

  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", { get() { throw new Error("blocked"); } });
  });
  await page.reload();
  const deposit = page.getByTestId("a").getByRole("spinbutton", DEPOSIT);
  await deposit.fill("15000");
  await expect(page.getByTestId("a").getByRole("button", { name: "Reset values" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("another tab of the same page follows the saved values", async ({ context }) => {
  const one = await context.newPage(), two = await context.newPage();
  await one.goto("/persist");
  await two.goto("/persist");
  await one.getByTestId("a").getByRole("spinbutton", DEPOSIT).fill("30000");
  await expect(two.getByTestId("a").getByRole("spinbutton", DEPOSIT)).toHaveValue("30000");
  await expect(two.getByTestId("b").getByRole("spinbutton", DEPOSIT)).toHaveValue("10000");
});

test("numeric checkboxes persist across reloads and reset to their authored defaults", async ({ page }) => {
  await page.goto("/persist-numeric-checks");
  const block = page.getByTestId("a");
  const wrap = block.getByRole("checkbox", { name: "Gift wrap" });
  const ship = block.getByRole("checkbox", { name: "Ship to my address" });
  const reset = block.getByRole("button", { name: "Reset values" });
  await wrap.check();
  await ship.uncheck();
  await expect(reset).toBeVisible();
  await expect(block.getByText(ARRAY_NOTICE)).toHaveCount(0);
  const key = "active-inputs:v1:/persist-numeric-checks:0";
  await expect.poll(() => page.evaluate((k) => {
    const saved = localStorage.getItem(k);
    return saved && Object.fromEntries(JSON.parse(saved).values);
  }, key)).toEqual({ wrap: 1, ship: 0 });
  await page.reload();
  await expect(wrap).toBeChecked();
  await expect(ship).not.toBeChecked();
  await reset.click();
  await expect(wrap).not.toBeChecked();
  await expect(ship).toBeChecked();
  await expect(reset).toBeHidden();
  expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBeNull();
});

test("a mixed block restores numeric and array checkboxes", async ({ page }) => {
  await page.goto("/persist-mixed-checks");
  const block = page.getByTestId("a");
  const wrap = block.getByRole("checkbox", { name: "Gift wrap" });
  const extras = block.getByRole("group", { name: "Extras" });
  const delivery = extras.getByRole("checkbox", { name: "Delivery" });
  const insurance = extras.getByRole("checkbox", { name: "Insurance" });
  await expect(extras).toHaveAccessibleDescription("");
  await expect(extras.getByText(ARRAY_NOTICE)).toHaveCount(0);
  await expect(wrap).toHaveAccessibleDescription("");
  await wrap.check();
  await insurance.check();
  const key = "active-inputs:v1:/persist-mixed-checks:0";
  await expect.poll(() => page.evaluate(k => localStorage.getItem(k), key))
    .toContain("[10,20]");
  await page.reload();
  await expect(block.getByText(ARRAY_NOTICE)).toHaveCount(0);
  await expect(wrap).toBeChecked();
  await expect(delivery).toBeChecked();
  await expect(insurance).toBeChecked();
  await block.getByRole("button", { name: "Reset values" }).click();
  await expect(wrap).not.toBeChecked();
  await expect(delivery).toBeChecked();
  await expect(insurance).not.toBeChecked();
  expect(await page.evaluate(k => localStorage.getItem(k), key)).toBeNull();
});

test("multiple selections persist alongside both scalar inputs", async ({ page }) => {
  await page.goto("/persist-lists");
  const block = page.getByTestId("a");
  const extras = block.getByRole("listbox", { name: "Extras", exact: true });
  const qty = block.getByRole("listbox", { name: "Quantity", exact: true });
  const reset = block.getByRole("button", { name: "Reset values" });
  const total = block.locator("output");
  await expect(extras).toHaveAccessibleDescription("");
  await expect(qty).toHaveAccessibleDescription("");
  await expect(block.getByText(ARRAY_NOTICE)).toHaveCount(0);
  await expect(extras.getByText(ARRAY_NOTICE)).toHaveCount(0);
  await extras.selectOption(["10", "20"]);
  await expect(total).toHaveText("132");
  await expect(reset).toBeVisible();
  await block.getByRole("button", { name: "Swap" }).click();
  await expect(qty).toHaveValue("2");
  await expect(total).toHaveText("231");
  await expect.poll(() => page.evaluate(() => {
    const saved = localStorage.getItem("active-inputs:v1:/persist-lists:0");
    return saved && Object.fromEntries(JSON.parse(saved).values);
  })).toEqual({ qty: 2, fee: 1, extras: [10, 20] });
  await page.reload();
  await expect(qty).toHaveValue("2");
  await expect(extras).toHaveValues(["10", "20"]);
  await expect(total).toHaveText("231");
  await extras.selectOption(["20"]);
  await reset.click();
  await expect(qty).toHaveValue("1");
  await expect(extras).toHaveValues(["10"]);
  await expect(total).toHaveText("112");
  await expect(reset).toBeHidden();
});

test("checkbox-only edits expose Reset and restore the authored selection", async ({ page }) => {
  await page.goto("/persist-checks");
  const block = page.getByTestId("a");
  const reset = block.getByRole("button", { name: "Reset values" });
  const delivery = block.getByRole("checkbox", { name: "Delivery" });
  await expect(delivery).toBeChecked();
  await expect(reset).toBeHidden();
  await delivery.uncheck();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("active-inputs:v1:/persist-checks:0"))).toContain("[]");
  await page.reload();
  await expect(delivery).not.toBeChecked();
  await expect(reset).toBeVisible();
  await expect(block.getByText(ARRAY_NOTICE)).toHaveCount(0);
  await reset.click();
  await expect(delivery).toBeChecked();
  await expect(reset).toBeHidden();
});

test("legacy snapshots discard a stale number for an array", async ({ page }) => {
  await page.goto("/persist-mixed");
  const key = "active-inputs:v1:/persist-mixed:0";
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ version: 1, values: [["qty", 3], ["extras", 20]] })), key);
  await page.reload();
  const block = page.getByTestId("a");
  const qty = block.getByRole("spinbutton", { name: "Quantity" });
  const insurance = block.getByRole("checkbox", { name: "Insurance" });
  await expect(qty).toHaveValue("3");
  await expect(insurance).not.toBeChecked();
  await expect(block.getByText(ARRAY_NOTICE)).toHaveCount(0);
  await insurance.check();
  await qty.fill("7");
  await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), key)).toContain("[10,20]");
  await page.reload();
  await expect(qty).toHaveValue("7");
  await expect(insurance).toBeChecked();
});

test("reset in another tab restores numeric and array inputs", async ({ context }) => {
  const one = await context.newPage(), two = await context.newPage();
  await one.goto("/persist-mixed");
  await two.goto("/persist-mixed");
  const remote = one.getByTestId("a"), local = two.getByTestId("a");
  const qty = local.getByRole("spinbutton", { name: "Quantity" });
  await remote.getByRole("spinbutton", { name: "Quantity" }).fill("9");
  await expect(qty).toHaveValue("9");
  const insurance = local.getByRole("checkbox", { name: "Insurance" });
  await insurance.check();
  await insurance.blur();
  await remote.getByRole("button", { name: "Reset values" }).click();
  await expect(qty).toHaveValue("2");
  await expect(insurance).not.toBeChecked();
  await expect(local.getByRole("button", { name: "Reset values" })).toBeHidden();
});

test("a checkbox-only edit cannot flush a stale number over a newer snapshot", async ({ page }) => {
  await page.goto("/persist-mixed");
  const insurance = page.getByTestId("a").getByRole("checkbox", { name: "Insurance" });
  await expect(insurance).toBeVisible();
  // A newer value exists in storage while this tab still shows the default quantity.
  const key = "active-inputs:v1:/persist-mixed:0";
  const latest = JSON.stringify({ version: 1, values: [["qty", 9]] });
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [key, latest]);
  await insurance.check();
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  expect(await page.evaluate((k) => Object.fromEntries(JSON.parse(localStorage.getItem(k)!).values), key))
    .toEqual({ qty: 9, extras: [10, 20] });
});

test("a nested record changed by apply survives cross-tab sync and reload", async ({ context }) => {
  const one = await context.newPage(), two = await context.newPage();
  await one.goto("/persist-record");
  await two.goto("/persist-record");
  const a = one.getByTestId("a"), b = two.getByTestId("a");
  await expect(b.locator("output")).toHaveText("3");
  await a.getByRole("button", { name: "Move" }).click();
  await expect(b.locator("output")).toHaveText("12");
  await two.reload();
  await expect(b.locator("output")).toHaveText("12");
  await b.getByRole("button", { name: "Reset values" }).click();
  await expect(b.locator("output")).toHaveText("3");
  await expect(b.getByRole("button", { name: "Reset values" })).toBeHidden();
});

test("a failed save retains the previous edit for the next successful write", async ({ page }) => {
  await page.goto("/persist-mixed");
  const block = page.getByTestId("a");
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (!key.startsWith("active-inputs:")) return original.call(this, key, value);
      Storage.prototype.setItem = original;
      throw new DOMException("Full", "QuotaExceededError");
    };
  });
  await block.getByRole("spinbutton", { name: "Quantity" }).fill("5");
  const notice = block.getByText("Could not save this block.", { exact: false });
  await expect(notice).toBeVisible();
  await block.getByRole("checkbox", { name: "Insurance" }).check();
  await expect(notice).toHaveCount(0);
  await page.reload();
  await expect(block.getByRole("spinbutton", { name: "Quantity" })).toHaveValue("5");
  await expect(block.getByRole("checkbox", { name: "Insurance" })).toBeChecked();
});

test("on a Russian page Reset and the message about a failed save are in Russian", async ({ page }) => {
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => { throw new DOMException("Full", "QuotaExceededError"); };
  });
  await page.goto("/persist?ru");
  const a = page.getByTestId("a");
  const deposit = a.getByRole("spinbutton", DEPOSIT);
  await deposit.fill("20000");
  const notice = a.getByText("Не удалось сохранить значения. При перезагрузке страницы изменения могут пропасть.");
  await expect(notice).toBeVisible();
  await a.getByRole("button", { name: "Сбросить значения" }).click();
  await expect(deposit).toHaveValue("10000");
  await expect(notice).toHaveCount(0);
});

test("text and ordered records survive a reload and reset together", async ({ page }) => {
  await page.goto("/persist-text");
  const a = page.getByTestId("a");
  const key = "active-inputs:v1:/persist-text:0";
  await a.getByRole("button", { name: "Add", exact: true }).click();
  await expect.poll(() => page.evaluate(k => localStorage.getItem(k), key)).toContain('"version":3');
  await page.reload();
  await expect(a.locator("output")).toHaveText(["SPY", "2"]);
  await expect(a.locator("tbody th")).toHaveText(["Фонд 😀", "Фонд 😀"]);
  await expect(a.locator("tbody td")).toHaveText(["2", "3"]);
  await expect(page.getByTestId("b").locator("output")).toHaveText(["VOO", "0"]);
  await a.getByRole("button", { name: "Reset values" }).click();
  await expect(a.locator("output")).toHaveText(["VOO", "0"]);
  await expect(a.locator("tbody tr")).toHaveCount(0);
  expect(await page.evaluate(k => localStorage.getItem(k), key)).toBeNull();
});

test("a moved page migrates accepted values per block, prefers canonical values and resets both keys", async ({ page }) => {
  await page.goto("/persist");
  await page.evaluate(() => {
    const snapshot = (principal: number) => JSON.stringify({ version: 1, values: [["principal", principal]] });
    localStorage.setItem("active-inputs:v1:/persist:0", JSON.stringify({
      version: 1, values: [["principal", 19000], ["rate", -1], ["obsolete", 8]],
    }));
    localStorage.setItem("active-inputs:v1:/persist:1", snapshot(21000));
    localStorage.setItem("active-inputs:v1:/persist-moved:1", snapshot(31000));
  });
  await page.goto("/persist-moved?ref=abc#section");
  const a = page.getByTestId("a"), b = page.getByTestId("b");
  await expect(a.getByRole("spinbutton", DEPOSIT)).toHaveValue("19000");
  await expect(b.getByRole("spinbutton", DEPOSIT)).toHaveValue("31000");
  const migrated = await page.evaluate(() => JSON.parse(localStorage.getItem("active-inputs:v1:/persist-moved:0")!));
  expect(Object.fromEntries(migrated.values)).toEqual({ principal: 19000, rate: 8, years: 10 });
  expect(await page.evaluate(() => localStorage.getItem("active-inputs:v1:/persist:0"))).toBeNull();

  await b.getByRole("button", { name: "Reset values" }).click();
  await page.reload();
  await expect(a.getByRole("spinbutton", DEPOSIT)).toHaveValue("19000");
  await expect(b.getByRole("spinbutton", DEPOSIT)).toHaveValue("10000");
  expect(await page.evaluate(() => localStorage.getItem("active-inputs:v1:/persist:1"))).toBeNull();
});

test("a failed migration keeps the source and retries untouched values on the next edit", async ({ page }) => {
  await page.goto("/persist");
  await page.evaluate(() => localStorage.setItem("active-inputs:v1:/persist:0",
    JSON.stringify({ version: 1, values: [["principal", 22000], ["years", 12]] })));
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "active-inputs:v1:/persist-moved:0" && !sessionStorage.getItem("allow-writes")) {
        throw new DOMException("Full", "QuotaExceededError");
      }
      original.call(this, key, value);
    };
  });
  await page.goto("/persist-moved");
  const a = page.getByTestId("a");
  await expect(a.getByRole("spinbutton", DEPOSIT)).toHaveValue("22000");
  await expect(a.getByText("Could not save this block.", { exact: false })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("active-inputs:v1:/persist:0"))).toContain("22000");
  await page.evaluate(() => sessionStorage.setItem("allow-writes", "1"));
  await a.getByRole("spinbutton", DEPOSIT).fill("23000");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("active-inputs:v1:/persist-moved:0"))).toContain("23000");
  await page.reload();
  await expect(a.getByRole("spinbutton", { name: "Years" })).toHaveValue("12");
  expect(await page.evaluate(() => localStorage.getItem("active-inputs:v1:/persist:0"))).toBeNull();
});


test("a single calculator group owns Reset through reload and cross-tab remount", async ({ context }) => {
  const one = await context.newPage(), two = await context.newPage();
  await one.goto("/persist-single-group");
  await two.goto("/persist-single-group");
  const a = one.getByTestId("a"), b = two.getByTestId("a");
  const group = b.getByRole("group", { name: "Calculator" });
  const reset = group.locator("button[data-active-reset]");
  const field = (block: typeof a) => block.getByRole("spinbutton", { name: "Principal" });
  await expect(reset).toHaveCount(1);
  await expect(reset).toBeHidden();
  await field(a).fill("20000");
  await field(a).blur();
  await expect(field(b)).toHaveValue("20000");
  await expect(reset).toBeVisible();
  await two.reload();
  await expect(reset).toBeVisible();
  await expect(field(b)).toHaveValue("20000");
  await reset.click();
  await expect(field(a)).toHaveValue("10000");
  await expect(field(b)).toHaveValue("10000");
  await expect(reset).toBeHidden();
  expect(await two.evaluate(() => localStorage.getItem("active-inputs:v1:/persist-single-group:0"))).toBeNull();
});

for (const path of ["/persist-multiple-groups", "/persist-outside-group"]) {
  test(path + " keeps the whole-document Reset outside its groups", async ({ page }) => {
    await page.goto(path);
    const block = page.getByTestId("a");
    await block.getByRole("spinbutton", { name: "Principal" }).fill("21000");
    await block.getByRole("spinbutton", { name: "Years" }).fill("20");
    const reset = block.getByRole("button", { name: "Reset values" });
    await expect(reset).toBeVisible();
    await expect(block.locator("fieldset.active-controls .active-inputs-reset")).toHaveCount(0);
    await expect(block.locator(".active-doc + .active-inputs-reset")).toHaveCount(1);
    await reset.click();
    await expect(block.getByRole("spinbutton", { name: "Principal" })).toHaveValue("10000");
    await expect(block.getByRole("spinbutton", { name: "Years" })).toHaveValue("10");
  });
}
