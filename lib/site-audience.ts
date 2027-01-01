/**
 * Who a site or one of its pages is for, as site.yaml says it: `visibility`, `sharedWith` and
 * `access`, for the whole site and per page (lib/site-page-settings.ts). What follows from them for
 * one visitor is in lib/site-access.ts.
 */
import { isSafeSlug } from "@/lib/slug";
import { normalizeEmail } from "@/lib/students";
import type { Visibility } from "@/lib/yaml-fields";

export type SiteVisibility = Visibility;

/** How open a visibility is: a page may not be more open than its site. */
export const VISIBILITY_RANK: Record<SiteVisibility, number> = { private: 0, unlisted: 1, public: 2 };

/**
 * Who may read a page once it is open and visible (#47), on top of `visibility` (which only decides
 * listing and indexing): `public` (default), `members` (anyone signed in), or user groups of the
 * customer (`group:<id>`, config/groups.yaml in the private users source; any of several).
 * Everyone else sees the title, the first paragraph and how to get in; the page is not indexed.
 */
export type SiteAccess = { kind: "public" } | { kind: "members" } | { kind: "groups"; groups: string[] };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function prefix(msg: string) {
  return `site.yaml: ${msg}`;
}

/** Emails (normalized). `visibility` is the one in effect for the `holder` of the list: only a private one is shared. */
export function parseSharedWith(raw: unknown, where: string, visibility: SiteVisibility, holder: "site" | "page"): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw new Error(prefix(`${where} must be a list of email addresses`));
  const out: string[] = [];
  for (const [i, item] of raw.entries()) {
    // Never echo the value: it is an email address.
    if (typeof item !== "string" || !EMAIL.test(item.trim())) {
      throw new Error(prefix(`${where}[${i}] must be an email address`));
    }
    const email = normalizeEmail(item);
    if (!out.includes(email)) out.push(email);
  }
  if (visibility !== "private") throw new Error(prefix(`${where} only applies to a private ${holder} (visibility: private)`));
  return out;
}

/** `public` | `members` | `group:<id>` | a list of `group:<id>` (any of them). */
export function parseSiteAccess(raw: unknown, where: string): SiteAccess | undefined {
  if (raw === undefined) return undefined;
  const items = Array.isArray(raw) ? raw : [raw];
  const err = () => new Error(prefix(`${where} must be public, members, group:<id>, or a list of group:<id>`));
  if (!items.length || !items.every((x) => typeof x === "string")) throw err();
  const vals = (items as string[]).map((x) => x.trim());
  if (vals.length === 1 && vals[0] === "public") return { kind: "public" };
  if (vals.length === 1 && vals[0] === "members") return { kind: "members" };
  const groups: string[] = [];
  for (const v of vals) {
    const m = /^group:(.+)$/.exec(v);
    if (!m || !isSafeSlug(m[1]!)) throw err();
    if (!groups.includes(m[1]!)) groups.push(m[1]!);
  }
  return { kind: "groups", groups };
}
