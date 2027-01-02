/**
 * Keys that offering.yaml or site.yaml doesn't have (#485). Ignoring one is dangerous: with
 * `drafts: true` a lesson that should be hidden is open. The list of known keys stands next to each
 * type, where the compiler compares the two; here a parsed file is compared with the lists.
 */

/**
 * One kind of mapping in the file. `name` is for messages, "a lesson". A key's value is the kind of
 * mapping it holds (or holds a list of), or `true` when there is nothing to look at below it: a plain
 * value, names that the author chooses, or a mapping whose own check refuses unknown keys. With `secret`,
 * the mapping holds a secret, and a message doesn't show an unknown key: a part of the secret may be in it.
 */
export type KnownKeys<K extends string = string> = { name: string; keys: Readonly<Record<K, true | KnownKeys>>; secret?: true };

/** Throws for the first unknown key, in the file's order. `where` names the mapping in the file, "lessons[2]"; the root has none. */
export function refuseUnknownKeys(raw: unknown, known: KnownKeys, file: string, where = ""): void {
  if (Array.isArray(raw)) return raw.forEach((item, i) => refuseUnknownKeys(item, known, file, `${where}[${i}]`));
  if (raw === null || typeof raw !== "object") return;
  for (const [key, value] of Object.entries(raw)) {
    const at = where ? `${where}.${key}` : key;
    // Written in YAML, `constructor` and `__proto__` are keys like any other.
    if (!Object.hasOwn(known.keys, key)) {
      const keys = Object.keys(known.keys);
      const name = nameIn(key, known.keys);
      const near = nearestKey(name, keys);
      const advice = near === name ? `write ${name}: and a space before the value` : near ? `did you mean ${near}?` : `use ${keys.join(", ")}`;
      const subject = !known.secret && SHOWN.test(key) ? at : `${where ? `${where} has` : "there is"} a key that`;
      throw new Error(`${file}: ${subject} is not ${known.name} setting (${advice})`);
    }
    const below = known.keys[key]!;
    if (below !== true) refuseUnknownKeys(value, below, file, at);
  }
}

/**
 * The unknown keys that a message shows: a word, or YAML's merge key `<<`. Any other may hold more than a name, such as an email
 * address or, when a space or colon is missing, the value (`passcode 998877`), and messages go to the
 * admin, the build log and the alerts.
 */
const SHOWN = /^(?:[\p{L}_-]{1,40}|<<)$/u;

/** The part of a key that is the name: in `title:Options`, `title=Options` and `title Options` the value is in the key too. */
function nameIn(key: string, known: object): string {
  const word = /^[\w-]+(?=\s+\S)/.exec(key)?.[0];
  return word && Object.hasOwn(known, word) ? word : key.split(/[:=]/)[0]!;
}

/**
 * Why the name of entry `index` under `list` (videos or resources) is refused. The name isn't shown:
 * without the space after the colon, the value is part of it.
 */
export const invalidAssetId = (list: string, index: number): string =>
  `invalid ${list} key (asset id) in entry ${index + 1}: use lowercase letters, digits and hyphens, and a space after the colon`;

/** The known key that `key` most likely stands for, if one is close: `drafts`, `opens_at`, `visiblity`. */
export function nearestKey(key: string, known: readonly string[]): string | undefined {
  const plain = (s: string) => s.toLowerCase().replace(/[-_\s]/g, "");
  let best: { key: string; typos: number } | undefined;
  for (const candidate of known) {
    const [a, b] = [plain(key), plain(candidate)];
    const allowed = Math.max(1, Math.floor(Math.max(a.length, b.length) / 3));
    if (Math.abs(a.length - b.length) > allowed) continue;
    const typos = typosBetween(a, b);
    if (typos <= allowed && (!best || typos < best.typos)) best = { key: candidate, typos };
  }
  return best?.key;
}

/** How many letters to add, leave out, change or swap with the next one to get from `a` to `b`. */
function typosBetween(a: string, b: string): number {
  // rows[i][j]: the same for the first i letters of a and the first j of b.
  const rows = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const changed = rows[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1);
      const swapped = i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1] ? rows[i - 2]![j - 2]! + 1 : Infinity;
      rows[i]![j] = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, changed, swapped);
    }
  }
  return rows[a.length]![b.length]!;
}
