/**
 * Reader inputs of ActiveMD blocks, remembered in this browser (#95). The same snapshot format as
 * TypeBridge: `{ version: 1, values: [[name, number], …] }`. Values are only a hint: the runtime's
 * `mount(…, { initialInputs })` validates each one against the model and the controls' bounds and
 * drops what no longer fits, so an author's edit never breaks a page.
 *
 * Pure helpers; the browser side is in components/mdx/ActiveDocumentClient.tsx.
 */

export const INPUTS_KEY_PREFIX = "active-inputs:v1:";
export const MAX_INPUTS = 200;
export const MAX_SNAPSHOT_BYTES = 8 * 1024;
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** localStorage key of one block: the page path plus the block's position among remembered blocks. */
export function inputsKey(pathname: string, index: number): string {
  const path = pathname.split(/[?#]/)[0]!.slice(0, 512) || "/";
  return `${INPUTS_KEY_PREFIX}${path}:${Math.max(0, Math.floor(index))}`;
}

/** A stored snapshot as a map, or null when it isn't one (wrong version, bad names or numbers, too big). */
export function parseSnapshot(raw: string | null | undefined): Map<string, number> | null {
  if (!raw || raw.length > MAX_SNAPSHOT_BYTES) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { version, values } = value as { version?: unknown; values?: unknown };
  if (version !== 1 || !Array.isArray(values) || values.length > MAX_INPUTS) return null;
  const out = new Map<string, number>();
  for (const entry of values) {
    if (!Array.isArray(entry) || entry.length !== 2) return null;
    const [name, n] = entry as [unknown, unknown];
    if (typeof name !== "string" || !NAME.test(name) || typeof n !== "number" || !Number.isFinite(n)) return null;
    out.set(name, n);
  }
  return out;
}

/** The snapshot to store, or null when there is nothing worth keeping or it would be too big. */
export function serializeSnapshot(values: ReadonlyMap<string, number>): string | null {
  const entries = [...values].filter(([name, n]) => NAME.test(name) && Number.isFinite(n));
  if (!entries.length || entries.length > MAX_INPUTS) return null;
  const text = JSON.stringify({ version: 1, values: entries });
  return text.length > MAX_SNAPSHOT_BYTES ? null : text;
}

type InputMap = ReadonlyMap<string, number | readonly number[]>;
/** Checkbox groups and multiple selects return canonical sorted arrays. Compare by value, including after Reset. */
export function sameInputs(a: InputMap, b: InputMap): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    const other = b.get(k);
    if (Object.is(other, v)) continue;
    if (typeof v === "number" || !Array.isArray(other) || v.length !== other.length || v.some((n, i) => n !== other[i])) return false;
  }
  return true;
}
