/** An ordinary calculator that remembers its inputs: what it tells the reader. The browser tests cover the rest. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startRemembered } from "../components/mdx/active-document/remembered";
import { inputsKey } from "../lib/active-inputs";
import { FakeStorage } from "./fake-browser-storage";
import { FakePage } from "./fake-page";

/** The ActiveMD runtime needs a real page. This stands for it: one input, `amount`. */
vi.mock("../components/mdx/active-document/session", () => ({
  authoredDefaults: () => new Map([["amount", 0]]),
  startRestartableSession: () => ({ current: () => new Map([["amount", 0]]), listen() {}, reset() {} }),
}));

let store: FakeStorage;
let page: FakePage;
beforeEach(() => {
  store = new FakeStorage();
  page = new FakePage();
  vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage: store }));
  vi.stubGlobal("document", page.document);
});
afterEach(() => { vi.unstubAllGlobals(); });

it.each([
  ["en", "Reset values", "Could not save this block. Changes may be lost on reload."],
  ["ru", "Сбросить значения", "Не удалось сохранить значения. При перезагрузке страницы изменения могут пропасть."],
] as const)("says in the page's language (%s) that it could not save, until it can", (language, label, message) => {
  const doc = page.block().querySelector(".active-doc") as HTMLElement;
  startRemembered(doc, { place: { key: inputsKey("/s/blog/plan", 0) }, language });
  store.refuses = () => true;
  page.button(label).click();
  expect(page.status()).toBe(message);
  store.refuses = () => false;
  page.button(label).click();
  expect(page.status()).toBe("");
});
