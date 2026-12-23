import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { carryOverOldValues, type PageBlock } from "../lib/active-carry-over";
import { idsKey, inputsKey, serializeSnapshot } from "../lib/active-inputs";

const PAGE = "/offerings/course/loans";
const at = (block: number | string, scope?: string) => inputsKey(PAGE, block, scope);
const snapshot = (values: Record<string, number>) => serializeSnapshot(new Map(Object.entries(values)))!;

function storage(entries: Record<string, string> = {}, room = Infinity) {
  const map = new Map(Object.entries(entries));
  return {
    map,
    get length() { return map.size; },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    removeItem: (key: string) => { map.delete(key); },
    setItem: (key: string, value: string) => {
      if (map.size >= room && !map.has(key)) throw new Error("quota");
      map.set(key, value);
    },
  };
}

const block = (fields: string, id?: string, accepts = true): PageBlock => ({ id, fields: () => fields.split(" "), accepts: () => accepts });
const LOAN = snapshot({ amount: 5000, rate: 7 });
const TRIP = snapshot({ days: 3 });

describe("old values of a calculator that gets an ID (#294)", () => {
  it("move once from its position to the ID, in any order of fields", () => {
    const store = storage({ [at(0)]: TRIP, [at(1)]: LOAN });
    const blocks = [block("days"), block("rate amount", "loan")];
    carryOverOldValues(store, PAGE, blocks);
    assert.deepEqual([...store.map], [[at(0), TRIP], [at("loan"), LOAN], [idsKey(PAGE), '["loan"]']]);

    // Reset clears the ID's values. What is saved at the position later is somebody else's.
    store.removeItem(at("loan"));
    store.setItem(at(1), LOAN);
    carryOverOldValues(store, PAGE, blocks);
    assert.equal(store.getItem(at("loan")), null);
    assert.equal(store.getItem(at(1)), LOAN);
  });

  const stays = (name: string, entries: Record<string, string>, blocks: PageBlock[], ids = '["loan"]') =>
    it(`stay where they are: ${name}`, () => {
      const store = storage(entries);
      for (let visit = 0; visit < 2; visit++) {
        carryOverOldValues(store, PAGE, blocks);
        assert.deepEqual(Object.fromEntries(store.map), { ...entries, [idsKey(PAGE)]: ids });
      }
    });
  stays("a field was added", { [at(0)]: LOAN }, [block("amount rate years", "loan")]);
  stays("a field was removed", { [at(0)]: LOAN }, [block("amount", "loan")]);
  stays("a field was renamed", { [at(0)]: LOAN }, [block("amount percent", "loan")]);
  stays("another calculator has the same fields", { [at(0)]: LOAN }, [block("amount rate", "loan"), block("amount rate")]);
  stays("two with the same fields both got IDs", { [at(0)]: LOAN }, [block("amount rate", "loan"), block("amount rate", "car")], '["loan","car"]');
  stays("the same fields are saved for a calculator that is gone", { [at(0)]: LOAN, [at(1)]: LOAN }, [block("amount rate", "loan")]);
  stays("the values are at another position", { [at(1)]: LOAN }, [block("amount rate", "loan"), block("days")]);
  stays("a value doesn't fit any more", { [at(0)]: LOAN }, [block("amount rate", "loan", false)]);
  stays("the ID has values", { [at(0)]: LOAN, [at("loan")]: snapshot({ amount: 1, rate: 1 }) }, [block("amount rate", "loan")]);
  stays("the saved text is damaged", { [at(0)]: "not json" }, [block("amount rate", "loan")]);

  it("an ID opened once without old values never takes any later", () => {
    const store = storage();
    carryOverOldValues(store, PAGE, [block("amount rate", "loan")]);
    // An unnamed calculator stands in its place for a while, then is removed.
    store.setItem(at(0), LOAN);
    carryOverOldValues(store, PAGE, [block("amount rate", "loan")]);
    assert.equal(store.getItem(at("loan")), null);
  });

  it("a page without IDs is left alone", () => {
    const store = storage({ [at(0)]: LOAN, [at(1)]: LOAN });
    carryOverOldValues(store, PAGE, [block("amount rate"), block("amount rate")]);
    assert.deepEqual([...store.map], [[at(0), LOAN], [at(1), LOAN]]);
  });

  it("each reader's and each page's values stay their own", () => {
    const other = inputsKey(PAGE + "-2", 0, "anna");
    const store = storage({ [at(0)]: LOAN, [at(0, "anna")]: LOAN, [other]: LOAN });
    carryOverOldValues(store, PAGE, [block("amount rate", "loan")], "boris");
    assert.deepEqual([...store.map.keys()], [at(0), at(0, "anna"), other, idsKey(PAGE, "boris")]);
    carryOverOldValues(store, PAGE, [block("amount rate", "loan")], "anna");
    assert.equal(store.getItem(at("loan", "anna")), LOAN);
    assert.deepEqual([at(0), at(0, "anna"), other].map((key) => store.getItem(key)), [LOAN, null, LOAN]);
  });

  it("full storage loses nothing, and the next visit tries again", () => {
    const full = storage({ [at(0)]: LOAN }, 1);
    assert.throws(() => carryOverOldValues(full, PAGE, [block("amount rate", "loan")]), /quota/);
    assert.deepEqual([...full.map], [[at(0), LOAN]]);
    const store = storage(Object.fromEntries(full.map));
    carryOverOldValues(store, PAGE, [block("amount rate", "loan")]);
    assert.equal(store.getItem(at("loan")), LOAN);
  });

  it("a damaged list of IDs can't tell which are new, so nothing moves", () => {
    for (const list of ["not json", "{}", '["Bad ID"]']) {
      const store = storage({ [at(0)]: LOAN, [idsKey(PAGE)]: list });
      carryOverOldValues(store, PAGE, [block("amount rate", "loan")]);
      assert.deepEqual([...store.map], [[at(0), LOAN], [idsKey(PAGE), '["loan"]']]);
    }
  });
});
