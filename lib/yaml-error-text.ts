/**
 * What a log, an alert or a page may say about a file that isn't YAML. The `yaml` package repeats parts
 * of the file in its messages: the value it stopped at, and then the whole line. That may be a secret of a
 * course, so only what is wrong and where is kept; the author finds the line by its number.
 * Imports nothing, so that lib/log-error.ts can use it anywhere: errors are told apart by their names.
 */

/**
 * What the first line repeats from the file: "Unresolved alias (…): abc123", "The !abc123! tag has no suffix",
 * "Invalid escape sequence \Uabc123". In "Missing , or : between flow map items" the colon is meant. The place
 * may be missing at the end: when what is repeated has a line break, it is on a later line. `[^]` is any
 * character: for `.`, others than `\n` end a line too. A text that is clean already stays as it is.
 */
const PART_OF_THE_FILE =
  /(?<=\S): [^]*?(?=(?: at line \d+, column \d+:?)?$)|(?<=^The) ![^]*(?= tag has no suffix)|(?<=^(?:Invalid escape sequence|Unsupported YAML version))(?! at line \d) [^]*?(?=(?: at line \d+, column \d+:?)?$)/;

/** Errors of the package without a name of their own: an unknown `*alias`, an anchor that can't be one. */
const UNNAMED = /^(?:Unresolved alias|Anchor must not contain)/;

/** What is wrong in a file that isn't YAML, in one line without any part of the file; null for any other error. */
export function yamlErrorText(e: unknown): string | null {
  if (!(e instanceof Error) || (e.name !== "YAMLParseError" && !UNNAMED.test(e.message))) return null;
  const text = e.message.split("\n")[0]!.replace(PART_OF_THE_FILE, "");
  const place = (e as { linePos?: [{ line: number; col: number }, ...unknown[]] }).linePos?.[0];
  return place ? `${text.replace(/ at line \d+, column \d+:?$/, "")} at line ${place.line}, column ${place.col}:` : text;
}

/** The message of any error about a file of the content: as it is, or without the file's parts when it isn't YAML. */
export function fileErrorText(e: unknown): string {
  return yamlErrorText(e) ?? (e instanceof Error ? e.message : String(e));
}
