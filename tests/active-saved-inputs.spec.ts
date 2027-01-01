import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { removeEarlierCopies } from "../components/mdx/active-document/earlier-copies";
import { readInputs, savedElsewhere, savedPlace, writeInputs } from "../components/mdx/active-document/saved-inputs";
import { MAX_SNAPSHOT_BYTES, serializeSnapshot, type InputValue } from "../lib/active-inputs";
import { FakeStorage } from "./fake-browser-storage";

const KEY = "active-inputs:v1:/s/blog/new:0";
const LEGACY = "active-inputs:v1:/s/blog/old:0";
const defaults = new Map<string, InputValue>([["amount", 1]]);
const values = new Map<string, InputValue>([["amount", 5]]);
const text = serializeSnapshot(values)!;
let store: FakeStorage;
beforeEach(() => {
  store = new FakeStorage();
  vi.stubGlobal("window", { localStorage: store });
});
afterEach(() => { vi.unstubAllGlobals(); });
/** A browser that refuses access to its storage at all. */
const block = () => vi.stubGlobal("window", { get localStorage() { throw new Error("blocked"); } });

describe("where a calculator saves its inputs", () => {
  it("by position or ID, for one reader, with the key from before the page moved", () => {
    expect(savedPlace("/s/blog/new", "/s/blog/old", 0)).toEqual({ key: KEY, legacyKey: LEGACY });
    expect(savedPlace("/s/blog/new", undefined, "loan", "anna")).toEqual({ key: "active-inputs:v1:u.anna:/s/blog/new:scenario:loan", legacyKey: undefined });
    // A page that hasn't moved has no second key: clearing that would delete what was just saved.
    expect(savedPlace("/s/blog/new", "/s/blog/new", 0)).toEqual({ key: KEY, legacyKey: undefined });
  });
});

describe("saving the inputs of a calculator", () => {
  it("removes the old page's copy only after the new one is there", () => {
    store.data.set(LEGACY, text);
    expect(writeInputs({ key: KEY, legacyKey: LEGACY }, values, defaults)).toBe(true);
    expect(store.changes).toEqual(["set " + KEY, "remove " + LEGACY]);
    expect(readInputs(KEY)).toEqual(values);
  });

  it("clears the old page's copy first, so that it can't come back after a Reset", () => {
    store.data.set(KEY, text).set(LEGACY, text);
    expect(writeInputs({ key: KEY, legacyKey: LEGACY }, null, defaults)).toBe(true);
    expect(store.changes).toEqual(["remove " + LEGACY, "remove " + KEY]);
    expect(store.data.size).toBe(0);
  });

  it("touches no key of another calculator", () => {
    store.data.set("active-inputs:v1:/s/blog/new:1", text);
    writeInputs({ key: KEY }, values, defaults);
    writeInputs({ key: KEY }, null, defaults);
    expect([...store.data.keys()]).toEqual(["active-inputs:v1:/s/blog/new:1"]);
  });

  it("keeps the last good values when the new ones are too large", () => {
    store.data.set(KEY, text);
    const large = new Map<string, InputValue>([["amount", "x".repeat(MAX_SNAPSHOT_BYTES)]]);
    expect(writeInputs({ key: KEY, legacyKey: LEGACY }, large, defaults)).toBe(false);
    expect(store.changes).toEqual([]);
    expect(store.data.get(KEY)).toBe(text);
  });

  it("says so when storage is full, and keeps the old page's copy", () => {
    store.data.set(LEGACY, text);
    store.refuses = (operation) => operation === "set";
    expect(writeInputs({ key: KEY, legacyKey: LEGACY }, values, defaults)).toBe(false);
    expect([...store.data.keys()]).toEqual([LEGACY]);
  });

  it("works without storage", () => {
    block();
    expect(readInputs(KEY)).toBeNull();
    expect(writeInputs({ key: KEY }, values, defaults)).toBe(false);
    vi.stubGlobal("window", { localStorage: null });
    expect(readInputs(KEY)).toBeNull();
    expect(writeInputs({ key: KEY }, values, defaults)).toBe(false);
  });

  it("reads nothing from damaged or denied records", () => {
    store.data.set(KEY, "not json");
    expect(readInputs(KEY)).toBeNull();
    store.refuses = (operation) => operation === "get";
    expect(readInputs(KEY)).toBeNull();
  });
});

describe("what another tab has saved", () => {
  const event = (key: string | null, newValue: string | null) => savedElsewhere({ key, newValue }, KEY);
  it("new values, a cleared record, or all data cleared", () => {
    expect(event(KEY, text)).toEqual(values);
    expect(event(KEY, null)).toBeNull();
    expect(event(null, null)).toBeNull();
  });
  it("nothing for another key or values it can't read", () => {
    expect(event(LEGACY, text)).toBeUndefined();
    expect(event(LEGACY, null)).toBeUndefined();
    expect(event(KEY, "not json")).toBeUndefined();
    expect(event(KEY, "")).toBeUndefined();
  });
});

describe("clearing what a sensitive calculator saved before", () => {
  const PATH = "/s/blog/new", OLD = "/s/blog/old";
  const own = (path: string, scope = "") => ["active-inputs:v1:" + scope + path + ":scenario:tax", "active-scenarios:v1:" + scope + path + ":tax"];

  it("removes exactly its own keys, on every path of the page, and never reads a value", () => {
    const others = [KEY, "active-inputs:v1:/s/blog/new:scenario:taxes", "active-inputs-opt-in:v1:/s/blog/new:scenario:tax", ...own(PATH, "u.anna:"), ...own("/s/blog/third")];
    for (const key of [...own(PATH), ...own(OLD), ...others]) store.data.set(key, text);
    expect(removeEarlierCopies([PATH, OLD, undefined, PATH], "tax")).toBe(true);
    expect([...store.data.keys()]).toEqual(others);
    expect(store.reads).toEqual([]);
    expect(store.changes).toHaveLength(4);
  });

  it("removes only this reader's", () => {
    for (const key of [...own(PATH), ...own(PATH, "u.anna:")]) store.data.set(key, text);
    expect(removeEarlierCopies([PATH], "tax", "anna")).toBe(true);
    expect([...store.data.keys()]).toEqual(own(PATH));
  });

  it("doesn't claim success when storage refuses or is blocked", () => {
    store.refuses = (operation, key) => operation === "remove" && key.includes("scenarios");
    expect(removeEarlierCopies([PATH], "tax")).toBe(false);
    vi.stubGlobal("window", { localStorage: null });
    expect(removeEarlierCopies([PATH], "tax")).toBe(false);
    block();
    expect(removeEarlierCopies([PATH], "tax")).toBe(false);
  });
});
