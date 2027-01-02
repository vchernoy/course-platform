/**
 * The team page (/admin/guide): a Markdown file each customer keeps in a private source,
 * `content/admin-guide.md`, with what works, what's coming and how to test. Every admin of that
 * customer (owner, editor or viewer) sees it; nobody else, and never another customer's.
 */
import fs from "node:fs";
import path from "node:path";
import { loadAdminsForCustomer, emailIsAdminFromConfig } from "@/lib/admins";
import { contentRoots, listCustomerIds, readContentFile } from "@/lib/content-roots";
import { logErrorText } from "@/lib/log-error";

export const ADMIN_GUIDE_FILE = "content/admin-guide.md";
const MAX_GUIDE_CHARS = 200_000;

export type AdminGuide = { customer: string; source: string };

/** The guides this admin may read: one per customer they are an admin of that has the file. */
export function adminGuidesFor(email: string | undefined): AdminGuide[] {
  if (!email) return [];
  const out: AdminGuide[] = [];
  for (const customer of listCustomerIds()) {
    let isAdmin = false;
    try {
      isAdmin = emailIsAdminFromConfig(loadAdminsForCustomer(customer), email);
    } catch (e) {
      console.error(`[admin-guide] ${customer}: ${logErrorText(e)}`);
    }
    if (!isAdmin) continue;
    const parts = contentRoots()
      .filter((r) => r.customer === customer)
      .map((r) => path.join(/*turbopackIgnore: true*/ r.dir, ADMIN_GUIDE_FILE))
      .filter((f) => fs.existsSync(/*turbopackIgnore: true*/ f))
      .map((f) => readContentFile(f).trim())
      .filter(Boolean);
    if (parts.length) out.push({ customer, source: parts.join("\n\n").slice(0, MAX_GUIDE_CHARS) });
  }
  return out;
}
