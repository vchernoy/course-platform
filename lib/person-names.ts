import { loadAllEnrollmentRecords, type EnrollmentRecord } from "@/lib/enrollment-records";
import { loadPastStudents, type PastStudent } from "@/lib/past-students";
import { normalizeEmail } from "@/lib/students";

/** People's names by normalized email, for showing next to emails on admin pages. */
export type PersonNames = ReadonlyMap<string, string>;

/**
 * Names known for a customer's people: the name given at Stripe Checkout (the latest payment
 * with one wins), else the one in past-students.yaml. Someone who never paid has no name here.
 * Pure: the loader below reads the files.
 */
export function personNames(records: readonly Pick<EnrollmentRecord, "email" | "name" | "paidAt">[], past: readonly Pick<PastStudent, "email" | "name">[] = []): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of past) {
    const name = p.name?.trim();
    if (name) out.set(normalizeEmail(p.email), name);
  }
  for (const r of [...records].sort((a, b) => a.paidAt.localeCompare(b.paidAt))) {
    const name = r.name?.trim();
    if (name) out.set(normalizeEmail(r.email), name);
  }
  return out;
}

/** The name known for an email, if any. */
export function nameOf(names: PersonNames, email: string): string | undefined {
  return names.get(normalizeEmail(email));
}

export function loadPersonNames(customer: string): Map<string, string> {
  return personNames(loadAllEnrollmentRecords(customer), loadPastStudents(customer));
}
