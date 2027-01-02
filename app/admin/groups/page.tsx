import Link from "next/link";
import { Person } from "@/components/admin/Person";
import { loadPersonNames } from "@/lib/person-names";
import type { Metadata } from "next";
import { forbidden } from "next/navigation";
import { isCustomerOwnerFromConfig, loadAdminsForCustomer } from "@/lib/admins";
import { getCurrentUserEmail } from "@/lib/authz";
import { listCustomerIds } from "@/lib/content-roots";
import { accessMoves, latestAccessChanges } from "@/lib/access-changes";
import { loadAccessChanges, loadEnrollmentRecords, loadHouseholds } from "@/lib/enrollment-records";
import { groupMembers, loadGroupsForCustomer, manualStudentRows, type GroupMember } from "@/lib/user-groups";
import { fileErrorText } from "@/lib/yaml-error-text";

export const metadata: Metadata = { title: "Groups · Admin", robots: { index: false, follow: false } };

const VIA: Record<GroupMember["via"], string> = { email: "Listed", paid: "Paid", household: "Household of a payer", alumni: "students.yaml (alumni)" };

/**
 * Customer-wide owners (platform scope): the user groups of their customers (#47, config/groups.yaml in the users source) and who
 * is in each, with why (listed, a paid course, an alumni row).
 */
export default async function AdminGroupsPage() {
  const email = await getCurrentUserEmail();
  // Groups span a customer (paidFor shows who paid for which course, emails list people): only a
  // customer-wide owner (owner with a platform scope in that customer's admins.yaml) sees them.
  const customers = listCustomerIds()
    .filter((c) => isCustomerOwnerFromConfig(loadAdminsForCustomer(c), email))
    .sort();
  if (!customers.length) forbidden();

  const sections = customers.map((customer) => {
    try {
      const groups = Object.values(loadGroupsForCustomer(customer));
      const records = loadEnrollmentRecords(customer);
      const manual = manualStudentRows(customer);
      const households = loadHouseholds(customer);
      const changes = loadAccessChanges(customer);
      const latest = latestAccessChanges(changes);
      const moves = accessMoves(changes);
      return { customer, names: loadPersonNames(customer), groups: groups.map((g) => ({ g, members: groupMembers(g, records, manual, undefined, households, latest, moves) })) };
    } catch (e) {
      return { customer, error: fileErrorText(e) };
    }
  });

  return (
    <main>
      <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">Groups</h1>
      <p className="mt-2 max-w-3xl text-sm text-zinc-600">
        Groups of readers for pages with <code>access: group:&lt;id&gt;</code>. They&apos;re defined in <code>config/groups.yaml</code> of the private users
        source; changes show after the next deploy. See <Link href="https://github.com/vchernoy/course-platform/blob/main/docs/auth-and-visibility.md#user-groups" className="underline">the docs</Link>.
      </p>
      {sections.map((s) => (
        <section key={s.customer} className="mt-8">
          <h2 className="text-lg font-semibold text-zinc-900">{s.customer}</h2>
          {"error" in s ? (
            <p className="mt-2 text-sm text-red-700">groups.yaml has an error: {s.error}</p>
          ) : s.groups.length === 0 ? (
            <p className="mt-2 text-sm text-zinc-600">No groups yet.</p>
          ) : (
            s.groups.map(({ g, members }) => {
              const people = new Map<string, GroupMember[]>();
              for (const m of members) people.set(m.email, [...(people.get(m.email) ?? []), m]);
              return (
                <details key={g.id} className="mt-4 rounded-lg border border-zinc-200 bg-white p-4">
                  <summary className="cursor-pointer text-sm">
                    <span className="font-medium text-zinc-900">{g.title}</span> <code className="text-xs text-zinc-500">group:{g.id}</code> · {people.size} {people.size === 1 ? "person" : "people"}
                    {g.until ? ` · until ${g.until}` : ""}
                  </summary>
                  {g.paidFor.length ? <p className="mt-2 text-xs text-zinc-600">Everyone who paid for: {g.paidFor.join(", ")}</p> : null}
                  <table className="mt-3 w-full text-left text-sm">
                    <thead className="text-xs text-zinc-500">
                      <tr>
                        <th className="py-1 pr-4 font-medium">Email</th>
                        <th className="py-1 font-medium">Why</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...people].map(([e, why]) => (
                        <tr key={e} className="border-t border-zinc-200">
                          <td className="py-1.5 pr-4"><Person email={e} names={s.names} /></td>
                          <td className="py-1.5 text-zinc-700">{why.map((m) => `${VIA[m.via]}${m.offering ? ` ${m.offering}` : ""}${m.until ? ` (until ${m.until})` : ""}`).join("; ")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              );
            })
          )}
        </section>
      ))}
    </main>
  );
}
