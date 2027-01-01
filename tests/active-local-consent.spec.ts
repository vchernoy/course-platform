/** What a sensitive calculator may save on this device, and when that is removed (#417). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createConsentRecord } from "../components/mdx/active-document/consent-record";
import type { ConsentStatus } from "../components/mdx/active-document/consent-texts";
import { createLocalConsent } from "../components/mdx/active-document/local-consent";
import { createSaveQueue } from "../components/mdx/active-document/save-queue";
import type { InputValue } from "../lib/active-inputs";
import { optInKey, optInRevokedKey, parseOptIn, serializeOptIn } from "../lib/active-opt-in";
import { FakeLocks, FakeStorage } from "./fake-browser-storage";

const KEY = optInKey("/s/blog/tax", "tax");
const GRANT = "12345678-1234-4321-9abc-123456789abc", OTHER = "01234567-0123-4123-8abc-012345678abc";
const REVOKED = optInRevokedKey(KEY, GRANT);
const inputs = (amount: InputValue) => new Map<string, InputValue>([["amount", amount]]);
const defaults = inputs(0);
const text = (grant: string, amount: number) => serializeOptIn(grant, inputs(amount), defaults)!;

let store: FakeStorage;
let locks: FakeLocks;
beforeEach(() => {
  store = new FakeStorage();
  locks = new FakeLocks();
  vi.stubGlobal("window", { localStorage: store });
  vi.stubGlobal("navigator", { locks });
});
afterEach(() => { vi.unstubAllGlobals(); });

/** One tab with the calculator, started from what is stored. */
function open() {
  const shown = { checked: false, busy: false, status: null as ConsentStatus | null };
  const page = { amount: 0 as InputValue, identified: true };
  const record = createConsentRecord(KEY);
  const stored = record.load();
  const consent = createLocalConsent({
    record, stored,
    view: {
      check(on) { shown.checked = on; },
      setBusy(busy) { shown.busy = busy; },
      say(status) { shown.status = status; },
    },
    isIdentified: () => page.identified,
    serialize: grant => serializeOptIn(grant, inputs(page.amount), defaults),
  });
  return { shown, page, consent, edit(amount: InputValue) {
    page.amount = amount;
    consent.save();
  } };
}
const saved = () => parseOptIn(store.data.get(KEY) ?? null);
const savedAmount = () => saved()?.values?.get("amount");
/** A tab where the reader has just agreed, with this amount on the page. */
async function agreed(amount = 5) {
  const tab = open();
  tab.page.amount = amount;
  tab.consent.change(true);
  await locks.grant();
  return tab;
}

describe("without consent", () => {
  it("nothing is ever written, whatever the reader does", async () => {
    const tab = open();
    tab.edit(5);
    tab.consent.onStorage({ key: KEY });
    tab.consent.reconcile();
    tab.consent.dispose();
    expect(await locks.grant()).toBe(false);
    expect(store.changes).toEqual([]);
    expect(tab.consent.isGiven()).toBe(false);
  });

  it("another tab's consent isn't taken over", async () => {
    const tab = open();
    store.data.set(KEY, text(GRANT, 7));
    tab.consent.onStorage({ key: KEY });
    tab.edit(5);
    expect(await locks.grant()).toBe(false);
    expect(tab.consent.isGiven()).toBe(false);
    expect(savedAmount()).toBe(7);
  });
});

describe("agreeing", () => {
  it("saves the values of this page, once the lock is free, over anything that was there", async () => {
    store.data.set(KEY, "damaged");
    const tab = open();
    tab.page.amount = 5;
    tab.consent.change(true);
    expect(tab.shown).toEqual({ checked: false, busy: true, status: "savingConsent" });
    expect(store.changes).toEqual([]);
    tab.page.amount = 6; // The reader goes on while the lock is taken.
    await locks.grant();
    expect(tab.shown).toEqual({ checked: true, busy: false, status: null });
    expect(tab.consent.isGiven()).toBe(true);
    expect(savedAmount()).toBe(6);
  });

  it.each([
    ["storage is full", () => { store.refuses = operation => operation === "set"; }],
    ["storage is blocked", () => { vi.stubGlobal("window", { localStorage: null }); }],
    ["the browser drops the record", () => { store.setItem = () => {}; }],
  ])("isn't confirmed when %s", async (_, breakStorage) => {
    const tab = open();
    breakStorage();
    tab.consent.change(true);
    await locks.grant();
    expect(tab.shown).toEqual({ checked: false, busy: false, status: "notSaved" });
    expect(tab.consent.isGiven()).toBe(false);
  });

  it("needs an ID that names this calculator alone, and values that fit", async () => {
    const tab = open();
    tab.page.identified = false;
    tab.consent.change(true);
    await locks.grant();
    expect(tab.shown.status).toBe("notSaved");
    tab.page.identified = true;
    tab.page.amount = "x".repeat(5000);
    tab.consent.change(true);
    await locks.grant();
    expect(tab.shown).toEqual({ checked: false, busy: false, status: "notSaved" });
    expect(store.changes).toEqual([]);
  });

  it("does nothing when the calculator is gone before the lock is free", async () => {
    const tab = open();
    tab.consent.change(true);
    tab.consent.dispose();
    await locks.grant();
    expect(store.changes).toEqual([]);
  });
});

