import { customerConfigFiles, readContentFile } from "@/lib/content-roots";
import { parseYaml } from "@/lib/parse-yaml";

/**
 * People who bought on the previous platform (XL), for the admin's Students table (#167):
 * `config/past-students.yaml` in the customer's private users source, a list of
 * `{ email, name?, purchases: [{ product, date, amount?, currency? }], unsubscribed? }`
 * (made by imports/xl/build_past_students.py). Reference only: nothing here grants access.
 * Entries that don't fit are skipped with a warning, so one bad row never hides the rest.
 */
export type PastPurchase = { product: string; date: string; amount?: number; currency?: string };
export type PastStudent = { email: string; name?: string; purchases: PastPurchase[]; unsubscribed?: true };

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function day(v: unknown): string | null {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  return typeof v === "string" && DAY.test(v.trim()) ? v.trim() : null;
}

/** Valid entries of a parsed file, and how many were skipped. Amounts are in major units (420 = $420). */
export function validatePastStudents(raw: unknown): { students: PastStudent[]; skipped: number } {
  const list = Array.isArray(raw) ? raw : [];
  const students: PastStudent[] = [];
  let skipped = 0;
  for (const item of list.slice(0, 20000)) {
    const r = item && typeof item === "object" && !Array.isArray(item) ? (item as Record<string, unknown>) : null;
    const email = typeof r?.email === "string" ? r.email.trim().toLowerCase() : "";
    if (!r || !EMAIL.test(email)) {
      skipped++;
      continue;
    }
    const purchases: PastPurchase[] = [];
    for (const p of Array.isArray(r.purchases) ? r.purchases.slice(0, 200) : []) {
      if (!p || typeof p !== "object") continue;
      const q = p as Record<string, unknown>;
      const date = day(q.date);
      const product = typeof q.product === "string" ? q.product.trim().slice(0, 300) : "";
      if (!date || !product) continue;
      const amount = typeof q.amount === "number" && Number.isFinite(q.amount) && q.amount >= 0 ? q.amount : undefined;
      const currency = typeof q.currency === "string" && /^[a-z]{3}$/i.test(q.currency) ? q.currency.toLowerCase() : undefined;
      purchases.push({ product, date, ...(amount !== undefined ? { amount } : {}), ...(currency ? { currency } : {}) });
    }
    const name = typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, 200) : undefined;
    students.push({ email, ...(name ? { name } : {}), purchases: purchases.sort((a, b) => a.date.localeCompare(b.date)), ...(r.unsubscribed === true ? { unsubscribed: true as const } : {}) });
  }
  return { students, skipped };
}

/** The customer's past students from every source (one entry per email; later sources add purchases). */
export function loadPastStudents(customer: string): PastStudent[] {
  const byEmail = new Map<string, PastStudent>();
  for (const file of customerConfigFiles(customer, "past-students.yaml")) {
    let parsed: unknown;
    try {
      parsed = parseYaml(readContentFile(file));
    } catch (e) {
      console.error(`[past-students] ${customer}: can't read a past-students.yaml: ${e instanceof Error ? e.name : "error"}`);
      continue;
    }
    const { students, skipped } = validatePastStudents(parsed);
    if (skipped) console.warn(`[past-students] ${customer}: skipped ${skipped} entries without a valid email`);
    for (const s of students) {
      const prev = byEmail.get(s.email);
      byEmail.set(s.email, prev ? { ...prev, ...s, purchases: [...prev.purchases, ...s.purchases].sort((a, b) => a.date.localeCompare(b.date)) } : s);
    }
  }
  return [...byEmail.values()];
}
