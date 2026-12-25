import {
  loadAccessChanges,
  loadAccountNames,
  loadAllEnrollmentRecords,
  loadCreditEnrollments,
  loadCredits,
  loadHouseholdEvents,
  type AccountName,
  type EnrollmentRecord,
} from "@/lib/enrollment-records";
import { loadPastStudents, type PastStudent } from "@/lib/past-students";
import { loadStudentFileRows, normalizeEmail } from "@/lib/students";

/** People's names by normalized email, for showing next to emails on admin pages. */
export type PersonNames = ReadonlyMap<string, string>;

/**
 * Names known for a customer's people, the best one for each email:
 *
 * 1. the name given at Stripe Checkout (the latest payment with one);
 * 2. the name on their account, as kept with what they did signed in (`accounts`, the last one wins);
 * 3. the one in past-students.yaml.
 *
 * What someone signed out typed (a contact form, "Notify me") is never here, because anyone can type
 * anyone's email: it shows only on their own message, marked as typed. Pure: the loader below reads
 * the files.
 */
export function personNames(
  records: readonly Pick<EnrollmentRecord, "email" | "name" | "paidAt">[],
  past: readonly Pick<PastStudent, "email" | "name">[] = [],
  accounts: readonly AccountName[] = []
): Map<string, string> {
  const out = new Map<string, string>();
  const put = (p: { email: string; name?: string }) => {
    const name = p.name?.trim();
    if (name) out.set(normalizeEmail(p.email), name);
  };
  past.forEach(put);
  accounts.forEach(put);
  [...records].sort((a, b) => a.paidAt.localeCompare(b.paidAt)).forEach(put);
  return out;
}

/** The name known for an email, if any. */
export function nameOf(names: PersonNames, email: string): string | undefined {
  return names.get(normalizeEmail(email));
}

/** `accounts`: names the page already read from people's accounts now, after the ones in the records. */
export function loadPersonNames(customer: string, accounts: readonly AccountName[] = []): Map<string, string> {
  return personNames(loadAllEnrollmentRecords(customer), loadPastStudents(customer), [...loadAccountNames(customer), ...accounts]);
}

/**
 * Whether the customer's records know this email as a student's, now or earlier: a payment (refunded
 * too), a credit, access given by hand (students.yaml or the admin), a place in a household, asked for
 * or given, or a purchase on the previous platform. Reads every source before it compares, so it
 * takes the same time for anyone.
 */
export function isKnownPerson(customer: string, email: string): boolean {
  const known = [
    ...loadAllEnrollmentRecords(customer),
    ...loadCreditEnrollments(customer),
    ...loadCredits(customer),
    ...loadStudentFileRows(customer),
    ...loadAccessChanges(customer),
    ...loadHouseholdEvents(customer).flatMap((h) => [{ email: h.email }, ...(h.host ? [{ email: h.host }] : [])]),
    ...loadPastStudents(customer),
  ];
  return new Set(known.map((p) => normalizeEmail(p.email))).has(normalizeEmail(email));
}
