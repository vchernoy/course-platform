import { expect, test } from "@playwright/test";
import { inputsKey, serializeSnapshot } from "../../lib/active-inputs";
import { optInKey, optInRevokedKey } from "../../lib/active-opt-in";
import { scenarioLink } from "../../lib/active-scenario";

for (const compact of [false, true]) {
  test(`local opt-in ${compact ? "compact Russian" : "full English"} defaults off, remembers only by consent, revokes across tabs`, async ({ page, context }) => {
    const path = compact ? "/persist-memory-compact" : "/persist-memory";
    const url = path + "?opt-in" + (compact ? "&ru" : "");
    const field = compact ? "principal" : "amount";
    const oldKeys = [inputsKey(path, "temporary"), inputsKey("/persist-old-memory", "temporary"),
      `active-scenarios:v1:${path}:temporary`, "active-scenarios:v1:/persist-old-memory:temporary"];
    const positional = inputsKey(path, 1);
    const neighbor = inputsKey(path, 2);
    const key = optInKey(path, "temporary");
    const snapshot = serializeSnapshot(new Map([[field, 87654]]))!;
    await page.goto(url);
    await page.locator("body[data-started]").waitFor();
    await page.evaluate(({ oldKeys, positional, neighbor, snapshot }) => {
      for (const k of [...oldKeys, positional]) localStorage.setItem(k, snapshot);
      localStorage.setItem(neighbor, JSON.stringify({version: 1, values: [["amount", 54545]]}));
    }, { oldKeys, positional, neighbor, snapshot });
    await page.addInitScript(() => {
      const calls: { method: string; key: string }[] = [];
      Object.assign(window, { optInStorageCalls: calls });
      for (const method of ["getItem", "setItem", "removeItem"] as const) {
        const original = Storage.prototype[method];
        Object.defineProperty(Storage.prototype, method, { value: function (key: string, value?: string) {
          calls.push({ method, key });
          return Reflect.apply(original, this, method === "setItem" ? [key, value] : [key]);
        } });
      }
    });
    const shared = scenarioLink("http://127.0.0.1:4317", path, "f".repeat(32), new Map([[field, 98765]]),
      { scenario: "temporary", article: "d".repeat(32) })!;
    await page.goto(url + new URL(shared).hash);
    await page.reload();
    await page.locator("body[data-started]").waitFor();
    const outgoing: string[] = [];
    page.on("request", r => outgoing.push(r.url() + (r.postData() ?? "")));
    const memory = page.getByTestId("memory");
    const input = memory.locator(`[data-active-input="${field}"]`);
    const remember = memory.getByRole("checkbox", { name: compact ? "Запоминать мои значения на этом устройстве" : "Remember my inputs on this device" });
    const reset = memory.locator("[data-active-reset]");
    const get = () => page.evaluate(key => localStorage.getItem(key), key);
    const fill = async (value: string) => { await input.fill(value); await input.blur(); };
    await expect(remember).toBeEnabled();
    await expect(remember).not.toBeChecked();
    await expect(input).toHaveValue(/^(10,?000)$/);
    await expect(page.getByTestId("after").locator('[data-active-input="amount"]')).toHaveValue(/^(54,?545)$/);
    await fill("43210");
    await expect(input).toHaveValue(/^(43,?210)$/);
    await page.waitForTimeout(600);
    expect(await get()).toBeNull();
    await page.reload();
    await expect(input).toHaveValue(/^(10,?000)$/);
    await fill("43210");
    await remember.click();
    await expect(remember).toBeChecked();
    await expect.poll(get).toContain("43210");
    await expect(memory.locator(".active-share, .active-saved, [data-scenario-revision], [data-active-persist]")).toHaveCount(0);
    expect(page.url()).not.toContain("43210");
    await page.reload();
    await expect(remember).toBeChecked();
    await expect(input).toHaveValue(/^(43,?210)$/);
    await reset.click();
    await expect(input).toHaveValue(/^(10,?000)$/);
    await expect.poll(get).toContain('"snapshot":null');
    await fill("12345");
    await expect.poll(get).toContain("12345");
    const other = await context.newPage();
    await other.goto(url);
    const otherMemory = other.getByTestId("memory");
    const otherRemember = otherMemory.locator("[data-active-local-remember]");
    const otherInput = otherMemory.locator(`[data-active-input="${field}"]`);
    await expect(otherRemember).toBeChecked();
    await expect(otherInput).toHaveValue(/^(12,?345)$/);

    // Force a stale write behind revocation to exercise the actual lock and grant check.
    await page.evaluate(key => {
      void navigator.locks.request(key, () => new Promise<void>(resolve => {
        Object.assign(window, { unlockLocalOptInTest: resolve });
      }));
    }, key);
    await expect.poll(() => page.evaluate(() => typeof (window as unknown as { unlockLocalOptInTest?: unknown }).unlockLocalOptInTest)).toBe("function");
    await remember.uncheck();
    await otherInput.fill("67890");
    await otherInput.blur();
    await page.evaluate(() => (window as unknown as { unlockLocalOptInTest: () => void }).unlockLocalOptInTest());
    await expect.poll(get).toBeNull();
    await expect(otherRemember).not.toBeChecked();
    await expect(otherInput).toHaveValue(/^(67,?890)$/);
    await otherInput.fill("78901");
    await otherInput.blur();
    await other.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
    await expect(otherInput).toHaveValue(/^(10,?000)$/);
    expect(await get()).toBeNull();
    await other.close();
    await page.reload();
    await expect(remember).not.toBeChecked();
    await expect(input).toHaveValue(/^(10,?000)$/);
    const calls = await page.evaluate(() => (window as unknown as { optInStorageCalls: { method: string; key: string }[] }).optInStorageCalls);
    expect(calls.filter(c => oldKeys.includes(c.key) || c.key === positional)).toEqual([]);
    expect(outgoing.filter(v => ["43210", "12345", "67890", "78901"].some(n => v.includes(n)))).toEqual([]);
    const prior = await page.evaluate(keys => keys.map(k => localStorage.getItem(k)), oldKeys);
    expect(prior).toEqual(oldKeys.map(() => snapshot));
    page.once("dialog", d => d.accept());
    await memory.locator("[data-active-local-clear-old]").click();
    expect(await page.evaluate(keys => keys.map(k => localStorage.getItem(k)), oldKeys)).toEqual(oldKeys.map(() => null));
    expect(await page.evaluate(k => localStorage.getItem(k), positional)).toBe(snapshot);
    expect(await page.evaluate(k => localStorage.getItem(k), neighbor)).toContain("54545");
  });
}

