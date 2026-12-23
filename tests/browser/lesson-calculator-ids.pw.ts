import { expect, test, type Page } from "@playwright/test";

// Calculators with an ID in a lesson (#294). `?blocks=savings:plan,gift` is the lesson's text: two
// kinds of calculators, in order, the first with the ID `plan`. `?user=` is the signed-in reader.
// React starts the calculators after the page's load event. Until then the author's HTML already shows
// 10000, and a calculator would still read, or drop, what a test writes to its key: wait for them.
const started = (page: Page) => page.locator("body[data-started]").waitFor();
const open = async (page: Page, blocks: string, user = "anna") => {
  await page.goto(`/persist-lesson?user=${user}&blocks=${blocks}`);
  await started(page);
};
const amount = (page: Page, block: string) => page.getByTestId(block).locator('[data-active-input="principal"]');
const key = (block: number | string, user = "anna") => `active-inputs:v1:u.${user}:/persist-lesson:${block}`;
const stored = (page: Page, k: string) => page.evaluate(name => localStorage.getItem(name), k);
/** The reader's browser holds only this. Written on a page without remembered calculators. */
const saveOnly = async (page: Page, k: string, values: Record<string, number>) => {
  await page.goto("/formatted-inputs");
  await page.evaluate(([name, entries]) => {
    localStorage.clear();
    localStorage.setItem(name, JSON.stringify({ version: 1, values: entries }));
  }, [k, Object.entries(values)] as const);
};
const fill = async (page: Page, block: string, value: string, k: string) => {
  await amount(page, block).fill(value);
  await expect.poll(() => stored(page, k)).toContain(value);
};

test("values follow the ID when calculators are moved, added and removed", async ({ page }) => {
  await open(page, "savings:plan,savings:retire");
  await fill(page, "plan", "11000", key("scenario:plan"));
  await fill(page, "retire", "22000", key("scenario:retire"));
  for (const blocks of ["savings:retire,savings:plan", "savings,gift,savings:retire,savings:new,savings:plan"]) {
    await open(page, blocks);
    await expect(amount(page, "plan")).toHaveValue("11000");
    await expect(amount(page, "retire")).toHaveValue("22000");
  }
  await expect(amount(page, "new")).toHaveValue("10000");
  await expect(amount(page, "block-0")).toHaveValue("10000");
  await open(page, "savings:retire");
  await expect(amount(page, "retire")).toHaveValue("22000");
  // A removed calculator that comes back finds its values.
  await open(page, "gift,savings:plan");
  await expect(amount(page, "plan")).toHaveValue("11000");
});

test("old values move to a new ID once; Reset doesn't bring them back", async ({ page }) => {
  await open(page, "gift,savings");
  await fill(page, "block-1", "33000", key(1));
  await open(page, "gift,savings:plan");
  await expect(amount(page, "plan")).toHaveValue("33000");
  expect(await stored(page, key(1))).toBeNull();
  await open(page, "savings:plan,gift");
  await expect(amount(page, "plan")).toHaveValue("33000");
  await page.getByTestId("plan").getByRole("button", { name: "Reset values" }).click();
  expect(await stored(page, key("scenario:plan"))).toBeNull();
  // An unnamed calculator saves at the position; the ID doesn't take it over later.
  await open(page, "savings");
  await fill(page, "block-0", "44000", key(0));
  await open(page, "savings:plan");
  await expect(amount(page, "plan")).toHaveValue("10000");
  expect(await stored(page, key(0))).toContain("44000");
});

test("with any doubt whose the old values are, the calculator starts from the author's", async ({ page }) => {
  const mine = { years: 12, principal: 33000, rate: 0 };
  await saveOnly(page, key(0), mine);
  await open(page, "savings:plan,savings"); // The same fields twice.
  await expect(amount(page, "plan")).toHaveValue("10000");
  await expect(amount(page, "block-1")).toHaveValue("10000");
  expect(await stored(page, key(0))).toContain("33000");

  await saveOnly(page, key(0), { principal: 33000, rate: 0 }); // Other fields.
  await open(page, "savings:plan");
  await expect(amount(page, "plan")).toHaveValue("10000");
  expect(await stored(page, key(0))).toContain("33000");

  await saveOnly(page, key(0), { ...mine, principal: -5 }); // A value the calculator doesn't take.
  await open(page, "savings:plan");
  await expect(amount(page, "plan")).toHaveValue("10000");
  await expect(page.getByTestId("plan").locator('[data-active-input="years"]')).toHaveValue("10");
  expect(await stored(page, key(0))).toContain("-5");
});

test("signing out and another reader on the same computer: nobody gets anybody else's values", async ({ page }) => {
  await open(page, "savings");
  await fill(page, "block-0", "11000", key(0));
  await open(page, "savings:plan", "boris");
  await expect(amount(page, "plan")).toHaveValue("10000");
  await fill(page, "plan", "22000", key("scenario:plan", "boris"));
  // Signing out, then the first reader again, without a page reload.
  const become = (user: string | null) => page.evaluate(detail => { window.dispatchEvent(new CustomEvent("test-user", { detail })); }, user);
  await become(null);
  await expect(amount(page, "plan")).toHaveValue("10000");
  await become("anna");
  await expect(amount(page, "plan")).toHaveValue("11000");
  await become("boris");
  await expect(amount(page, "plan")).toHaveValue("22000");
  expect(await stored(page, key("scenario:plan"))).toContain("11000");
});

test("calculators without an ID keep their keys, next to ones that have it", async ({ page }) => {
  await open(page, "savings,savings");
  await fill(page, "block-0", "11000", key(0));
  await fill(page, "block-1", "22000", key(1));
  await open(page, "savings,savings,savings:plan");
  await expect(amount(page, "block-0")).toHaveValue("11000");
  await expect(amount(page, "block-1")).toHaveValue("22000");
  await fill(page, "plan", "33000", key("scenario:plan"));
  await fill(page, "block-1", "23000", key(1));
  expect(await stored(page, key(0))).toContain("11000");
});

test("a lesson's IDs bring no sharing, named copies or links, and one ID twice saves nothing", async ({ page }) => {
  await open(page, "savings:plan");
  await expect(amount(page, "plan")).toHaveValue("10000");
  await expect(page.getByText(/Share this calculation|My scenarios/)).toHaveCount(0);
  const payload = ["/persist-lesson", "a".repeat(32), [["years", 10], ["principal", 20000], ["rate", 0]], "plan", "d".repeat(32)];
  await page.evaluate(h => { location.hash = h; }, "#state=2." + Buffer.from(JSON.stringify(payload)).toString("base64url"));
  await page.reload();
  await started(page);
  await expect(amount(page, "plan")).toHaveValue("10000");
  await expect(page.locator(".active-scenario")).toHaveCount(0);

  await page.evaluate(() => localStorage.clear());
  await open(page, "savings:plan,savings:plan");
  await amount(page, "plan").first().fill("12000");
  await expect(amount(page, "plan").last()).toHaveValue("10000");
  await open(page, "savings:plan");
  await expect(amount(page, "plan")).toHaveValue("10000");
});
