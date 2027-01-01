import { expect, test } from "@playwright/test";

const key = "active-scenarios:v1:/persist-share:retire";
test("local names stay off the wire and snapshots survive a moved calculator", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: {
    async writeText(link: string) { document.body.dataset.copied = link; },
  } }));
  await page.goto("/persist-share");
  const block = page.getByTestId("b");
  const amount = block.locator('[data-active-input="principal"]');
  const title = block.getByText("My scenarios");
  const input = block.getByRole("textbox", { name: "Scenario name" });
  const save = block.getByText("Save a copy");
  const row = block.locator(".active-saved [role=group]");
  await amount.fill("20000");
  await title.click();
  await input.fill("Private <b>example</b>");
  await save.click();
  await expect(row.locator("bdi")).toHaveText("Private <b>example</b>");
  await expect(row.locator("b")).toHaveCount(0);
  await expect(page.getByTestId("a").locator(".active-saved [role=group]")).toHaveCount(0);
  await input.fill("Private <b>example</b>");
  await save.click();
  await expect(block.getByText(/unique name/)).toBeVisible();
  const label = "🌳".repeat(30);
  page.once("dialog", d => d.accept(label));
  await row.getByText("Rename").click();
  await expect(row.locator("bdi")).toHaveText(label);
  await page.goto("/persist-share?updated");
  await title.click();
  await expect(row.locator("bdi")).toHaveText(label);
  await amount.fill("40000");
  await row.getByText("Open").click();
  await expect(block.locator(".active-scenario")).toContainText("Recalculated results may differ");
  await expect(amount).toHaveValue("20000");
  await expect(page).toHaveURL(/persist-share\?updated$/);
  await block.getByText("Share this calculation").click();
  await block.getByText("Copy link with values").click();
  await expect(block.getByText("Link copied")).toBeVisible();
  const link = (await page.locator("body").getAttribute("data-copied"))!;
  expect(link).toContain("/persist-share#state=2.");
  const payload = Buffer.from(link.split("#state=2.")[1], "base64url").toString();
  expect(payload).toContain("20000");
  expect(payload).not.toContain(label);
  await amount.fill("55000");
  await block.getByText("Return to my values").click();
  await expect(amount).toHaveValue("40000");
  page.once("dialog", d => d.accept());
  await row.getByText("Delete").click();
  await expect(row).toHaveCount(0);
  expect(await page.evaluate(k => localStorage.getItem(k), key)).toBeNull();
  await page.reload();
  await expect(amount).toHaveValue("40000");
});

test("wrong ID, stale names and storage failures cannot replace current inputs", async ({ page }) => {
  await page.goto("/persist");
  await expect(page.getByText("My scenarios")).toHaveCount(0);
  await page.goto("/persist-share?duplicate");
  await expect(page.getByText("My scenarios")).toHaveCount(0);
  await page.goto("/persist-share");
  const block = page.getByTestId("b");
  const title = block.getByText("My scenarios");
  for (const [scenario, missing] of [["savings", false], ["retire", true]] as const) {
    const payload = ["/persist-share", "a".repeat(32), [["principal", 77000], ["rate", 3],
      [missing ? "renamed" : "years", 20]], scenario, "b".repeat(32)];
    const hash = "#state=2." + Buffer.from(JSON.stringify(payload)).toString("base64url");
    await page.evaluate(([k, h]) => localStorage.setItem(k, JSON.stringify([{ name: "test", hash: h }])), [key, hash]);
    await title.click();
    if (missing) {
      await block.getByText("Open", { exact: true }).click();
      await expect(block.getByText(/Incompatible scenario/)).toBeVisible();
    } else {
      await expect(block.getByText(/unavailable/)).toBeVisible();
    }
    await expect(block.locator('[data-active-input="principal"]')).toHaveValue("10000");
    await title.click();
  }
  await page.evaluate(() => Object.defineProperty(window, "localStorage", { get() { throw Error("blocked"); } }));
  await title.click();
  await expect(block.getByText("Save a copy")).toBeDisabled();
  await expect(block.getByText(/unavailable/)).toBeVisible();
});

test("saving is bounded and a stale tab does not silently overwrite a newer list", async ({ page }) => {
  await page.goto("/persist-share");
  const block = page.getByTestId("b");
  const save = block.getByText("Save a copy");
  const input = block.getByRole("textbox", { name: "Scenario name" });
  await block.getByText("My scenarios").click();
  for (let i = 0; i < 10; i++) {
    await input.fill("Trial " + i);
    await save.click();
  }
  await expect(save).toBeDisabled();
  await page.evaluate(k => localStorage.removeItem(k), key);
  page.once("dialog", d => d.accept());
  await block.getByText("Delete", { exact: true }).first().click();
  await expect(block.getByText(/List changed/)).toBeVisible();
  await expect(block.locator(".active-saved [role=group]")).toHaveCount(0);
});

test("opening a copy moves the focus to its note, and leaving it moves the focus back to the list", async ({ page }) => {
  await page.goto("/persist-share");
  const block = page.getByTestId("b");
  const title = block.locator(".active-saved summary");
  await title.click();
  await block.getByRole("textbox", { name: "Scenario name" }).fill("Trial");
  await block.getByText("Save a copy").click();
  await block.getByText("Open", { exact: true }).click();
  await expect(block.locator(".active-scenario")).toBeFocused();
  await expect(title).toHaveCount(0);
  await block.getByText("Return to my values").click();
  await expect(title).toBeFocused();
});