describe("with consent", () => {
  it("saves each edit; of those that wait for the lock only the last", async () => {
    const tab = await agreed();
    store.changes.length = 0;
    tab.edit(10);
    tab.edit(11);
    tab.edit(12);
    expect(locks.requests).toBe(1);
    await locks.grant();
    expect(savedAmount()).toBe(12);
    expect(store.changes).toEqual(["set " + KEY]);
    expect(await locks.grant()).toBe(false);
  });

  it("Reset keeps the consent and stores no values", async () => {
    const tab = await agreed();
    tab.edit(0);
    await locks.grant();
    expect(saved()).toEqual({ grant: expect.any(String), values: null });
    expect(tab.consent.isGiven()).toBe(true);
  });

  it("is there again at the next visit, and saves under the same grant", async () => {
    store.data.set(KEY, text(GRANT, 5));
    const tab = open();
    expect(tab.consent.isGiven()).toBe(true);
    tab.edit(6);
    await locks.grant();
    expect(saved()).toEqual({ grant: GRANT, values: inputs(6) });
  });

  it("still saves the last edit of a calculator that is gone", async () => {
    const tab = await agreed();
    tab.edit(10);
    tab.consent.dispose();
    tab.edit(11);
    await locks.grant();
    expect(savedAmount()).toBe(10);
    expect(await locks.grant()).toBe(false);
  });

  it("reports a failed save and saves the next edit", async () => {
    const tab = await agreed();
    store.refuses = operation => operation === "set";
    tab.edit(10);
    await locks.grant();
    expect(tab.shown).toMatchObject({ checked: true, status: "notSaved" });
    store.refuses = () => false;
    tab.edit(11);
    await locks.grant();
    expect(savedAmount()).toBe(11);
    expect(tab.shown.status).toBeNull();
    tab.edit("x".repeat(5000));
    expect(tab.shown.status).toBe("notSaved");
    expect(locks.requests).toBe(0);
    expect(savedAmount()).toBe(11);
  });

  it("ends when a second calculator has the same ID", async () => {
    const tab = await agreed();
    tab.page.identified = false;
    tab.edit(10);
    expect(tab.consent.isGiven()).toBe(false);
    expect(tab.shown).toMatchObject({ checked: false, status: "changedElsewhere" });
    expect(locks.requests).toBe(0);
  });
});

