import { expect, test, type Page } from "@playwright/test";

// Calculator values belong to one reader, not to the browser (#334). `?user=` is the server's scope.
const amount = (page: Page, block = "a") => page.getByTestId(block).locator('[data-active-input="principal"]');
const stored = (page: Page, key: string) => page.evaluate(k => localStorage.getItem(k), key);
const become = (page: Page, user: string | null) =>
  page.evaluate(detail => { window.dispatchEvent(new CustomEvent("test-user", { detail })); }, user);
/** Opens a page and waits until its calculators have started: a value filled in before that is lost. */
async function open(page: Page, url: string) {
  await page.goto(url);
  await page.locator("body[data-started]").waitFor();
}

test("two people on one browser, and the same page signed out, each keep their own values", async ({ page }) => {
  await open(page, "/persist");
  await amount(page).fill("11000");
  await expect.poll(() => stored(page, "active-inputs:v1:/persist:0")).toContain("11000");

  // Signing in starts from the author's values: whose the older ones are isn't known.
  await open(page, "/persist?user=anna");
  await expect(amount(page)).toHaveValue("10000");
  await amount(page).fill("22000");
  await expect.poll(() => stored(page, "active-inputs:v1:u.anna:/persist:0")).toContain("22000");

  await open(page, "/persist?user=boris");
  await expect(amount(page)).toHaveValue("10000");
  await amount(page).fill("33000");
  await expect.poll(() => stored(page, "active-inputs:v1:u.boris:/persist:0")).toContain("33000");
  await page.getByTestId("a").getByRole("button", { name: "Reset values" }).click();
  expect(await stored(page, "active-inputs:v1:u.boris:/persist:0")).toBeNull();

  await open(page, "/persist?user=anna");
  await expect(amount(page)).toHaveValue("22000");
  await open(page, "/persist");
  await expect(amount(page)).toHaveValue("11000");
});

test("switching accounts without a reload saves a pending edit for its author only", async ({ page }) => {
  await open(page, "/persist-share?user=anna");
  await page.getByTestId("b").getByText("My scenarios").click();
  await page.getByTestId("b").getByRole("textbox", { name: "Scenario name" }).fill("Anna's plan");
  await page.getByTestId("b").getByText("Save a copy").click();
  await expect(page.getByTestId("b").locator(".active-saved bdi")).toHaveText("Anna's plan");
  await amount(page).fill("22000");
  await become(page, "boris"); // Within the save delay.
  await expect(amount(page)).toHaveValue("10000");
  expect(await stored(page, "active-inputs:v1:u.anna:/persist-share:scenario:savings")).toContain("22000");
  await page.getByTestId("b").getByText("My scenarios").click();
  await expect(page.getByTestId("b").getByText("Save a copy")).toBeEnabled();
  await expect(page.getByTestId("b").locator(".active-saved bdi")).toHaveCount(0);

  await amount(page).fill("33000");
  await become(page, null);
  await expect(amount(page)).toHaveValue("10000");
  await become(page, "anna");
  await expect(amount(page)).toHaveValue("22000");
  await page.getByTestId("b").getByText("My scenarios").click();
  await expect(page.getByTestId("b").locator(".active-saved bdi")).toHaveText("Anna's plan");
  await become(page, "boris");
  await expect(amount(page)).toHaveValue("33000");
  expect((await page.evaluate(() => Object.keys(localStorage))).sort()).toEqual([
    "active-inputs:v1:u.anna:/persist-share:scenario:savings",
    "active-inputs:v1:u.boris:/persist-share:scenario:savings",
    "active-scenarios:v1:u.anna:/persist-share:retire",
  ]);
});

test("a shared link still comes before a signed-in reader's values and is saved only for them", async ({ page }) => {
  await open(page, "/persist-share?user=anna");
  await amount(page, "b").fill("30000");
  const mine = "active-inputs:v1:u.anna:/persist-share:scenario:retire";
  await expect.poll(() => stored(page, mine)).toContain("30000");
  const payload = ["/persist-share", "b".repeat(32), [["years", 10], ["principal", 20000], ["rate", 0]], "retire", "d".repeat(32)];
  const hash = "#state=2." + Buffer.from(JSON.stringify(payload)).toString("base64url");
  await page.evaluate(h => { location.hash = h; }, hash);
  await expect(amount(page, "b")).toHaveValue("20000");
  expect(await stored(page, mine)).toContain("30000");
  // The link stays in charge for whoever signs in next; temporary edits don't pass to them.
  await amount(page, "b").fill("25000");
  await become(page, "boris");
  await expect(amount(page, "b")).toHaveValue("20000");
  page.once("dialog", d => d.accept());
  await page.getByTestId("b").getByText("Save as my values").click();
  await expect(page.locator(".active-scenario")).toHaveCount(0);
  expect(await stored(page, "active-inputs:v1:u.boris:/persist-share:scenario:retire")).toContain("20000");
  expect(await stored(page, mine)).toContain("30000");
  expect(await stored(page, "active-inputs:v1:/persist-share:scenario:retire")).toBeNull();
});

test("a moved page brings along the reader's own values only", async ({ page }) => {
  await open(page, "/persist");
  await page.evaluate(() => {
    const snapshot = (principal: number) => JSON.stringify({ version: 1, values: [["principal", principal]] });
    localStorage.setItem("active-inputs:v1:/persist:0", snapshot(11000));
    localStorage.setItem("active-inputs:v1:/persist:1", snapshot(12000));
    localStorage.setItem("active-inputs:v1:u.anna:/persist:0", snapshot(22000));
  });
  await open(page, "/persist-moved?user=anna");
  await expect(amount(page)).toHaveValue("22000");
  await expect(amount(page, "b")).toHaveValue("10000");
  await expect.poll(() => stored(page, "active-inputs:v1:u.anna:/persist-moved:0")).toContain("22000");
  expect(await stored(page, "active-inputs:v1:u.anna:/persist:0")).toBeNull();
  expect(await stored(page, "active-inputs:v1:/persist:0")).toContain("11000");
  expect(await stored(page, "active-inputs:v1:/persist:1")).toContain("12000");
});

test("blocked storage keeps a signed-in reader's calculator working, and nothing passes to the next one", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", { get() { throw new Error("blocked"); } });
  });
  await open(page, "/persist?user=anna");
  await amount(page).fill("22000");
  await expect(page.getByTestId("a").getByText("Could not save this block.", { exact: false })).toBeVisible();
  await become(page, "boris");
  await expect(amount(page)).toHaveValue("10000");
  await amount(page).fill("15000");
  await expect(page.getByTestId("a").getByRole("button", { name: "Reset values" })).toBeVisible();
  expect(errors).toEqual([]);
});
