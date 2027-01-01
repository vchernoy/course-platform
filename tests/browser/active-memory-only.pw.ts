import { expect, test } from "@playwright/test";
import { inputsKey, serializeSnapshot } from "../../lib/active-inputs";
import { scenarioLink } from "../../lib/active-scenario";

for (const compact of [false, true]) {
  test(`memory-only ${compact ? "compact" : "full"} ignores old state and leaves ordinary neighbors intact`, async ({ page, context }) => {
    const path = compact ? "/persist-memory-compact" : "/persist-memory";
    const url = path + (compact ? "?ru" : "");
    const field = compact ? "principal" : "amount";
    const oldKeys = [inputsKey(path, "temporary"), inputsKey(path, 1), inputsKey("/persist-old-memory", "temporary"),
      inputsKey("/persist-old-memory", 1), `active-scenarios:v1:${path}:temporary`];
    const snapshot = serializeSnapshot(new Map([[field, 87654]]))!;
    await page.goto(url);
    await page.locator("body[data-started]").waitFor();
    await page.evaluate(({ oldKeys, snapshot, after }) => {
      for (const key of oldKeys) localStorage.setItem(key, snapshot);
      localStorage.setItem(after, JSON.stringify({version: 1, values: [["amount", 54545]]}));
    }, {oldKeys, snapshot, after: inputsKey(path, 2)});
    await page.addInitScript(() => {
      const calls: string[] = [];
      Object.assign(window, { memoryStorageCalls: calls });
      for (const method of ["getItem", "setItem", "removeItem"] as const) {
        const original = Storage.prototype[method];
        Object.defineProperty(Storage.prototype, method, { value: function (key: string, value?: string) {
          calls.push(key);
          return Reflect.apply(original, this, method === "setItem" ? [key, value] : [key]);
        } });
      }
    });
    const shared = scenarioLink("http://127.0.0.1:4317", path, "f".repeat(32), new Map([[field, 98765]]),
      { scenario: "temporary", article: "d".repeat(32) })!;
    await page.goto(url + new URL(shared).hash);
    // Same-path fragment navigation need not load a new document.
    await page.reload();
    await page.locator("body[data-started]").waitFor();
    const outgoing: string[] = [];
    page.on("request", request => outgoing.push(request.url() + (request.postData() ?? "")));
    const memory = page.getByTestId("memory");
    const input = memory.locator(`[data-active-input="${field}"]`);
    await expect(input).toHaveValue(/^(10,?000)$/);
    await expect(page.getByTestId("after").locator('[data-active-input="amount"]')).toHaveValue(/^(54,?545)$/);
    await expect(memory.locator(".active-share, [data-scenario-revision], [data-active-persist], [data-active-local-remember]")).toHaveCount(0);
    await expect(page.getByTestId("named").locator(".active-share")).toHaveCount(1);
    // A legacy link without an ID must not apply memory-only values to the
    // ordinary root even if both blocks share a revision.
    const legacy = scenarioLink("http://127.0.0.1:4317", path, "f".repeat(32), new Map([["amount", 98765], ["years", 30]]))!;
    await page.evaluate(hash => { location.hash = hash; }, new URL(legacy).hash);
    await expect(page.getByTestId("named").locator('[data-active-input="amount"]')).toHaveValue(/^(10,?000)$/);
    const other = await context.newPage();
    await other.goto(url);
    await other.locator("body[data-started]").waitFor();
    await input.fill("43210");
    await input.blur();
    await expect(input).toHaveValue(/^(43,?210)$/);
    await page.waitForTimeout(600);
    // A new hash from the page never contains the edit; a different reader
    // scope also cannot inherit values from this in-memory instance.
    expect(page.url()).not.toContain("43210");
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("test-user", { detail: "different-synthetic-reader" })));
    await expect(input).toHaveValue(/^(10,?000)$/);
    await input.fill("43210");
    await input.blur();
    const reset = memory.locator("[data-active-reset]");
    await expect(reset).toBeVisible();
    if (compact) await expect(memory.locator("fieldset.active-controls [data-active-reset]")).toHaveCount(1);
    await expect(other.getByTestId("memory").locator(`[data-active-input="${field}"]`)).toHaveValue(/^(10,?000)$/);
    await reset.click();
    await expect(input).toHaveValue(/^(10,?000)$/);
    await input.fill("43210");
    await input.blur();
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
    await expect(input).toHaveValue(/^(10,?000)$/);
    const calls = await page.evaluate(() => (window as unknown as { memoryStorageCalls: string[] }).memoryStorageCalls);
    expect(calls.filter(key => oldKeys.includes(key))).toEqual([]);
    expect(outgoing.filter(value => value.includes("43210"))).toEqual([]);
    await page.reload();
    await expect(input).toHaveValue(/^(10,?000)$/);
    const unchanged = await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), oldKeys);
    expect(unchanged).toEqual(oldKeys.map(() => snapshot));
    await other.close();
  });
}


test("duplicate IDs cannot restore or share and memory-only works without storage", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", { get() { throw new Error("synthetic blocked storage"); } });
  });
  await page.goto("/persist-memory?duplicate");
  await page.locator("body[data-started]").waitFor();
  await expect(page.getByTestId("named").locator(".active-share")).toHaveCount(0);
  const root = page.getByTestId("memory");
  const input = root.locator('[data-active-input="amount"]');
  await input.fill("12345");
  await input.blur();
  await expect(input).toHaveValue("12,345");
  await root.locator("[data-active-reset]").click();
  await expect(input).toHaveValue("10,000");
});


test("unnamed equal-revision block cannot offer a refused v1 link but still remembers values", async ({ page }) => {
  const path = "/persist-memory";
  const url = path + "?unnamed-collision";
  const legacy = scenarioLink("http://127.0.0.1:4317", path, "f".repeat(32),
    new Map([["amount", 98765], ["years", 30]]))!;
  await page.goto(url + new URL(legacy).hash);
  await page.locator("body[data-started]").waitFor();
  const before = page.getByTestId("before");
  const memory = page.getByTestId("memory");
  const named = page.getByTestId("named");
  // There is just one remembering block with this revision; the memory-only
  // reservation alone must prevent the broken v1 share affordance.
  await expect(before.locator('[data-scenario-revision]')).toHaveAttribute("data-scenario-revision", "f".repeat(32));
  await expect(memory.locator('[data-memory-revision]')).toHaveAttribute("data-memory-revision", "f".repeat(32));
  await expect(page.locator('[data-scenario-revision="' + "f".repeat(32) + '"]')).toHaveCount(1);
  await expect(before.locator(".active-share")).toHaveCount(0);
  await expect(named.locator(".active-share")).toHaveCount(1);
  const input = before.locator('[data-active-input="amount"]');
  await expect(input).toHaveValue("10,000");
  await input.fill("23456");
  await input.blur();
  await expect(input).toHaveValue("23,456");
  await expect.poll(() => page.evaluate(key => localStorage.getItem(key), inputsKey(path, 0))).toContain("23456");
  await page.reload();
  await expect(input).toHaveValue("23,456");
  await expect(before.locator(".active-share")).toHaveCount(0);
  await before.locator("[data-active-reset]").click();
  await expect(input).toHaveValue("10,000");
  await expect.poll(() => page.evaluate(key => localStorage.getItem(key), inputsKey(path, 0))).toBeNull();
});