test("reader scope, malformed or incompatible snapshots, duplicate IDs and blocked storage fail closed", async ({ page }) => {
  const path = "/persist-memory";
  const key = optInKey(path, "temporary");
  const url = path + "?opt-in";
  await page.goto(url);
  const memory = page.getByTestId("memory");
  const remember = memory.locator("[data-active-local-remember]");
  const input = memory.locator('[data-active-input="amount"]');
  await input.fill("54321");
  await input.blur();
  await remember.click();
  await expect(remember).toBeChecked();
  await expect.poll(() => page.evaluate(k => localStorage.getItem(k), key)).toContain("54321");
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("test-user", {detail: "other-reader"})));
  await expect(remember).not.toBeChecked();
  await expect(input).toHaveValue("10,000");
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("test-user", {detail: null})));
  await expect(remember).toBeChecked();
  await expect(input).toHaveValue("54,321");
  await page.evaluate(k => localStorage.setItem(k, JSON.stringify({version: 1, grant: crypto.randomUUID(),
    snapshot: JSON.stringify({version: 1, values: [["amount", 87654], ["unknown", 3]]})})), key);
  await page.reload();
  await expect(input).toHaveValue("10,000");
  await expect(memory.locator(".active-local-inputs [role=status]")).toContainText("no longer fit");
  await page.evaluate(k => localStorage.setItem(k, JSON.stringify({version: 1, grant: "bad", snapshot: null})), key);
  await page.reload();
  await expect(remember).not.toBeChecked();
  await page.goto(url + "&duplicate");
  await expect(remember).toHaveCount(0);
  await expect(input).toHaveValue("10,000");
  await page.addInitScript(() => Object.defineProperty(window, "localStorage", {get() { throw new Error("denied"); }}));
  await page.goto(url);
  await input.fill("98765");
  await input.blur();
  await remember.click();
  await expect(remember).not.toBeChecked();
  await expect(memory.locator(".active-local-inputs [role=status]")).toContainText("Could not save");
  await expect(input).toHaveValue("98,765");
  await memory.locator("[data-active-reset]").click();
  await expect(input).toHaveValue("10,000");
});

