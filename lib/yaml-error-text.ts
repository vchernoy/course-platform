/**
 * What a log, an alert or a page may say about a file that isn't YAML. The `yaml` package repeats parts
 * of the file in its messages: the value it stopped at, and then the whole line. That may be a secret of a
 * course, so only what is wrong and where is kept; the author finds the line by its number.
 * Dependency-free: errors are told apart by name, so that lib/log-error.ts can use it anywhere.
 */

/**
 * What the first line repeats from the file: "Unresolved alias (…): abc123", "The !abc123! tag has no suffix",
 * "Invalid escape sequence \Uabc123". In "Missing , or : between flow map items" the colon is meant. The place
 * may be missing at the end: when what is repeated has a line break, the place is on a later line.
 */
const PART_OF_THE_FILE = /(?<=\S): .*?(?=(?: at line \d+, column \d+:?)?$)|(?<=^The) !.*(?= tag has no suffix)|(?<=^Invalid escape sequence) .*?(?=(?: at line \d+, column \d+:?)?$)/;

/** What is wrong in a file that isn't YAML, in one line without any part of the file; null for any other error. */
export function yamlErrorText(e: unknown): string | null {
  if (!(e instanceof Error)) return null;
  // The second is for an unknown `*alias`.
  if (e.name !== "YAMLParseError" && !(e instanceof ReferenceError && e.message.startsWith("Unresolved alias"))) return null;
  return e.message.split("\n")[0]!.replace(PART_OF_THE_FILE, "");
}

/** The message of any error about a file of the content: as it is, or without the file's parts when it isn't YAML. */
export function fileErrorText(e: unknown): string {
  return yamlErrorText(e) ?? (e instanceof Error ? e.message : String(e));
}
