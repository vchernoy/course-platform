/** A sensitive calculator on a page: what its controls and the page's events do to what is saved (#417). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONSENT_STATUS } from "../components/mdx/active-document/consent-texts";
import { startLocalOptIn } from "../components/mdx/active-document/local-opt-in";
import { namedScenariosKey } from "../components/mdx/named-scenarios";
import { inputsKey, type InputMap } from "../lib/active-inputs";
import { optInKey, optInRevokedKey, parseOptIn } from "../lib/active-opt-in";
import { FakeLocks, FakeStorage } from "./fake-browser-storage";
import { FakePage } from "./fake-page";

const PATH = "/s/blog/tax", OLD_PATH = "/s/old/tax", SHARE_PATH = "/blog/tax";
const AUTHORED = 0;

/** The ActiveMD runtime needs a real page. This stands for it: one input, `amount`. */
const runtime = vi.hoisted(() => {
  let amount = 0;
  let changed = () => {};
  const set = (value: number) => {
    amount = value;
    changed();
  };
  return {
    amount: () => amount,
    edit: set,
    session: {
      authoredDefaults: () => new Map([["amount", 0]]),
      accepts: () => true,
      startSession: (_doc: unknown, values: InputMap | null) => {
        amount = Number(values?.get("amount") ?? 0);
        return {
          session: {
            allInputValues: () => new Map([["amount", amount]]),
            subscribe: (listener: () => void) => {
              changed = listener;
              return () => { changed = () => {}; };
            },
          },
          resetInputs: () => set(0),
          destroy: () => {},
        };
      },
    },
  };
});
vi.mock("../components/mdx/active-document/session", () => runtime.session);

let store: FakeStorage;
let locks: FakeLocks;
let page: FakePage;
let tab: EventTarget;
const confirm = vi.fn<(question: string) => boolean>();
beforeEach(() => {
  store = new FakeStorage();
  locks = new FakeLocks();
  page = new FakePage();
  tab = Object.assign(new EventTarget(), { localStorage: store, confirm });
  confirm.mockReset();
  vi.stubGlobal("window", tab);
  vi.stubGlobal("document", page.document);
  vi.stubGlobal("navigator", { locks });
  vi.stubGlobal("location", { pathname: PATH });
});
afterEach(() => { vi.unstubAllGlobals(); });

function start(scope?: string) {
  const doc = page.block("tax").querySelector(".active-doc") as HTMLElement;
  startLocalOptIn(doc, "tax", { scope, legacyPath: OLD_PATH, sharePath: SHARE_PATH });
}
/** What the calculator has saved here, if the reader has agreed. */
const saved = (scope?: string) => parseOptIn(store.data.get(optInKey(PATH, "tax", scope)) ?? null);
async function agree(amount: number) {
  runtime.edit(amount);
  page.checkbox().click();
  await locks.grant();
  expect(saved()?.values?.get("amount")).toBe(amount);
}
/** Gives the lock to everybody who waits for it. */
async function settle() {
  while (await locks.grant());
}

describe("leaving the page", () => {
  it("clears the inputs that are on it without consent: the browser may show it again to somebody else", async () => {
    start();
    runtime.edit(5);
    tab.dispatchEvent(new Event("pagehide"));
    await settle();
    expect(runtime.amount()).toBe(AUTHORED);
    expect(store.changes).toEqual([]);
  });

  it("clears neither the page nor what is saved with consent", async () => {
    start();
    await agree(5);
    tab.dispatchEvent(new Event("pagehide"));
    await settle();
    tab.dispatchEvent(new Event("pageshow"));
    expect(runtime.amount()).toBe(5);
    expect(saved()?.values?.get("amount")).toBe(5);
    expect(page.checkbox().checked).toBe(true);
  });
});

it("a page that comes back notices that the reader has withdrawn the consent in another tab", async () => {
  start();
  await agree(5);
  tab.dispatchEvent(new Event("pagehide"));
  store.data.clear();
  // No storage event here: whether a page hears of changes from its time in the back/forward cache is up to the browser.
  tab.dispatchEvent(new Event("pageshow"));
  expect(page.checkbox().checked).toBe(false);
  runtime.edit(6);
  await settle();
  expect(store.data.size).toBe(0);
});

it("a page hears that the reader is withdrawing the consent in another tab, and finishes it if that tab is gone", async () => {
  start();
  await agree(5);
  // The other tab has only left its mark: it was closed before it got the lock.
  const mark = optInRevokedKey(optInKey(PATH, "tax"), saved()!.grant);
  store.data.set(mark, "1");
  tab.dispatchEvent(Object.assign(new Event("storage"), { key: mark }));
  expect(page.checkbox().checked).toBe(false);
  await settle();
  expect(store.data.size).toBe(0);
});

describe("Clear previously saved values", () => {
  const paths = [PATH, OLD_PATH, SHARE_PATH];
  const earlier = (scenario: string, scope?: string) =>
    paths.flatMap(path => [inputsKey(path, scenario, scope), namedScenariosKey(path, scenario, scope)]);
  const clearOld = () => page.button("Clear previously saved values").click();

  it("asks first, and deletes only what this reader saved in this calculator", () => {
    for (const scope of [undefined, "anna", "ben"]) {
      for (const key of [...earlier("tax", scope), ...earlier("other", scope)]) store.data.set(key, "old");
    }
    const before = [...store.data.keys()];
    start("anna");
    confirm.mockReturnValue(false);
    clearOld();
    expect([...store.data.keys()]).toEqual(before);

    confirm.mockReturnValue(true);
    clearOld();
    expect(before.filter(key => !store.data.has(key))).toEqual(earlier("tax", "anna"));
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("says whether everything is gone", () => {
    for (const key of earlier("tax")) store.data.set(key, "old");
    start();
    confirm.mockReturnValue(true);
    store.refuses = (operation, key) => operation === "remove" && key === earlier("tax")[3];
    clearOld();
    expect(page.status()).toBe(CONSENT_STATUS.oldMayRemain.en);
    store.refuses = () => false;
    clearOld();
    expect(page.status()).toBe(CONSENT_STATUS.oldCleared.en);
    expect(store.data.size).toBe(0);
  });

  it("deletes nothing when another calculator has the same ID: the values may be that one's", () => {
    for (const key of earlier("tax")) store.data.set(key, "old");
    start();
    page.block("tax");
    confirm.mockReturnValue(true);
    clearOld();
    expect(store.changes).toEqual([]);
  });
});

describe("a second calculator with the same ID that comes later", () => {
  it("makes it impossible to agree: both would have one record", async () => {
    start();
    runtime.edit(5);
    page.block("tax");
    page.checkbox().click();
    await settle();
    expect(page.checkbox().checked).toBe(false);
    expect(store.changes).toEqual([]);
  });

  it("ends the saving under a consent", async () => {
    start();
    await agree(5);
    page.block("tax");
    runtime.edit(6);
    await settle();
    expect(page.checkbox().checked).toBe(false);
    expect(saved()?.values?.get("amount")).toBe(5);
  });
});
