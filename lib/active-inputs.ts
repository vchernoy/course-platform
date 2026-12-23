/**
 * Local reader state (#95). Keep numeric snapshots in v1 and use v2 for nested numbers and v3 for text.
 * Storage is untrusted. Check the wire format here and let ActiveMD validate against
 * the current declarations and controls at mount.
 */

export const INPUTS_KEY_PREFIX = "active-inputs:v1:";
export const MAX_INPUTS = 200;
export const MAX_SNAPSHOT_BYTES = 8 * 1024;
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/**
 * The part of a storage key that says whose values (or reading marks) these are (#334, #347): `u.<scope>:` for a signed-in
 * reader (lib/reader-scope.ts), nothing for a signed-out one, whose keys stay as they were. Paths
 * start with "/", so the two can't be confused. A scoped reader never reads or changes other keys.
 */
export function readerKeyPart(scope: string | undefined): string {
  return scope === undefined ? "" : `u.${scope}:`;
}

/**
 * localStorage key of one block: `<prefix>[u.<scope>:]<path>:<block>`. A block is its position on
 * the page or `scenario:<id>`. Named blocks don't read positional snapshots; in lessons an old one
 * may move to a new ID once (lib/active-carry-over.ts).
 */
export function inputsKey(pathname: string, index: number | string, scope?: string): string {
  const prefix = INPUTS_KEY_PREFIX + readerKeyPart(scope);
  const page = pathname.split(/[?#]/)[0] || "/";
  if (typeof index === "string") return `${prefix}${page}:scenario:${index}`;
  const path = page.slice(0, 512);
  return `${prefix}${path}:${Math.max(0, Math.floor(index))}`;
}

/** localStorage key of the IDs whose old positional values were already looked at on a page. */
export function idsKey(pathname: string, scope?: string): string {
  return `${INPUTS_KEY_PREFIX}${readerKeyPart(scope)}${pathname.split(/[?#]/)[0] || "/"}:ids`;
}

type InputRecord = { readonly [field: string]: InputValue };
export type InputValue = string | number | readonly InputValue[] | InputRecord;
export type InputMap = ReadonlyMap<string, InputValue>;

// Bound traversal before stringifying, even if a host supplies a cyclic or shared graph.
const bytes = (s: string) => new TextEncoder().encode(s).length;
function validEntries(values: unknown, version: number): values is [string, InputValue][] {
  if (!Array.isArray(values) || !values.length || values.length > MAX_INPUTS) return false;
  const seen = new Set<string>();
  let remaining = 4096;
  let slots = 2000;
  let textBytes = 0;
  function valid(value: unknown, depth: number): boolean {
    if (--remaining < 0 || depth > 32) return false;
    if (typeof value === "number") return Number.isFinite(value);
    if (typeof value === "string") {
      if (version !== 3 || value.length > 4096 || /[\uD800-\uDFFF]/u.test(value)) return false;
      const size = bytes(value);
      textBytes += size;
      return size <= 4096 && textBytes <= MAX_SNAPSHOT_BYTES;
    }
    if (version === 1 || !value || typeof value !== "object") return false;
    if (Array.isArray(value)) {
      if (value.length > 256 || (slots -= value.length) < 0) return false;
      for (const item of value) if (!valid(item, depth + 1)) return false;
      return true;
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return false;
    return Object.entries(value).every(([key, item]) =>
      NAME.test(key) && key !== "__proto__" && key !== "prototype" && key !== "constructor" && valid(item, depth + 1));
  }
  for (const entry of values) {
    if (!Array.isArray(entry) || entry.length !== 2) return false;
    const [name, value] = entry;
    if (typeof name !== "string" || !NAME.test(name) || seen.has(name) || !valid(value, 0)) return false;
    seen.add(name);
  }
  return true;
}

export function parseSnapshot(raw: string | null | undefined): Map<string, InputValue> | null {
  if (!raw || raw.length > MAX_SNAPSHOT_BYTES || bytes(raw) > MAX_SNAPSHOT_BYTES) return null;
  try {
    const { version, values } = JSON.parse(raw);
    if (![1, 2, 3].includes(version) || !validEntries(values, version)) return null;
    return new Map(values);
  } catch {
    return null;
  }
}

/** Prefer full snapshots. Large authored defaults can be reconstructed at mount. */
export function serializeSnapshot(values: InputMap, defaults?: InputMap): string | null {
  const full = encode(values);
  if (full || !defaults) return full;
  return encode(new Map([...values].filter(([name, value]) => !sameValue(value, defaults.get(name)))));
}

function encode(values: InputMap): string | null {
  if (values.size > MAX_INPUTS) return null;
  const entries = [...values];
  if (!validEntries(entries, 3)) return null;
  const version = !validEntries(entries, 2) ? 3 : entries.some(([, value]) => typeof value !== "number") ? 2 : 1;
  const text = JSON.stringify({ version, values: entries });
  return text.length > MAX_SNAPSHOT_BYTES || bytes(text) > MAX_SNAPSHOT_BYTES ? null : text;
}

/** Compare nested arrays in order and records by field, regardless of field order. */
export function sameValue(a: InputValue | undefined, b: InputValue | undefined): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((n, i) => n === b[i] || sameValue(n, b[i]));
  }
  const ra = a as InputRecord;
  const rb = b as InputRecord;
  const keys = Object.keys(ra);
  if (keys.length !== Object.keys(rb).length) return false;
  return keys.every((k) => Object.prototype.hasOwnProperty.call(rb, k) && sameValue(ra[k], rb[k]));
}

/** Compare all input values, including newly allocated structured defaults after Reset. */
export function sameInputs(a: InputMap, b: InputMap): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    if (!b.has(k) || !sameValue(v, b.get(k))) return false;
  }
  return true;
}
