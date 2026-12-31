import { Person } from "@/components/admin/Person";
import { StatusBadge } from "@/components/admin/enrollments/StatusBadge";
import type { ManualRow } from "@/lib/enrollments-report";
import type { PersonNames } from "@/lib/person-names";

/** Students added by hand, with the last day of their access. */
export function ManualStudentsSection({ students, names }: { students: readonly ManualRow[]; names: PersonNames }) {
  return (
    <section className="mt-10">
      <h2 className="text-lg font-semibold text-zinc-900">Added by hand ({students.length})</h2>
      {students.length === 0 ? (
        <p className="mt-3 text-sm text-zinc-600">Nobody in students.yaml for this offering.</p>
      ) : (
        <ul className="mt-3 divide-y divide-zinc-100 rounded-xl border border-zinc-200 bg-white text-sm" data-enrollments="manual">
          {students.map((m) => (
            <li key={m.email} className="flex items-center justify-between gap-4 px-3 py-2">
              <Person email={m.email} names={names} className="text-zinc-900" />
              <span className="flex items-center gap-3 text-zinc-600">
                {m.until ? `until ${m.until}` : "no end"}
                <StatusBadge status={m.status} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