describe("withdrawing consent", () => {
  it("marks it at once and removes the record when the lock is free, then the mark", async () => {
    const tab = await agreed();
    const mark = optInRevokedKey(KEY, saved()!.grant);
    store.changes.length = 0;
    tab.edit(10); // Waits for the lock, and must not be saved any more.
    tab.consent.change(false);
    expect(store.changes).toEqual(["set " + mark]);
    expect(tab.shown).toEqual({ checked: false, busy: true, status: "removing" });
    await locks.grant();
    expect(store.changes).toEqual(["set " + mark]);
    await locks.grant();
    expect(store.changes).toEqual(["set " + mark, "remove " + KEY, "remove " + mark]);
    expect(store.data.size).toBe(0);
    expect(tab.shown).toEqual({ checked: false, busy: false, status: "removed" });
    tab.edit(11);
    expect(locks.requests).toBe(0);
  });

  it("holds even if the tab closes before the lock is free: the next visit restores nothing and removes the record", async () => {
    store.data.set(KEY, text(GRANT, 5));
    const tab = open();
    tab.consent.change(false);
    locks = new FakeLocks(); // The closed tab never gets its lock.
    vi.stubGlobal("navigator", { locks });
    expect(store.data.has(KEY)).toBe(true);
    const next = open();
    expect(next.consent.isGiven()).toBe(false);
    await locks.grant();
    expect(store.data.size).toBe(0);
  });

  it("stops every tab with this consent, also one that is about to write", async () => {
    store.data.set(KEY, text(GRANT, 5));
    const a = open(), b = open();
    b.edit(10);
    a.consent.change(false);
    await locks.grant(); // b finds the mark before it writes.
    expect(savedAmount()).toBe(5);
    expect(b.shown).toMatchObject({ checked: false, status: "changedElsewhere" });
    await locks.grant();
    expect(store.data.size).toBe(0);
  });

  it("holds for a tab that missed it: its next edit doesn't write the record back", async () => {
    store.data.set(KEY, text(GRANT, 5));
    const a = open(), b = open();
    a.consent.change(false);
    await locks.grant();
    expect(store.data.size).toBe(0); // Nothing is left that would tell b, and the storage event didn't reach it.
    b.edit(10);
    await locks.grant();
    expect(store.data.size).toBe(0);
    expect(b.shown).toMatchObject({ checked: false, status: "changedElsewhere" });
  });

  /** Another tab ends the consent between this tab's check and its write. */
  const writeDuringWithdrawal = async (refuses: FakeStorage["refuses"]) => {
    store.data.set(KEY, text(GRANT, 5));
    const tab = open();
    tab.edit(10);
    const set = store.setItem.bind(store);
    store.setItem = (key, value) => {
      set(key, value);
      store.data.set(REVOKED, "1");
    };
    store.refuses = refuses;
    await locks.grant();
    expect(tab.consent.isGiven()).toBe(false);
    expect(tab.shown).toMatchObject({ checked: false, status: "changedElsewhere" });
  };
  it("removes what was written in the very moment of the withdrawal", async () => {
    await writeDuringWithdrawal(() => false);
    expect(store.data.size).toBe(0);
  });
  it("keeps the mark when that can't be removed, and the next visit tries again", async () => {
    await writeDuringWithdrawal(operation => operation === "remove");
    expect([...store.data.keys()]).toEqual([KEY, REVOKED]);
    store.refuses = () => false;
    expect(open().consent.isGiven()).toBe(false);
    await locks.grant();
    expect(store.data.size).toBe(0);
  });

  it("leaves the record of a newer consent", async () => {
    store.data.set(KEY, text(GRANT, 5));
    const tab = open();
    tab.consent.change(false);
    store.data.set(KEY, text(OTHER, 7));
    await locks.grant();
    expect([...store.data]).toEqual([[KEY, text(OTHER, 7)]]);
    expect(tab.shown).toEqual({ checked: false, busy: false, status: "anotherConsent" });
  });

  it("is off but warns when the mark is stored and the record can't be removed", async () => {
    store.data.set(KEY, text(GRANT, 5));
    const tab = open();
    store.refuses = (operation, key) => operation === "remove" && key === KEY;
    tab.consent.change(false);
    await locks.grant();
    expect(tab.shown).toEqual({ checked: false, busy: false, status: "recordMayRemain" });
    expect(store.data.get(REVOKED)).toBe("1"); // Keeps the record from being restored.
    expect(open().consent.isGiven()).toBe(false);
  });

  it("doesn't trust a removal that left the record there", async () => {
    store.data.set(KEY, text(GRANT, 5));
    const tab = open();
    store.removeItem = () => {};
    tab.consent.change(false);
    await locks.grant();
    expect(tab.shown.status).toBe("recordMayRemain");
  });

  it("claims nothing when neither the mark nor the removal works, and can be tried again", async () => {
    store.data.set(KEY, text(GRANT, 5));
    const tab = open();
    store.refuses = operation => operation !== "get";
    tab.consent.change(false);
    expect(tab.shown).toEqual({ checked: true, busy: true, status: "turningOff" });
    await locks.grant();
    expect(tab.shown).toEqual({ checked: true, busy: false, status: "removalUnconfirmed" });
    tab.edit(10);
    expect(locks.requests).toBe(0); // Already off in this page.
    store.refuses = () => false;
    tab.consent.change(false);
    await locks.grant();
    expect(store.data.size).toBe(0);
    expect(tab.shown).toEqual({ checked: false, busy: false, status: "removed" });
  });

  it("can't confirm the end of a consent it doesn't know", async () => {
    const tab = open();
    tab.consent.change(false);
    await locks.grant();
    expect(tab.shown.status).toBe("removalUnconfirmed");
    expect(store.changes).toEqual([]);
  });
});

