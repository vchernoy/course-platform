import yaml, { type Document, type ParsedNode } from "yaml";

/**
 * How every YAML file is read. On its own the parser also prints warnings, each with the line of the file
 * that it is about, and that line may hold a secret of a course. Errors are thrown as before: log and show
 * them with lib/yaml-error-text.ts.
 */
const QUIET = { logLevel: "error" } as const;

/** As `yaml.parse`, `any`: the callers check what they get. */
export const parseYaml = (text: string): any => yaml.parse(text, QUIET);

/** The file with its comments and layout, to change it or to look at its nodes. */
export const parseYamlDocument = (text: string, options: yaml.ParseOptions & yaml.DocumentOptions & yaml.SchemaOptions = {}): Document.Parsed<ParsedNode> =>
  yaml.parseDocument(text, { ...options, ...QUIET });
