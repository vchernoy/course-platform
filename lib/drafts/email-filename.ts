import { createHash } from "node:crypto";
import { normalizeEmail } from "@/lib/students";

const MAX_BASENAME = 200;

/**
 * Stable filename fragment from an admin email, e.g. `user@gmail.com` → `user-gmail-com`.
 * Lowercase; rejects emails that cannot yield a safe basename.
 */
export function sanitizeDraftEmailBasename(email: string): string {
  const n = normalizeEmail(email);
  const at = n.lastIndexOf("@");
  if (at <= 0 || at === n.length - 1) {
    throw new Error("Invalid email for draft filename.");
  }
  const local = n.slice(0, at);
  const domain = n.slice(at + 1);
  if (!local || !domain) {
    throw new Error("Invalid email for draft filename.");
  }

  const safeLocal = local
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  const safeDomain = domain
    .replace(/\./g, "-")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);

  const combined = `${safeLocal || "user"}-${safeDomain || "invalid"}`.toLowerCase();
  if (combined.length > MAX_BASENAME) {
    throw new Error("Email produces draft basename that is too long.");
  }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(combined)) {
    throw new Error("Email cannot be mapped to a safe draft filename.");
  }
  return combined;
}

/**
 * Draft file names for an admin. `current` adds a hash of the normalized email to the readable
 * part, because the readable part alone collides (`john.smith@`, `john-smith@` and `john+smith@`
 * all give `john-smith-…`), and one admin would then see or overwrite another's draft. The hash
 * follows a double hyphen, which a legacy name never contains, so no legacy name can equal a
 * current one. `legacy` is the name drafts had before: still read, but only when the file says
 * this admin wrote it (`updatedBy`), and removed once the draft is saved again or deleted.
 */
export function draftEmailBasenames(email: string): { current: string; legacy: string } {
  const legacy = sanitizeDraftEmailBasename(email);
  const hash = createHash("sha256").update(normalizeEmail(email)).digest("hex").slice(0, 16);
  return { current: `${legacy}--${hash}`, legacy };
}

/**
 * Whether a stored draft belongs to this admin, by its `updatedBy`. Checked for every file read,
 * overwritten or deleted, current names included, so a file a name doesn't own is never used.
 */
export function draftIsOwn(updatedBy: string | undefined, email: string): boolean {
  return !!updatedBy && normalizeEmail(updatedBy) === normalizeEmail(email);
}
