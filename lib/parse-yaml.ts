import yaml, { type Document, type ParsedNode } from "yaml";
import { yamlErrorText } from "./yaml-error-text"; // relative: also loaded by scripts

/**
 * How every YAML file is read. On its own the parser also prints warnings, each with the line of the file
 * that it is about, and that line may hold a secret of a course.
 */
const QUIET = { logLevel: "error" } as const;

/** An error of the parser as it may be logged, shown or put into another message (lib/yaml-error-text.ts). */
export function yamlError(e: unknown): unknown {
  const text = yamlErrorText(e);
  // A new one, because the stack of the parser's error repeats its message.
  return text === null ? e : Object.assign(new Error(text), { name: "YAMLParseError" });
}

/** As `yaml.parse`, `any`: the callers check what they get. */
export function parseYaml(text: string): any {
  try {
    return yaml.parse(text, QUIET);
  } catch (e) {
    throw yamlError(e);
  }
}

/** The file with its comments and layout, to change it or to look at its nodes. Its `errors` aren't thrown: see yamlError. */
export const parseYamlDocument = (text: string, options: yaml.ParseOptions & yaml.DocumentOptions & yaml.SchemaOptions = {}): Document.Parsed<ParsedNode> =>
  yaml.parseDocument(text, { ...options, ...QUIET });
