import type { EnrollmentRecord } from "@/lib/enrollment-records";
import { normalize } from "@/lib/household";

/**
 * The payment `email` made for `offering` that counts (records here are already non-refunded), the
 * latest one when there are several; null when this person didn't pay (e.g. a household member or a
 * hand-added student), so only payers can ask to add household members (#96).
 */
export function payerRecord(records: readonly EnrollmentRecord[], offering: string, email: string): EnrollmentRecord | null {
  const me = normalize(email);
  const mine = records.filter((r) => r.offering === offering && normalize(r.email) === me);
  return mine.sort((a, b) => (a.paidAt < b.paidAt ? 1 : -1))[0] ?? null;
}