test("no Web Locks or failed explicit deletion cannot silently enable persistence", async ({ page, context }) => {
  const path = "/persist-memory";
  const key = optInKey(path, "temporary");
  const url = path + "?opt-in";
  await page.goto(url);
  const memory = page.getByTestId("memory");
  const remember = memory.locator("[data-active-local-remember]");
  const input = memory.locator('[data-active-input="amount"]');
  await input.fill("13579");
  await input.blur();
  await remember.click();
  await expect(remember).toBeChecked();
  await expect.poll(() => page.evaluate(k => localStorage.getItem(k), key)).toContain("13579");
  const other = await context.newPage();
  await other.addInitScript(() => Object.defineProperty(navigator, "locks", { value: undefined }));
  await other.goto(url);
  const otherMemory = other.getByTestId("memory");
  const otherInput = otherMemory.locator('[data-active-input="amount"]');
  await expect(otherMemory.locator("[data-active-local-remember]")).toBeDisabled();
  await expect(otherMemory.locator(".active-local-inputs [role=status]")).toContainText("unavailable");
  await expect(otherInput).toHaveValue("10,000");
  await otherInput.fill("24680");
  await otherInput.blur();
  await expect(otherInput).toHaveValue("24,680");
  await otherMemory.locator("[data-active-reset]").click();
  await expect(otherInput).toHaveValue("10,000");
  await other.close();
  await page.evaluate(key => {
    const original = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (name) {
      if (name === key) throw Error("synthetic denial");
      return original.call(this, name);
    };
  }, key);
  await remember.uncheck();
  await expect(memory.locator(".active-local-inputs [role=status]")).toContainText("saved record may remain");
  await expect(remember).not.toBeChecked();
  await input.fill("98765");
  await input.blur();
  await page.waitForTimeout(600);
  expect(await page.evaluate(k => localStorage.getItem(k), key)).toContain("13579");
});

