import { customerOfOffering } from "@/lib/content-roots";
import { loadAccessChanges, loadAccountNames, loadAllEnrollmentRecords, loadCreditEnrollments, loadHouseholds } from "@/lib/enrollment-records";
import { listOfferingSlugs, loadOffering } from "@/lib/offerings";
import { loadAdminsForCustomer } from "@/lib/admins";
import { loadPastStudents } from "@/lib/past-students";
import { buildRoster, PAST_COURSE, PAST_COURSE_TITLE, rosterVisibleTo, type RosterRow } from "@/lib/roster";
import { loadStudentFileRows, loadStudentsForCustomer, todayUtc } from "@/lib/students";

/**
 * The roster rows of one customer that `viewer` may see (all their offerings, past flows too, for an
 * owner of the whole customer; otherwise only offerings they own), and those offerings' titles.
 */
export function loadRoster(customer: string, viewer: string | undefined): { rows: RosterRow[]; titles: Record<string, string> } {
  const admins = loadAdminsForCustomer(customer);
  const all = buildRoster({
    records: loadAllEnrollmentRecords(customer),
    files: loadStudentFileRows(customer),
    credits: loadCreditEnrollments(customer),
    changes: loadAccessChanges(customer),
    households: loadHouseholds(customer),
    effective: loadStudentsForCustomer(customer),
    today: todayUtc(),
    past: loadPastStudents(customer),
    accounts: loadAccountNames(customer),
  });
  const rows = rosterVisibleTo(all, admins, viewer);
  const visible = new Set(rows.map((r) => r.offering));
  const titles: Record<string, string> = {};
  for (const slug of listOfferingSlugs()) {
    if (customerOfOffering(slug) !== customer || !visible.has(slug)) continue;
    try {
      titles[slug] = loadOffering(slug).title;
    } catch {
      // A broken offering keeps its slug as the label.
    }
  }
  if (visible.has(PAST_COURSE)) titles[PAST_COURSE] = PAST_COURSE_TITLE;
  return { rows, titles };
}
