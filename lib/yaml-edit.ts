/**
 * Editing site.yaml and offering.yaml in place (#330): the admin changes the nodes it means to, and
 * comments, line endings, the order of fields and every field this code doesn't know stay.
 */
import { isDeepStrictEqual } from "node:util";
import { isMap, isScalar, isSeq, type Document, type Pair, type YAMLMap, type YAMLSeq } from "yaml";
import { parseYaml, parseYamlDocument, yamlError } from "@/lib/parse-yaml";

/**
 * The new text after `edit` changes the document's nodes. `change` is the same change on the parsed
 * file, whose result the new text must mean, unknown fields included: anything else (an unusual file,
 * say one where a list is shared through a YAML alias) throws, so a setting can never be lost
 * silently. `validate` throws on content the platform wouldn't load.
 */
export function editedYaml<T>(
  name: string,
  text: string,
  edit: (doc: Document.Parsed) => void,
  change: (raw: T) => T,
  validate: (raw: unknown) => unknown
): string {
  const crlf = text.includes("\r\n");
  const source = crlf ? text.replace(/\r\n/g, "\n") : text;
  const doc = parseYamlDocument(source);
  if (doc.errors.length) throw yamlError(doc.errors[0]);
  edit(doc);
  const next = doc.toString({
    lineWidth: 0, // never re-wrap long lines
    indentSeq: !/^[\w-]+:[ \t]*(#.*)?\n-[ \t]/m.test(source), // `- item` under its key, as the file has it
  });
  const after: unknown = parseYaml(next);
  if (!isDeepStrictEqual(after, change(parseYaml(source) as T))) throw new Error(`${name} can't be changed safely from here. Edit it by hand.`);
  validate(after);
  return crlf ? next.replace(/\n/g, "\r\n") : next;
}

/** A list, such as `navigation`; null when the file doesn't have it as a plain list. */
export function yamlList(doc: Document.Parsed, keys: (string | number)[]): YAMLSeq | null {
  const node = doc.getIn(keys);
  return isSeq(node) ? node : null;
}

/** A mapping's entry by its key as text (a slug like 2026 may be written as a number). */
export function yamlPair(map: YAMLMap, key: string): Pair | undefined {
  return map.items.find((p) => String(isScalar(p.key) ? p.key.value : p.key) === key);
}

/** The text of a scalar field, such as a list entry's `slug`. */
export function yamlText(node: unknown, key: string): string | null {
  const value = isMap(node) ? node.get(key) : undefined;
  return value === undefined || value === null ? null : String(value).trim();
}

/** Adds an entry to a list, on one line where the entry above is written so. */
export function appendToYamlList(doc: Document.Parsed, list: YAMLSeq, value: unknown): void {
  const entry = doc.createNode(value);
  const last = list.items.at(-1);
  if (isMap(last) && last.flow && isMap(entry)) entry.flow = true;
  list.items.push(entry);
}
