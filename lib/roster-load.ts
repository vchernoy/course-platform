import { customerOfOffering } from "@/lib/content-roots";
import { loadAccessChanges, loadAllEnrollmentRecords, loadCreditEnrollments, loadHouseholds } from "@/lib/enrollment-records";
import { listOfferingSlugs, loadOffering } from "@/lib/offerings";
import { buildRoster, type RosterRow } from "@/lib/roster";
import { loadStudentFileRows, loadStudentsForCustomer, todayUtc } from "@/lib/students";

/** Every roster row of one customer (all their offerings, past flows too) and the offering titles. */
export function loadRoster(customer: string): { rows: RosterRow[]; titles: Record<string, string> } {
  const rows = buildRoster({
    records: loadAllEnrollmentRecords(customer),
    files: loadStudentFileRows(customer),
    credits: loadCreditEnrollments(customer),
    changes: loadAccessChanges(customer),
    households: loadHouseholds(customer),
    effective: loadStudentsForCustomer(customer),
    today: todayUtc(),
  });
  const titles: Record<string, string> = {};
  for (const slug of listOfferingSlugs()) {
    if (customerOfOffering(slug) !== customer) continue;
    try {
      titles[slug] = loadOffering(slug).title;
    } catch {
      // A broken offering keeps its slug as the label.
    }
  }
  return { rows, titles };
}