test("closing the revoking tab cannot restore a revoked grant, even after a lock-holder writes a stale record", async ({ page, context }) => {
  const path = "/persist-memory", url = path + "?opt-in", key = optInKey(path, "temporary");
  await page.goto(url);
  const memory = page.getByTestId("memory");
  const input = memory.locator('[data-active-input="amount"]');
  const remember = memory.locator("[data-active-local-remember]");
  await input.fill("31415");
  await input.blur();
  await remember.click();
  await expect(remember).toBeChecked();
  await expect.poll(() => page.evaluate(k => localStorage.getItem(k), key)).toContain("31415");
  const token = await page.evaluate(k => JSON.parse(localStorage.getItem(k)!).grant as string, key);
  const tombstone = optInRevokedKey(key, token);

  // Hold the real Web Lock in a different tab. Simulate a writer that already
  // checked the grant and is about to write when the revocation marker arrives.
  const holder = await context.newPage();
  await holder.goto(url);
  await holder.evaluate(key => {
    void navigator.locks.request(key, async () => {
      const previous = localStorage.getItem(key)!;
      await new Promise<void>(resolve => Object.assign(window, {releaseRevokedTest: resolve}));
      localStorage.setItem(key, previous);
    });
  }, key);
  await expect.poll(() => holder.evaluate(() => typeof (window as unknown as {releaseRevokedTest?: unknown}).releaseRevokedTest)).toBe("function");
  await remember.click();
  await expect(remember).not.toBeChecked();
  await expect(remember).toBeDisabled();
  await expect(memory.locator(".active-local-inputs [role=status]")).toContainText("Removing saved data");
  expect(await page.evaluate(k => localStorage.getItem(k), tombstone)).toBe("1");
  expect(await page.evaluate(k => localStorage.getItem(k), key)).toContain("31415");
  await page.close(); // The revoker's asynchronous deletion cannot be relied on now.

  const fresh = await context.newPage();
  await fresh.goto(url);
  const freshMemory = fresh.getByTestId("memory");
  await expect(freshMemory.locator("[data-active-local-remember]")).not.toBeChecked();
  await expect(freshMemory.locator('[data-active-input="amount"]')).toHaveValue("10,000");
  // The stale writer runs only after the revoker closed, then releases the lock.
  await holder.evaluate(() => (window as unknown as {releaseRevokedTest: () => void}).releaseRevokedTest());
  await expect.poll(() => fresh.evaluate(k => localStorage.getItem(k), key)).toBeNull();
  await expect.poll(() => fresh.evaluate(k => localStorage.getItem(k), tombstone)).toBeNull();
  await fresh.reload();
  await expect(freshMemory.locator("[data-active-local-remember]")).not.toBeChecked();
  await expect(freshMemory.locator('[data-active-input="amount"]')).toHaveValue("10,000");
  await holder.close();
  await fresh.close();
});

test("if neither marking consent revoked nor removing its record is possible, do not claim it is off", async ({ page }) => {
  const path = "/persist-memory", url = path + "?opt-in", key = optInKey(path, "temporary");
  await page.goto(url);
  const memory = page.getByTestId("memory");
  const input = memory.locator('[data-active-input="amount"]');
  const remember = memory.locator("[data-active-local-remember]");
  await input.fill("27182");
  await input.blur();
  await remember.click();
  await expect(remember).toBeChecked();
  await expect.poll(() => page.evaluate(k => localStorage.getItem(k), key)).toContain("27182");
  await page.evaluate(key => {
    const set = Storage.prototype.setItem, remove = Storage.prototype.removeItem;
    Storage.prototype.setItem = function (name, value) {
      if (name.startsWith(key + ":revoked:")) throw Error("synthetic denial");
      return set.call(this, name, value);
    };
    Storage.prototype.removeItem = function (name) {
      if (name === key) throw Error("synthetic denial");
      return remove.call(this, name);
    };
  }, key);
  await remember.click();
  await expect(memory.locator(".active-local-inputs [role=status]")).toContainText("Could not confirm revocation or removal");
  await expect(remember).toBeChecked();
  await expect(remember).toBeEnabled();
  await input.fill("11111");
  await input.blur();
  await page.waitForTimeout(500);
  expect(await page.evaluate(k => localStorage.getItem(k), key)).toContain("27182");
  await page.reload();
  // Storage failed, so the UI made no false promise of durable revocation.
  await expect(remember).toBeChecked();
  await expect(input).toHaveValue("27,182");
  await remember.uncheck();
  await expect.poll(() => page.evaluate(k => localStorage.getItem(k), key)).toBeNull();
});