describe("news from other tabs", () => {
  const both = () => {
    store.data.set(KEY, text(GRANT, 5));
    return open();
  };

  it("new values under the same consent don't end it", () => {
    const tab = both();
    store.data.set(KEY, text(GRANT, 9));
    tab.consent.onStorage({ key: KEY });
    expect(tab.consent.isGiven()).toBe(true);
  });

  it.each([
    ["the record is gone", KEY, () => { store.data.delete(KEY); }],
    ["another consent has replaced it", KEY, () => { store.data.set(KEY, text(OTHER, 5)); }],
    ["the record is damaged", KEY, () => { store.data.set(KEY, "{}"); }],
    ["all data was cleared", null, () => { store.data.clear(); }],
  ])("%s: this tab stops and deletes nothing", (_, key, change) => {
    const tab = both();
    change();
    const before = [...store.data];
    tab.consent.onStorage({ key });
    expect(tab.consent.isGiven()).toBe(false);
    expect(tab.shown).toMatchObject({ checked: false, status: "changedElsewhere" });
    expect(locks.requests).toBe(0);
    expect([...store.data]).toEqual(before);
  });

  it("a mark for this consent: this tab stops and removes the record", async () => {
    const tab = both();
    store.data.set(REVOKED, "1");
    tab.consent.onStorage({ key: REVOKED });
    expect(tab.consent.isGiven()).toBe(false);
    await locks.grant();
    expect(store.data.size).toBe(0);
  });

  it("a tab that has stopped doesn't save an edit that was still waiting, even if the record is there", async () => {
    const tab = both();
    tab.edit(10);
    store.refuses = operation => operation === "get"; // For a moment the record can't be read.
    tab.consent.onStorage({ key: KEY });
    store.refuses = () => false;
    expect(tab.consent.isGiven()).toBe(false);
    await locks.grant();
    expect(savedAmount()).toBe(5);
  });

  it("without the mark the background cleanup removes nothing", async () => {
    store.data.set(KEY, text(GRANT, 5)).set(REVOKED, "1");
    open();
    store.data.delete(REVOKED);
    await locks.grant();
    expect(savedAmount()).toBe(5);
  });

  it("a cleanup that fails warns, unless the calculator is gone", async () => {
    for (const gone of [false, true]) {
      store.refuses = operation => operation === "remove";
      store.data.set(KEY, text(GRANT, 5)).set(REVOKED, "1");
      const tab = open();
      if (gone) tab.consent.dispose();
      await locks.grant();
      expect(tab.shown.status).toBe(gone ? null : "recordMayRemain");
      expect(tab.consent.isGiven()).toBe(false);
    }
  });

  it("keys of other calculators are ignored", () => {
    const tab = both();
    store.data.delete(KEY);
    tab.consent.onStorage({ key: optInKey("/s/blog/tax", "other") });
    tab.consent.onStorage({ key: optInRevokedKey(KEY, OTHER) });
    expect(tab.consent.isGiven()).toBe(true);
  });

  it("a page that comes back from the back/forward cache checks again", () => {
    const tab = both();
    store.data.delete(KEY);
    tab.consent.reconcile();
    expect(tab.consent.isGiven()).toBe(false);
  });
});

describe("the consent record", () => {
  it("isn't read at all in a browser that can't coordinate tabs", () => {
    store.data.set(KEY, text(GRANT, 5));
    vi.stubGlobal("navigator", {});
    const record = createConsentRecord(KEY);
    expect(record.available).toBe(false);
    expect(record.load()).toEqual({});
    expect(store.reads).toEqual([]);
    vi.stubGlobal("navigator", { get locks() { throw new Error("denied"); } });
    expect(createConsentRecord(KEY).available).toBe(false);
  });

  it("never hands out the values of a revoked consent", () => {
    store.data.set(KEY, text(GRANT, 5));
    const record = createConsentRecord(KEY);
    expect(record.load().given).toMatchObject({ grant: GRANT, values: inputs(5) });
    store.data.set(REVOKED, "1");
    expect(record.load()).toEqual({ revoked: GRANT });
  });

  it("can't be marked revoked in storage that is blocked, full or forgets", () => {
    const record = createConsentRecord(KEY);
    expect(record.markRevoked(GRANT)).toBe(true);
    store.refuses = operation => operation === "set";
    expect(record.markRevoked(GRANT)).toBe(false);
    store.refuses = () => false;
    store.data.clear();
    store.setItem = () => {};
    expect(record.markRevoked(GRANT)).toBe(false);
    vi.stubGlobal("window", { localStorage: null });
    expect(record.markRevoked(GRANT)).toBe(false);
  });
});

describe("the save queue", () => {
  it("starts the next save only after the one before, also after a failure", async () => {
    const started: string[] = [], ends: { resolve: () => void; reject: (e: Error) => void }[] = [];
    const failed = vi.fn();
    const queue = createSaveQueue<{ name: string }>({
      save: take => new Promise((resolve, reject) => {
        started.push(take()?.name ?? "nothing");
        ends.push({ resolve, reject });
      }),
      failed,
    });
    const wait = () => new Promise(done => setImmediate(done));
    queue.add({ name: "a" });
    queue.add({ name: "b" });
    queue.add({ name: "c" });
    await wait();
    expect(started).toEqual(["a"]);
    ends[0]!.resolve();
    await wait();
    expect(started).toEqual(["a", "c"]);
    // What came during a failed save is lost with it: the edits are saved with the next one.
    queue.add({ name: "d" });
    ends[1]!.reject(new Error("full"));
    await wait();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(started).toEqual(["a", "c"]);
    queue.add({ name: "e" });
    expect(started).toEqual(["a", "c", "e"]);
    queue.add({ name: "f" });
    queue.cancel();
    ends[2]!.resolve();
    await wait();
    expect(started).toHaveLength(3);
  });
});
