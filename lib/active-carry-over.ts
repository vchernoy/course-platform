/**
 * When a lesson's calculator first gets an ID (`scenario="…"`), the values a reader saved under its
 * position on the page move to the ID, once (#294). A position doesn't say whose values it holds:
 * the author may have moved, added or replaced calculators in the same change. Another calculator's
 * numbers would look like the reader's own, so with any doubt nothing moves and the calculator
 * starts from the author's values.
 */
import { MAX_INPUTS, idsKey, inputsKey, parseSnapshot, type InputMap } from "./active-inputs";
import { SCENARIO_ID } from "./active-scenario";

/** One calculator of the page. */
export type PageBlock = {
  /** Its ID, unless it has none or shares it with another calculator. */
  id?: string;
  /** The names of all its inputs. */
  fields: () => Iterable<string>;
  /** Whether it takes every one of these values as it is. */
  accepts: (values: InputMap) => boolean;
};

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

/** The IDs this reader has already opened on the page; null when the list can't be read. */
function readIds(raw: string | null): Set<string> | null {
  if (raw === null) return new Set();
  try {
    const ids: unknown = JSON.parse(raw);
    if (Array.isArray(ids) && ids.every((id) => typeof id === "string" && SCENARIO_ID.test(id))) return new Set(ids);
  } catch {
    // Not a list.
  }
  return null;
}

/** The same for two lists of fields in any order. */
const fieldSet = (names: Iterable<string>) => [...names].sort().join();

/** Field sets of everything saved by position on this page, one entry for each saved block. */
function positionalFieldSets(store: Store, pathname: string, scope?: string): string[] {
  const prefix = inputsKey(pathname, 0, scope).slice(0, -1);
  const found: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (!key?.startsWith(prefix) || !/^\d+$/.test(key.slice(prefix.length))) continue;
    const values = parseSnapshot(store.getItem(key));
    if (values) found.push(fieldSet(values.keys()));
  }
  return found;
}

/**
 * Moves old values to the IDs that are new to this reader, before any calculator of the page
 * starts. `blocks` are all of the page's calculators in order, since the old keys count them.
 * Each ID is looked at once, whether or not something moved: values that a later calculator saves
 * at the same position, or that were left when the reader pressed Reset, never come back into it.
 * Throws what the storage throws; the old values stay until the new copy is saved.
 */
export function carryOverOldValues(store: Store, pathname: string, blocks: readonly PageBlock[], scope?: string): void {
  if (!blocks.some((b) => b.id !== undefined)) return;
  const listKey = idsKey(pathname, scope);
  const known = readIds(store.getItem(listKey));
  const fresh = blocks.flatMap((block, position) =>
    block.id !== undefined && !known?.has(block.id) ? [{ id: block.id, block, position }] : []);
  if (!fresh.length) return;
  const ids = [...(known ?? []), ...fresh.map((f) => f.id)];
  // An unreadable or full list can't tell what is new.
  const moves = !known || ids.length > MAX_INPUTS ? [] : fresh.flatMap(({ id, block, position }) => {
    const from = inputsKey(pathname, position, scope);
    const to = inputsKey(pathname, id, scope);
    const raw = store.getItem(from);
    const values = parseSnapshot(raw);
    if (!raw || !values || store.getItem(to) !== null) return [];
    // A snapshot too large to save whole lacks fields, so it doesn't match either.
    const fields = fieldSet(values.keys());
    const alike = blocks.filter((b) => fieldSet(b.fields()) === fields);
    if (alike.length !== 1 || alike[0] !== block) return [];
    // Values of a calculator that is gone, or was elsewhere: either could be this one's.
    if (positionalFieldSets(store, pathname, scope).filter((f) => f === fields).length !== 1) return [];
    return block.accepts(values) ? [{ from, to, raw }] : [];
  });
  for (const { from, to, raw } of moves) {
    store.setItem(to, raw);
    store.removeItem(from);
  }
  store.setItem(listKey, JSON.stringify(ids.slice(-MAX_INPUTS)));
}