test("single mount rejects a revoked snapshot if cooperating cleanup removes record then marker midway through restore", async ({ page }) => {
  const path = "/persist-memory", url = path + "?opt-in&single-mount", key = optInKey(path, "temporary");
  await page.goto(url);
  // The rendered input can be visible before the calculator runtime mounts.
  // Wait for the fixture's post-mount marker before setting up the privacy race.
  await page.locator("body[data-started]").waitFor();
  const memory = page.getByTestId("memory");
  const input = memory.locator('[data-active-input="amount"]');
  const remember = memory.locator("[data-active-local-remember]");
  await input.fill("31415");
  await input.blur();
  await expect(input).toHaveValue("31,415");
  await remember.click();
  await expect(remember).toBeChecked();
  await expect.poll(() => page.evaluate(k => localStorage.getItem(k), key)).toContain("31415");
  const token = await page.evaluate(k => JSON.parse(localStorage.getItem(k)!).grant as string, key);
  const tombstone = optInRevokedKey(key, token);
  await page.evaluate(k => localStorage.setItem(k, "1"), tombstone);
  await page.addInitScript(({key, tombstone}) => {
    const get = Storage.prototype.getItem, remove = Storage.prototype.removeItem;
    let mainRead = false, interleaved = false;
    Storage.prototype.getItem = function (name) {
      if (name === key) mainRead = true;
      if (name === tombstone && mainRead && !interleaved) {
        // Simulate another cooperating tab's exact deletion order while
        // this mount is reading. Use real localStorage and a one-mount fixture.
        remove.call(this, key);
        remove.call(this, tombstone);
        interleaved = true;
        Object.assign(window, {optInCleanupInterleaved: true});
      }
      return get.call(this, name);
    };
  }, {key, tombstone});
  await page.reload();
  await expect.poll(() => page.evaluate(() => (window as unknown as {optInCleanupInterleaved?: boolean}).optInCleanupInterleaved)).toBe(true);
  await expect(remember).not.toBeChecked();
  await expect(input).toHaveValue("10,000");
  expect(await page.evaluate(k => localStorage.getItem(k), key)).toBeNull();
  expect(await page.evaluate(k => localStorage.getItem(k), tombstone)).toBeNull();
});

test("a page from the real back/forward cache keeps its values with consent, notices a withdrawal, and is empty without consent", async ({ playwright, launchOptions, baseURL, browserName }) => {
  test.skip(browserName !== "chromium", "Playwright turns this cache off, and only in Chromium a test can turn it on again");
  const path = "/persist-memory", url = path + "?opt-in", key = optInKey(path, "temporary");
  // `channel`: the whole browser. The headless shell that Playwright starts otherwise brings no page back from this cache.
  const browser = await playwright.chromium.launch({ ...launchOptions, channel: "chromium", ignoreDefaultArgs: ["--disable-back-forward-cache"] });
  try {
    const context = await browser.newContext({ baseURL });
    const page = await context.newPage();
    const memory = page.getByTestId("memory");
    const input = memory.locator('[data-active-input="amount"]');
    const remember = memory.locator("[data-active-local-remember]");
    let returns = 0;
    const comeBack = async () => {
      // page.goBack() waits for a load, and a page from the cache doesn't load again.
      await page.evaluate(() => { setTimeout(() => history.back(), 0); });
      await expect(page).toHaveURL(url);
      // Counts only if this is the same page, and not a new load of it.
      await expect(page.locator("body")).toHaveAttribute("data-returns", String(++returns));
    };
    await page.goto(url);
    await page.evaluate(() => window.addEventListener("pageshow", event => {
      if (event.persisted) document.body.dataset.returns = String(Number(document.body.dataset.returns ?? 0) + 1);
    }));
    await input.fill("54321");
    await input.blur();
    await remember.click();
    await expect(remember).toBeChecked();
    await page.goto("/persist");
    const other = await context.newPage();
    await other.goto(url);
    const saved = () => other.evaluate(k => localStorage.getItem(k), key);
    await comeBack();
    await expect(input).toHaveValue("54,321");
    await expect(remember).toBeChecked();
    expect(await saved()).toContain("54321");

    await page.goto("/persist");
    await other.getByTestId("memory").locator("[data-active-local-remember]").uncheck();
    await expect.poll(saved).toBeNull();
    await comeBack();
    await expect(remember).not.toBeChecked();
    await input.fill("11111");
    await input.blur();
    await page.goto("/persist");
    await comeBack();
    await expect(input).toHaveValue("10,000");
    expect(await saved()).toBeNull();
  } finally {
    await browser.close();
  }
});
