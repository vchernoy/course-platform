/**
 * The rules that offering.yaml (lib/offering-yaml.ts) and site.yaml (lib/site-yaml.ts) have in
 * common: the same check, the same message after the file's name, the same value. `file` is that
 * name; `where` names the field. Like lib/offering-release.ts, which both files use too.
 */
import { MESSENGER_ERROR, parseMessengerLink } from "@/lib/messenger";

export type Visibility = "private" | "public" | "unlisted";

const VISIBILITIES = new Set<string>(["private", "public", "unlisted"] satisfies Visibility[]);

/** The whole parsed file. */
export function requireRoot(raw: unknown, file: string): Record<string, unknown> {
  if (raw === null || typeof raw !== "object") {
    throw new Error(`${file}: root must be a mapping (object). Got: ${String(raw)}`);
  }
  return raw as Record<string, unknown>;
}

/** The `title:` of the course or the site. */
export function requireTitle(raw: unknown, file: string): string {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error(`${file}: "title" is required and must be a non-empty string`);
  }
  return raw.trim();
}

/** One entry of a list of mappings. */
export function requireObject(raw: unknown, where: string, file: string): Record<string, unknown> {
  if (raw === null || typeof raw !== "object") throw new Error(`${file}: ${where} must be an object`);
  return raw as Record<string, unknown>;
}

export function requireText(raw: unknown, where: string, file: string): string {
  if (typeof raw !== "string" || !raw.trim()) throw new Error(`${file}: ${where} must be a non-empty string`);
  return raw.trim();
}

export function parseVisibility(raw: unknown, where: string, file: string): Visibility | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || !VISIBILITIES.has(raw.trim())) {
    throw new Error(`${file}: ${where} must be one of: private | public | unlisted`);
  }
  return raw.trim() as Visibility;
}

export function parseMessenger(raw: unknown, file: string): string | undefined {
  if (raw === undefined) return undefined;
  const link = parseMessengerLink(raw);
  if (!link) throw new Error(`${file}: ${MESSENGER_ERROR}`);
  return link;
}

/** The fields that are set, in the same order: a field the file leaves out has no key in the result. */
export function definedFields<T extends object>(fields: T): T {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as T;
}
