import { decideHouseholdAction } from "@/lib/household-actions";
import { RELATION_LABEL, RELATIONS } from "@/lib/household";
import type { PaidRow } from "@/lib/enrollments-report";
import type { EndedReward } from "@/lib/referral-household";
import { formatMoney } from "@/lib/offerings";
import type { PersonNames } from "@/lib/person-names";
import { Person } from "@/components/admin/Person";

function Act({ offering, session, email, kind, label, tone = "plain" }: { offering: string; session: string; email: string; kind: string; label: string; tone?: "plain" | "ok" | "warn" }) {
  const cls = tone === "ok" ? "border-emerald-300 text-emerald-900" : tone === "warn" ? "border-amber-300 text-amber-900" : "border-zinc-300 text-zinc-700";
  return (
    <form action={decideHouseholdAction} className="inline">
      <input type="hidden" name="offering" value={offering} />
      <input type="hidden" name="session" value={session} />
      <input type="hidden" name="email" value={email} />
      <input type="hidden" name="kind" value={kind} />
      <button type="submit" className={`ml-2 rounded border px-2 py-0.5 text-xs ${cls}`}>
        {label}
      </button>
    </form>
  );
}

/** An unpaid referral reward that approving a request ends; null for one of a course whose payments this admin may not see. */
export type EndedRewardNote = EndedReward | null;

/**
 * Household members of one payment (#96) on the enrollments page: approve, decline, remove, add.
 * `endsRewards`: per pending request (email), the referral rewards approving it ends (#24).
 */
export function AdminHousehold({ offering, row, seats, names = new Map(), endsRewards }: { offering: string; row: PaidRow; seats: number; names?: PersonNames; endsRewards?: ReadonlyMap<string, readonly EndedRewardNote[]> }) {
  const { members, pending, declined } = row.household;
  const active = row.status !== "refunded" && row.status !== "disputed";
  const free = seats - members.length;
  if (!members.length && !pending.length && !declined.length && (!active || free <= 0)) return null;
  return (
    <div className="mt-2 space-y-1 border-l-2 border-zinc-200 pl-3 text-xs" data-household-admin>
      {members.map((m) => (
        <div key={m.email}>
          <Person email={m.email} names={names} className="text-zinc-900" /> · {RELATION_LABEL[m.relation]} · <span className="text-emerald-700">member</span>
          {active ? <Act offering={offering} session={row.stripeSession} email={m.email} kind="remove" label="Remove" tone="warn" /> : null}
        </div>
      ))}
      {pending.map((p) => (
        <div key={p.email}>
          <Person email={p.email} names={names} className="text-zinc-900" /> · {RELATION_LABEL[p.relation]} · <span className="text-amber-700">asked {p.requestedAt.slice(0, 10)}</span>
          {active ? (
            <>
              <Act offering={offering} session={row.stripeSession} email={p.email} kind="approve" label="Approve" tone="ok" />
              <Act offering={offering} session={row.stripeSession} email={p.email} kind="decline" label="Decline" />
              {(endsRewards?.get(p.email) ?? []).map((e, i) => (
                <p key={i} className="mt-0.5 text-amber-800" data-ends-reward>
                  {e ? (
                    <>
                      <Person email={e.referrer} names={names} /> referred <Person email={e.buyer} names={names} />; approving ends a{" "}
                      {formatMoney(e.earnedMinor / 100, e.currency)} reward.
                    </>
                  ) : (
                    "One person in this household referred another for another course; approving ends that reward."
                  )}
                </p>
              ))}
            </>
          ) : null}
        </div>
      ))}
      {declined.map((d) => (
        <div key={d.email} className="text-zinc-500">
          <Person email={d.email} names={names} /> · {RELATION_LABEL[d.relation]} · declined {d.decidedAt?.slice(0, 10)}
        </div>
      ))}
      {active && free > 0 ? (
        <details>
          <summary className="cursor-pointer text-zinc-600">Add a household member</summary>
          <form action={decideHouseholdAction} className="mt-1 flex flex-wrap items-center gap-2">
            <input type="hidden" name="offering" value={offering} />
            <input type="hidden" name="session" value={row.stripeSession} />
            <input type="hidden" name="kind" value="add" />
            <select name="relation" required defaultValue="" className="rounded border border-zinc-300 px-1 py-0.5">
              <option value="" disabled>
                Who…
              </option>
              {RELATIONS.map((r) => (
                <option key={r} value={r}>
                  {RELATION_LABEL[r]}
                </option>
              ))}
            </select>
            <input type="email" name="email" required placeholder="email" className="rounded border border-zinc-300 px-1 py-0.5" />
            <button type="submit" className="rounded border border-zinc-300 px-2 py-0.5">
              Add
            </button>
          </form>
        </details>
      ) : null}
    </div>
  );
}

export type HostedHouseholdView = { key: string; host: string; hostAccess: string; members: { email: string; relation: keyof typeof RELATION_LABEL; approvedAt: string }[] };

/**
 * Households of students who didn't pay through the site (hand-added, credit, students.yaml), and the
 * form that adds a household member to any student by email (a payer's goes to their payment).
 */
export function AdminHostedHouseholds({ offering, households, seats, names = new Map() }: { offering: string; households: readonly HostedHouseholdView[]; seats: number; names?: PersonNames }) {
  return (
    <div className="mt-4 text-sm" data-hosted-households>
      <h3 className="font-medium text-zinc-900">Add a household member to any student</h3>
      <p className="mt-1 max-w-3xl text-xs text-zinc-600">
        For a student added by hand, with a credit or in students.yaml (for a payer it goes to their payment above). The member gets the
        student&apos;s access, with the same last day, and loses it when the student&apos;s access ends or is closed. Up to {seats} per student. They
        get the welcome email.
      </p>
      {seats > 0 ? (
        <form action={decideHouseholdAction} className="mt-2 flex flex-wrap items-center gap-2 text-xs" data-add-host-form>
          <input type="hidden" name="offering" value={offering} />
          <input type="hidden" name="kind" value="add-host" />
          <input type="email" name="host" required placeholder="student's email" className="rounded border border-zinc-300 px-1 py-0.5" />
          <select name="relation" required defaultValue="" className="rounded border border-zinc-300 px-1 py-0.5">
            <option value="" disabled>
              Who…
            </option>
            {RELATIONS.map((r) => (
              <option key={r} value={r}>
                {RELATION_LABEL[r]}
              </option>
            ))}
          </select>
          <input type="email" name="email" required placeholder="member's email" className="rounded border border-zinc-300 px-1 py-0.5" />
          <button type="submit" className="rounded border border-zinc-300 px-2 py-0.5">
            Add
          </button>
        </form>
      ) : null}
      {households.length ? (
        <ul className="mt-3 space-y-2">
          {households.map((h) => (
            <li key={h.key} className="text-xs">
              <Person email={h.host} names={names} className="text-zinc-900" /> · <span className="text-zinc-600">{h.hostAccess}</span>
              <div className="mt-1 space-y-1 border-l-2 border-zinc-200 pl-3">
                {h.members.map((m) => (
                  <div key={m.email}>
                    <Person email={m.email} names={names} className="text-zinc-900" /> · {RELATION_LABEL[m.relation]} · <span className="text-emerald-700">member since {m.approvedAt.slice(0, 10)}</span>
                    <Act offering={offering} session={h.key} email={m.email} kind="remove" label="Remove" tone="warn" />
                  </div>
                ))}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
